import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckoutOrder } from "../shared/checkout";
import { buildMultiMetricChartSummary, parseOrderAlgiersDateAndHour, type VisitAnalyticsData } from "../shared/siteVisits";
import { isCarrierTrackingDelivered } from "../shared/carrierStatus";
import {
  computeTransferredHistoryAnalytics,
  inspectOrderCarrierHistory,
  resolveAuthoritativeCarrierDeliveredAtIso,
  resolveCarrierDeliveredAtIso,
} from "../shared/carrierHistory";
import { computeFinanceDashboard, createDefaultPersistedFinanceState } from "../shared/finance";
import { orderMatchesPeriod, parseOrderDate } from "../client/src/lib/admin-orders";
import { reconcileCarrierBatchOrders } from "./carrierSync";
import { submitCheckoutOrder, markOrderDelivered, listCheckoutOrders } from "./checkout";
import { buildEcoTrackingItem } from "./ecotrackDelivery";
import {
  __resetZrExpressTestState,
  buildZrTrackingItem,
  getZrTrackingBatch,
  saveZrCredentials,
} from "./zrExpressDelivery";

function sampleOrder(overrides: Partial<CheckoutOrder> = {}): CheckoutOrder {
  return {
    dbId: 1001,
    id: "MS-TEST-1",
    createdAt: "2026-12-01T10:00:00.000Z",
    customer: "Amina",
    phone: "0550123456",
    productId: "p-007",
    product: "Abaya × 1",
    quantity: 1,
    total: 7500,
    wilaya: "الجزائر",
    commune: "حيدرة",
    address: "Hydra",
    note: "",
    status: "transferee",
    ...overrides,
  };
}

