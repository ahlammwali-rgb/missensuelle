import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import {
  archiveMemoryOrders,
  assignMemoryOrdersToStaff,
  createAdminOrder,
  deleteMemoryOrder,
  listCheckoutOrders,
  submitCheckoutOrder,
  updateMemoryOrderStatus,
} from "./checkout";
import {
  deleteStaffMember,
  getDispatchSettings,
  setDispatchSettings,
  upsertStaffMember,
} from "./persistentStore";
import { getSiteVisitAnalytics, recordSiteVisit, resetVisitStoreForTest } from "./siteVisits";

function makeCaller(opts: { owner: boolean; staffId?: string; name?: string }) {
  const ctx: TrpcContext = {
    user: {
      id: opts.owner ? 1 : 2,
      openId: opts.owner ? "owner-1" : `staff:${opts.staffId}`,
      email: opts.owner ? "owner@missensuelle.dz" : opts.staffId || "staff",
      name: opts.name || (opts.owner ? "Patron" : "Confirmateur"),
      loginMethod: opts.owner ? "admin_password" : "staff_code",
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
  };
  return appRouter.createCaller(ctx);
}

const createdOrderDbIds: number[] = [];
const createdStaffIds: string[] = [];

const basePayload = (phone: string) => ({
  source: "abaya" as const,
  customer: "Cliente Test",
  phone,
  wilaya: "Alger",
  commune: "Hydra",
  address: "Rue Principale",
  note: "",
  delivery: "home" as const,
  items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
});

describe("dispatch, confirmateurs isolation, roulette NRP 3, archives & live visits", () => {
  beforeEach(() => {
    setDispatchSettings({
      autoDispatchEnabled: false,
      rouletteEnabled: false,
      blockRapidNrp: false,
      minMinutesBetweenNrp: 60,
    });
    resetVisitStoreForTest();
  });

  afterEach(() => {
    while (createdOrderDbIds.length > 0) {
      const id = createdOrderDbIds.pop();
      if (id) deleteMemoryOrder(id);
    }
    while (createdStaffIds.length > 0) {
      const sid = createdStaffIds.pop();
      if (sid) deleteStaffMember(sid);
    }
    setDispatchSettings({
      autoDispatchEnabled: false,
      rouletteEnabled: false,
      blockRapidNrp: false,
      minMinutesBetweenNrp: 60,
    });
  });

  it("keeps autoDispatchEnabled and rouletteEnabled OFF by default so new orders stay unassigned", async () => {
    const defaults = getDispatchSettings();
    expect(defaults.autoDispatchEnabled).toBe(false);
    expect(defaults.rouletteEnabled).toBe(false);

    const s1 = upsertStaffMember({
      id: "staff-sarah-1",
      name: "Sarah",
      phone: "0550111111",
      code: "1111",
      avatarColor: "#ec4899",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: true,
    });
    createdStaffIds.push(s1.id);

    const res = await submitCheckoutOrder({
      token: randomUUID(),
      payload: basePayload("0551000101"),
    });
    createdOrderDbIds.push(res.orderId);

    const all = await listCheckoutOrders();
    const created = all.find(o => o.dbId === res.orderId);
    expect(created).toBeDefined();
    expect(created?.assignedToId).toBeUndefined();
  });

  it("auto-dispatches round-robin across available active staff and skips paused members", async () => {
    const s1 = upsertStaffMember({
      id: "staff-disp-a",
      name: "Amira",
      phone: "0550222221",
      code: "2221",
      avatarColor: "#ec4899",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: true,
    });
    const sPaused = upsertStaffMember({
      id: "staff-disp-paused",
      name: "Meriem",
      phone: "0550222222",
      code: "2222",
      avatarColor: "#8b5cf6",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: false,
    });
    const s2 = upsertStaffMember({
      id: "staff-disp-b",
      name: "Yasmine",
      phone: "0550222223",
      code: "2223",
      avatarColor: "#10b981",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: true,
    });
    createdStaffIds.push(s1.id, sPaused.id, s2.id);

    setDispatchSettings({ autoDispatchEnabled: true });

    const r1 = await submitCheckoutOrder({
      token: randomUUID(),
      payload: basePayload("0551000201"),
    });
    const r2 = await submitCheckoutOrder({
      token: randomUUID(),
      payload: basePayload("0551000202"),
    });
    const r3 = await createAdminOrder(
      {
        customer: "Lina Manuel",
        phone: "0551000203",
        productId: "p-007",
        product: "Abaya Royal Emerald",
        quantity: 1,
        total: 7500,
        wilaya: "Alger",
        commune: "Hydra",
        address: "Rue 2",
        delivery: "home",
        status: "nouvelle",
      },
      "owner",
      "Patron"
    );
    createdOrderDbIds.push(r1.orderId, r2.orderId, r3.dbId);

    const all = await listCheckoutOrders();
    const o1 = all.find(o => o.dbId === r1.orderId)!;
    const o2 = all.find(o => o.dbId === r2.orderId)!;
    const o3 = all.find(o => o.dbId === r3.dbId)!;

    expect([s1.id, s2.id]).toContain(o1.assignedToId);
    expect([s1.id, s2.id]).toContain(o2.assignedToId);
    expect(o1.assignedToId).not.toBe(o2.assignedToId);
    expect(o1.assignedToId).not.toBe(sPaused.id);
    expect(o2.assignedToId).not.toBe(sPaused.id);
    expect(o3.assignedToId).not.toBe(sPaused.id);
  });

  it("isolates confirmateur visibility strictly to assigned orders and handles Roulette NRP 3 Cycle 1 -> Cycle 2 -> Cancel + Archive -> Restore", async () => {
    const sA = upsertStaffMember({
      id: "staff-r-a",
      name: "Kenza",
      phone: "0550333331",
      code: "3331",
      avatarColor: "#ec4899",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: true,
    });
    const sB = upsertStaffMember({
      id: "staff-r-b",
      name: "Rania",
      phone: "0550333332",
      code: "3332",
      avatarColor: "#2563eb",
      baseSalary: 25000,
      commissionPerDelivered: 150,
      upsellBonusPerDelivered: 50,
      productCommissions: {},
      salaryStartDate: "2026-11-01",
      salaryEndDate: "2026-12-01",
      payrollHistory: [],
      active: true,
      availableForDispatch: true,
    });
    createdStaffIds.push(sA.id, sB.id);

    const ordA = await submitCheckoutOrder({
      token: randomUUID(),
      payload: basePayload("0551000301"),
    });
    const ordUnassigned = await submitCheckoutOrder({
      token: randomUUID(),
      payload: basePayload("0551000302"),
    });
    createdOrderDbIds.push(ordA.orderId, ordUnassigned.orderId);

    await assignMemoryOrdersToStaff({
      ids: [ordA.orderId],
      staffId: sA.id,
      mode: "specific",
      actorId: "owner",
      actorName: "Patron",
    });

    const callerOwner = makeCaller({ owner: true });
    const callerA = makeCaller({ owner: false, staffId: sA.id, name: sA.name });
    const callerB = makeCaller({ owner: false, staffId: sB.id, name: sB.name });

    // Confirmateur A only sees ordA, never unassigned or ord assigned to B
    const ordersSeenByA = await callerA.admin.orders();
    expect(ordersSeenByA.some(o => o.dbId === ordA.orderId)).toBe(true);
    expect(ordersSeenByA.some(o => o.dbId === ordUnassigned.orderId)).toBe(false);

    const ordersSeenByB = await callerB.admin.orders();
    expect(ordersSeenByB.some(o => o.dbId === ordA.orderId)).toBe(false);

    const ordersSeenByOwner = await callerOwner.admin.orders();
    expect(ordersSeenByOwner.some(o => o.dbId === ordA.orderId)).toBe(true);
    expect(ordersSeenByOwner.some(o => o.dbId === ordUnassigned.orderId)).toBe(true);

    // Enable Roulette NRP 3
    setDispatchSettings({ rouletteEnabled: true, blockRapidNrp: false });

    // Cycle 1: Kenza sets NRP 3 -> automatically moves to Rania (Cycle 2, status nouvelle)
    const [afterCycle1Nrp3] = updateMemoryOrderStatus(ordA.orderId, "ne_repond_pas", {
      nrpLevel: 3,
      actorId: sA.id,
      actorName: sA.name,
    });
    expect(afterCycle1Nrp3?.assignedToId).toBe(sB.id);
    expect(afterCycle1Nrp3?.assignedToName).toBe(sB.name);
    expect(afterCycle1Nrp3?.rouletteRound).toBe(2);
    expect(afterCycle1Nrp3?.status).toBe("nouvelle");
    expect(afterCycle1Nrp3?.nrpLevel).toBeUndefined();
    expect(afterCycle1Nrp3?.previousAssignees).toContain(sA.id);
    expect(afterCycle1Nrp3?.archived).toBeFalsy();

    // Kenza no longer sees ordA; Rania now sees ordA
    expect((await callerA.admin.orders()).some(o => o.dbId === ordA.orderId)).toBe(false);
    expect((await callerB.admin.orders()).some(o => o.dbId === ordA.orderId)).toBe(true);

    // Cycle 2: Rania reaches NRP 3 -> auto-cancelled + auto-archived
    const [afterCycle2Nrp3] = updateMemoryOrderStatus(ordA.orderId, "ne_repond_pas", {
      nrpLevel: 3,
      actorId: sB.id,
      actorName: sB.name,
    });
    expect(afterCycle2Nrp3?.status).toBe("annulee");
    expect(afterCycle2Nrp3?.archived).toBe(true);
    expect(afterCycle2Nrp3?.archiveReason).toBe("nrp_roulette_2");
    expect(afterCycle2Nrp3?.cancelReason).toMatch(/2ème confirmateur/i);

    // Patron restores from Archives -> returns to active status "nouvelle"
    const restored = await archiveMemoryOrders({
      ids: [ordA.orderId],
      archived: false,
      restoreToStatus: "nouvelle",
      actorId: "owner",
      actorName: "Patron",
    });
    expect(restored.updatedCount).toBe(1);
    const restoredOrder = (await listCheckoutOrders()).find(o => o.dbId === ordA.orderId);
    expect(restoredOrder?.archived).toBe(false);
    expect(restoredOrder?.status).toBe("nouvelle");
    expect(restoredOrder?.rouletteRound).toBe(1);
  });

  it("tracks live active visitors in a 5-minute window broken down by product", async () => {
    const now = new Date();
    const tenMinAgo = new Date(now.getTime() - 10 * 60 * 1000);

    await recordSiteVisit({
      productId: "p-007",
      productName: "Abaya Royal Emerald",
      path: "/abaya",
      source: "facebook",
      visitorId: "live-old",
      userAgent: "Mozilla/5.0 Chrome/121.0",
      at: tenMinAgo,
    });
    await recordSiteVisit({
      productId: "p-007",
      productName: "Abaya Royal Emerald",
      path: "/abaya",
      source: "facebook",
      visitorId: "live-1",
      userAgent: "Mozilla/5.0 iPhone",
      at: now,
    });
    await recordSiteVisit({
      productId: "p-005",
      productName: "Extensions Cheveux",
      path: "/extensions",
      source: "tiktok",
      visitorId: "live-2",
      userAgent: "Mozilla/5.0 Android",
      at: now,
    });

    const analytics = await getSiteVisitAnalytics();
    expect(analytics.liveNow?.windowMinutes).toBe(5);
    expect(analytics.liveNow?.totalActive).toBe(2);
    expect(analytics.liveNow?.byProduct["p-007"]).toBe(1);
    expect(analytics.liveNow?.byProduct["p-005"]).toBe(1);
  });

  it("hides catalog products with 0 views on the selected date filter", async () => {
    const { buildVisitDashboardSummary, getAlgiersDateKey } = await import("../shared/siteVisits");
    const todayIso = new Date();
    const todayKey = getAlgiersDateKey(todayIso);

    await recordSiteVisit({
      productId: "p-007",
      productName: "Abaya Royal Emerald",
      path: "/abaya",
      visitorId: "filter-v-1",
      userAgent: "Mozilla/5.0",
      at: todayIso,
    });

    const analytics = await getSiteVisitAnalytics();
    const summary = buildVisitDashboardSummary({
      data: { ...analytics, todayDateKey: todayKey },
      orders: [],
      catalog: [
        { id: "p-007", slug: "abaya-royal-emerald", name: "Abaya Royal Emerald" },
        { id: "p-999", slug: "produit-zero-vue", name: "Produit Sans Vue" },
      ],
      dateFilter: "today",
      selectedProductKey: "all",
      compareMode: "none",
      compareProductKey: "",
    });

    expect(summary.productRows.map(r => r.productKey)).toEqual(["p-007"]);
  });

  it("keeps live visitor active via heartbeat without inflating totalViews", async () => {
    const t0 = new Date();
    await recordSiteVisit({
      productId: "p-007",
      productName: "Abaya Royal Emerald",
      path: "/abaya",
      source: "facebook",
      visitorId: "hb-visitor-1",
      userAgent: "Mozilla/5.0 iPhone",
      at: t0,
    });
    await recordSiteVisit({
      productId: "p-007",
      productName: "Abaya Royal Emerald",
      path: "/abaya",
      source: "facebook",
      visitorId: "hb-visitor-1",
      userAgent: "Mozilla/5.0 iPhone",
      heartbeat: true,
      at: new Date(t0.getTime() + 45_000),
    });

    const analytics = await getSiteVisitAnalytics();
    expect(analytics.days[0]?.totalViews).toBe(1);
    expect(analytics.liveNow?.totalActive).toBe(1);
    expect(analytics.liveNow?.byProduct["p-007"]).toBe(1);
    expect(analytics.liveNow?.lastActivityAt).toBeDefined();
  });
});
