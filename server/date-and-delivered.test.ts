import { describe, expect, it } from "vitest";
import type { CheckoutOrder } from "../shared/checkout";
import { buildMultiMetricChartSummary, parseOrderAlgiersDateAndHour, type VisitAnalyticsData } from "../shared/siteVisits";
import { computeTransferredHistoryAnalytics, inspectOrderCarrierHistory, resolveCarrierDeliveredAtIso } from "../shared/carrierHistory";
import { computeFinanceDashboard, createDefaultPersistedFinanceState } from "../shared/finance";
import { orderMatchesPeriod, parseOrderDate } from "../client/src/lib/admin-orders";
import { reconcileCarrierBatchOrders } from "./carrierSync";
import { submitCheckoutOrder, markOrderDelivered, listCheckoutOrders } from "./checkout";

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
});