describe("Date filter & delivered parcels accuracy", () => {
  it("parses DD/MM/YYYY, YYYY-MM-DD, space timestamps, and ISO accurately in Africa/Algiers", () => {
    expect(parseOrderAlgiersDateAndHour("08/12/2026")?.dateKey).toBe("2026-12-08");
    expect(parseOrderAlgiersDateAndHour("25/11/2026 15:40:00")?.dateKey).toBe("2026-11-25");
    expect(parseOrderAlgiersDateAndHour("2026-12-06")?.dateKey).toBe("2026-12-06");
    expect(parseOrderAlgiersDateAndHour("2026-12-06 00:30:00")?.dateKey).toBe("2026-12-06");

    expect(parseOrderDate("2026-12-08")?.toISOString().slice(0, 10)).toBe("2026-12-08");
    expect(parseOrderDate("2026-12-08 09:00:00")?.getUTCFullYear()).toBe(2026);
    expect(orderMatchesPeriod({ ...sampleOrder(), createdAt: "2025-01-01T10:00:00.000Z" } as any, "all")).toBe(true);
    expect(orderMatchesPeriod({ ...sampleOrder(), createdAt: "2025-01-01T10:00:00.000Z" } as any, "Toutes les dates")).toBe(true);
  });

  it("excludes returned/cancelled parcels from chart delivered count, spans all historical orders on 'all', and resolves shipped dates", () => {
    const now = new Date("2026-12-08T15:00:00.000Z");
    const visitData: VisitAnalyticsData = {
      todayDateKey: "2026-12-08",
      serverNowIso: now.toISOString(),
      productNames: {},
      days: [
        { date: "2026-12-06", totalViews: 10, uniqueVisitors: 8, hourly: new Array(24).fill(0), byProduct: {} },
        { date: "2026-12-08", totalViews: 20, uniqueVisitors: 15, hourly: new Array(24).fill(0), byProduct: {} },
      ],
    };

    const orders = [
      // Real delivered parcel BEFORE earliest visit day (2026-11-20)
      {
        id: "ORD-OLD",
        createdAt: "2026-11-18T10:00:00.000Z",
        status: "transferee",
        isDelivered: true,
        deliveredAt: "2026-11-20T14:00:00.000Z",
        total: 5000,
      },
      // Delivered parcel that was later returned (MUST NOT count in delivered!)
      {
        id: "ORD-RET",
        createdAt: "2026-12-08T08:00:00.000Z",
        status: "transferee",
        isDelivered: true,
        returnReceived: true,
        deliveredAt: "2026-12-08T12:00:00.000Z",
        total: 6000,
      },
      // Order created 2026-12-05, shipped 2026-12-08, delivered 2026-12-08
      {
        id: "ORD-TODAY",
        createdAt: "2026-12-05T10:00:00.000Z",
        status: "transferee",
        isDelivered: true,
        deliveredAt: "2026-12-08T13:00:00.000Z",
        history: [{ type: "shipped", at: "2026-12-08T09:00:00.000Z" }],
        total: 7500,
      },
    ];

    const todaySummary = buildMultiMetricChartSummary({
      data: visitData,
      orders,
      dateFilter: "today",
      now,
    });
    expect(todaySummary.totals.delivered).toBe(1); // Only ORD-TODAY, not ORD-RET
    expect(todaySummary.totals.deliveredAmount).toBe(7500);
    expect(todaySummary.totals.transferred).toBe(2); // ORD-RET (Dec 8) + ORD-TODAY (created Dec 5, shipped Dec 8)

    const allSummary = buildMultiMetricChartSummary({
      data: visitData,
      orders,
      dateFilter: "all",
      now,
    });
    expect(allSummary.totals.delivered).toBe(2); // Includes ORD-OLD (Nov 20) + ORD-TODAY (Dec 8)
    expect(allSummary.totals.deliveredAmount).toBe(12500);

    // Partial/empty/reversed custom dates never silently drop to 'all'
    const singleCustom = buildMultiMetricChartSummary({
      data: visitData,
      orders,
      dateFilter: "custom",
      customFrom: "2026-12-08",
      customTo: "",
      now,
    });
    expect(singleCustom.totals.delivered).toBe(1);
    expect(singleCustom.hourlyMode).toBe(true);
  });

  it("extracts authentic carrier delivery timestamp regardless of carrier history sort order & honors order.isDelivered/returnReceived in TransferredOrdersPanel", () => {
    // ZR Express newest-first sorting: index 0 is newest (delivered Dec 5), last index is oldest (created Dec 2)
    const zrNewestFirst = {
      situation: "Livré",
      encaisser: true,
      historique: [
        { date: "2026-12-05T14:30:00.000Z", situation: "Livré client" },
        { date: "2026-12-02T09:00:00.000Z", situation: "En préparation" },
      ],
    };
    const resolvedIso = resolveCarrierDeliveredAtIso(zrNewestFirst);
    expect(resolvedIso).toBe("2026-12-05T14:30:00.000Z");

    // Finance IA cashflow mode must bucket ZR parcel under Dec 5, NOT Dec 2!
    const zrOrder = sampleOrder({
      id: "MS-ZR-DATE",
      createdAt: "2026-12-02T09:00:00.000Z",
      carrier: "zrexpress",
      isDelivered: true,
      deliveredAt: "2026-12-08T12:00:00.000Z", // stale sync timestamp should be beaten by carrier step date
    });
    const fin = computeFinanceDashboard({
      orders: [zrOrder],
      catalog: [],
      staffMembers: [],
      ecomShipments: {},
      ecoShipments: {},
      zrShipments: { "MS-ZR-DATE": { tracking: "ZR-123" } },
      trackingMap: { "ZR-123": zrNewestFirst },
      ecomRates: {},
      ecoRates: {},
      zrRates: {},
      financeState: createDefaultPersistedFinanceState(),
      adConnectionsPublic: {
        meta: { connected: false, oauthAppConfigured: false },
        tiktok: { connected: false, oauthAppConfigured: false },
      },
      viewMode: "cashflow",
      startDate: "2026-12-05",
      endDate: "2026-12-05",
    });
    expect(fin.kpis.deliveredOrders).toBe(1);

    // TransferredOrdersPanel inspection counts order.isDelivered when tracking is empty, and treats returnReceived as returned
    const manualDeliveredNoTrk = sampleOrder({ id: "MS-DEL-NOTRK", isDelivered: true });
    const returnedOrder = sampleOrder({ id: "MS-RET-TRUE", isDelivered: true, returnReceived: true });
    const inspMap = new Map([
      ["MS-DEL-NOTRK", inspectOrderCarrierHistory(manualDeliveredNoTrk, null)],
      ["MS-RET-TRUE", inspectOrderCarrierHistory(returnedOrder, null)],
    ]);
    const analytics = computeTransferredHistoryAnalytics([manualDeliveredNoTrk, returnedOrder], inspMap);
    expect(analytics.deliveredCount).toBe(1);
    expect(analytics.returnedCount).toBe(1);
  });

  it("reconcileCarrierBatchOrders stores authentic carrier deliveredAt and heals stale sync timestamps", async () => {
    const created = await submitCheckoutOrder({
      token: "aa0e8400-e29b-41d4-a716-446655440099",
      payload: {
        source: "abaya",
        customer: "Imane Delivery Date",
        phone: "0550998877",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Rue 1",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
      },
    });
    // Mark manually first so deliveredAt starts as today (now)
    await markOrderDelivered(created.orderId, true, { actorId: "admin", actorName: "Admin" });
    const loaded = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;

    await reconcileCarrierBatchOrders({
      carrier: "zrexpress",
      orders: [loaded],
      shipments: { [loaded.id]: { tracking: "ZR-HIST-55", readyToShip: true } },
      trackingMap: {
        "ZR-HIST-55": {
          tracking: "ZR-HIST-55",
          situation: "Livré",
          etat_logistique: "Livré",
          historique: [
            { date: "2026-12-03T16:15:00.000Z", ville: "Alger", situation: "Livré" },
            { date: "2026-12-01T10:00:00.000Z", ville: "Hub", situation: "Expédié" },
          ],
        },
      },
    });

    const healed = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
    expect(healed.isDelivered).toBe(true);
    expect(healed.deliveredAt).toBe("2026-12-03T16:15:00.000Z");
  });

  it("never marks ZR 'En cours de livraison' as delivered, reverts false ZR auto-deliveries, and fetches state-history beyond 30 parcels", async () => {
    const originalFetch = globalThis.fetch;
    try {
      __resetZrExpressTestState();

      // 1) In-delivery ZR Express states must NEVER evaluate as delivered
      const outForDelivery = buildZrTrackingItem("ZR-TRANSIT-1", {
        id: "pid-tr-1",
        trackingNumber: "ZR-TRANSIT-1",
        state: { name: "En cours de livraison", slug: "en_cours_de_livraison" },
        situation: { name: "Sorti en livraison", slug: "out_for_delivery" },
        isReturn: false,
        updatedAt: "2026-12-08T16:00:00.000Z",
      });
      expect(isCarrierTrackingDelivered(outForDelivery)).toBe(false);
      expect(outForDelivery.situation).toBe("En livraison");

      // 2) Delivered parcel whose state-history uses UUID newState resolves real delivery date from createdAt
      const deliveredUuidHist = buildZrTrackingItem(
        "ZR-DELIV-UUID",
        {
          id: "pid-del-1",
          trackingNumber: "ZR-DELIV-UUID",
          state: { name: "Livré", slug: "livree" },
          updatedAt: "2026-12-08T20:00:00.000Z",
        },
        [
          {
            id: "hist-2",
            createdAt: "2026-12-09T11:15:00.000Z",
            newState: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
            situations: [],
          },
          {
            id: "hist-1",
            createdAt: "2026-12-07T09:00:00.000Z",
            newState: "en_preparation",
          },
        ]
      );
      expect(isCarrierTrackingDelivered(deliveredUuidHist)).toBe(true);
      expect(resolveAuthoritativeCarrierDeliveredAtIso(deliveredUuidHist)).toBe("2026-12-09T11:15:00.000Z");

      // 3) Batch with 35 parcels: delivered parcel at #35 must STILL get state-history beyond slice(0, 30)
      const parcelItems = Array.from({ length: 35 }, (_, idx) => {
        const n = idx + 1;
        const isDeliv = n === 35;
        return {
          id: `pid-${n}`,
          trackingNumber: `ZR-BATCH-${n}`,
          state: isDeliv ? { name: "Livré", slug: "livree" } : { name: "En cours de livraison", slug: "en_cours_de_livraison" },
          updatedAt: "2026-12-08T18:00:00.000Z",
        };
      });

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/v1/territories/search")) {
          return new Response(JSON.stringify({ items: [{ id: "wil-16", code: "16", name: "Alger", level: "wilaya" }] }), { status: 200 });
        }
        if (url.endsWith("/api/v1/parcels/search")) {
          return new Response(JSON.stringify({ hasNext: false, items: parcelItems }), { status: 200 });
        }
        if (url.endsWith("/api/v1/parcels/pid-35/state-history")) {
          return new Response(
            JSON.stringify([
              { id: "h-del", createdAt: "2026-12-05T13:45:00.000Z", newStateName: "Livré" },
            ]),
            { status: 200 }
          );
        }
        if (url.endsWith("/state-history")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as typeof fetch;

      await saveZrCredentials("tenant-batch", "key-batch");
      const batch = await getZrTrackingBatch(
        parcelItems.map(p => p.trackingNumber),
        true
      );
      expect(isCarrierTrackingDelivered(batch["ZR-BATCH-1"])).toBe(false);
      expect(isCarrierTrackingDelivered(batch["ZR-BATCH-35"])).toBe(true);
      expect(resolveAuthoritativeCarrierDeliveredAtIso(batch["ZR-BATCH-35"])).toBe("2026-12-05T13:45:00.000Z");

      // 4) Auto-delivered false positive from old ZR 'En livraison' bug must revert automatically
      const created = await submitCheckoutOrder({
        token: "bb0e8400-e29b-41d4-a716-446655440099",
        payload: {
          source: "abaya",
          customer: "False Positive ZR",
          phone: "0551998877",
          wilaya: "Alger",
          commune: "Hydra",
          address: "Rue 2",
          note: "",
          delivery: "home",
          items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
        },
      });
      await markOrderDelivered(created.orderId, true, { actorId: "system", actorName: "ZR Express (Auto)" }, "2026-12-08T12:00:00.000Z");
      const buggyOrder = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
      const recon = await reconcileCarrierBatchOrders({
        carrier: "zrexpress",
        orders: [buggyOrder],
        shipments: { [buggyOrder.id]: { tracking: "ZR-BATCH-1" } },
        trackingMap: batch,
      });
      expect(recon.revertedCount).toBe(1);
      const revertedOrder = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
      expect(revertedOrder.isDelivered).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      __resetZrExpressTestState();
    }
  });

  it("extracts EcoTrack livred_at when activity is empty and heals deliveredAt forward from created_at yesterday to livred_at today", async () => {
    const ecoItem = buildEcoTrackingItem("EC-TODAY-7", {
      tracking: "EC-TODAY-7",
      status: "livred",
      created_at: "2026-12-08 10:00:00",
      livred_at: "2026-12-09 15:20:00",
      activity: [],
    });
    expect(isCarrierTrackingDelivered(ecoItem)).toBe(true);
    const strictIso = resolveAuthoritativeCarrierDeliveredAtIso(ecoItem);
    expect(strictIso).toBeDefined();
    expect(parseOrderAlgiersDateAndHour(strictIso!)?.dateKey).toBe("2026-12-09");

    const created = await submitCheckoutOrder({
      token: "cc0e8400-e29b-41d4-a716-446655440099",
      payload: {
        source: "abaya",
        customer: "DHD Today Delivery",
        phone: "0552998877",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Rue 3",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
      },
    });
    // Simulate stale yesterday date copied from created_at before livred_at extraction existed
    await markOrderDelivered(
      created.orderId,
      true,
      { actorId: "system", actorName: "DHD / EcoTrack (Auto)" },
      "2026-12-08T10:00:00.000Z"
    );
    const loaded = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
    const recon = await reconcileCarrierBatchOrders({
      carrier: "ecotrack",
      orders: [loaded],
      shipments: { [loaded.id]: { tracking: "EC-TODAY-7" } },
      trackingMap: { "EC-TODAY-7": ecoItem },
    });
    expect(recon.healedCount).toBe(1);
    const healed = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
    expect(parseOrderAlgiersDateAndHour(healed.deliveredAt || "")?.dateKey).toBe("2026-12-09");
  });

  it("keeps physical Livré date instead of later Encaissé/Recouvert payout dates, ignores ZR isCollected/isPaid on non-delivered parcels, and excludes archived orders from chart delivered total", async () => {
    // 1) Parcel delivered Dec 6, encaissé Dec 8, recouvert Dec 9 + UUID transition Dec 9 -> must resolve to Dec 6!
    const settledParcel = buildZrTrackingItem(
      "ZR-SETTLED-OLD",
      {
        id: "pid-settled",
        trackingNumber: "ZR-SETTLED-OLD",
        state: { name: "recouvert", description: "Recouvert" },
        isCollected: true,
        isPaid: true,
        updatedAt: "2026-12-09T18:00:00.000Z",
      },
      [
        { id: "h-4", createdAt: "2026-12-09T18:00:00.000Z", newState: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa" },
        { id: "h-3", createdAt: "2026-12-09T15:00:00.000Z", newState: "recouvert" },
        { id: "h-2", createdAt: "2026-12-08T11:00:00.000Z", newState: "encaisse" },
        { id: "h-1", createdAt: "2026-12-06T14:20:00.000Z", newState: "livre" },
        { id: "h-0", createdAt: "2026-12-05T09:00:00.000Z", newState: "en_livraison" },
      ]
    );
    expect(isCarrierTrackingDelivered(settledParcel)).toBe(true);
    expect(resolveAuthoritativeCarrierDeliveredAtIso(settledParcel)).toBe("2026-12-06T14:20:00.000Z");

    // 2) Heal an order wrongly pushed into Dec 9 by payout timestamp back to Dec 6
    const created = await submitCheckoutOrder({
      token: "dd0e8400-e29b-41d4-a716-446655440099",
      payload: {
        source: "abaya",
        customer: "Payout Date Correction",
        phone: "0553998877",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Rue 4",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
      },
    });
    await markOrderDelivered(
      created.orderId,
      true,
      { actorId: "system", actorName: "ZR Express (Auto)" },
      "2026-12-09T18:00:00.000Z"
    );
    const wronglyToday = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
    const healBack = await reconcileCarrierBatchOrders({
      carrier: "zrexpress",
      orders: [wronglyToday],
      shipments: { [wronglyToday.id]: { tracking: "ZR-SETTLED-OLD" } },
      trackingMap: { "ZR-SETTLED-OLD": settledParcel },
    });
    expect(healBack.healedCount).toBe(1);
    const fixedOrder = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;
    expect(fixedOrder.deliveredAt).toBe("2026-12-06T14:20:00.000Z");

    // 3) ZR in-transit / en_livraison / ramassé with isCollected/collected/isPaid MUST NOT be marked delivered
    const transitCollected = buildZrTrackingItem("ZR-TRANSIT-COLL", {
      id: "pid-tc",
      trackingNumber: "ZR-TRANSIT-COLL",
      state: { name: "en_livraison", description: "En livraison" },
      collected: true,
      isCollected: true,
      isPaid: true,
      updatedAt: "2026-12-09T17:00:00.000Z",
    });
    expect(isCarrierTrackingDelivered(transitCollected)).toBe(false);
    expect(transitCollected.encaisser).toBe(false);
    expect(isCarrierTrackingDelivered({ situation: "En cours de livraison", encaisser: true })).toBe(false);

    // 4) Empty-history tracking falls back to saved order.deliveredAt BEFORE node.updatedAt (date_creation)
    const emptyHistUpdatedToday = {
      tracking: "ZR-NO-HIST",
      situation: "Livré",
      date_creation: "2026-12-09T17:00:00.000Z",
      historique: [],
    };
    expect(resolveCarrierDeliveredAtIso(emptyHistUpdatedToday, "2026-12-05T12:00:00.000Z")).toBe(
      "2026-12-05T12:00:00.000Z"
    );

    // 5) Archived order marked delivered today must NOT inflate active chart metrics
    const now = new Date("2026-12-09T18:00:00.000Z");
    const chartSummary = buildMultiMetricChartSummary({
      data: {
        todayDateKey: "2026-12-09",
        serverNowIso: now.toISOString(),
        productNames: {},
        days: [{ date: "2026-12-09", totalViews: 10, uniqueVisitors: 8, hourly: new Array(24).fill(0), byProduct: {} }],
      },
      orders: [
        { id: "REAL-1", createdAt: "2026-12-09T10:00:00.000Z", status: "transferee", isDelivered: true, deliveredAt: "2026-12-09T14:00:00.000Z", total: 5000 },
        { id: "ARCH-1", createdAt: "2026-12-09T09:00:00.000Z", status: "transferee", isDelivered: true, deliveredAt: "2026-12-09T12:00:00.000Z", archived: true, total: 5000 },
      ],
      dateFilter: "today",
      now,
    });
    expect(chartSummary.totals.delivered).toBe(1);
  });
});
