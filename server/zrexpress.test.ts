import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetZrExpressTestState,
  formatZrInternationalPhone,
  getZrFees,
  getZrLocations,
  getZrStatus,
  getZrTrackingBatch,
  normalizeZrExpressBaseUrl,
  recordZrWebhookStatus,
  saveZrCredentials,
  shipZrOrders,
  validateZrOrder,
} from "./zrExpressDelivery";
import { reconcileCarrierBatchOrders, wasOrderAutoDelivered } from "./carrierSync";
import { isCarrierTrackingDelivered } from "../shared/carrierStatus";
import { listCheckoutOrders, setMemoryOrderCarrier, submitCheckoutOrder } from "./checkout";
import {
  computeFinanceDashboard,
  createDefaultPersistedFinanceState,
  type FinanceCatalogProductRef,
} from "../shared/finance";

const TEST_CATALOG: FinanceCatalogProductRef[] = [
  {
    id: "p-007",
    name: "Abaya Amira",
    slug: "abaya-amira",
    price: 4500,
    colors: ["Noir"],
    stock: 25,
  },
];

describe("ZR Express v1 carrier integration", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __resetZrExpressTestState();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("normalizes base URL and international E.164 Algerian phones cleanly", () => {
    expect(normalizeZrExpressBaseUrl("https://api.zrexpress.app/")).toBe("https://api.zrexpress.app");
    expect(normalizeZrExpressBaseUrl("https://api.zrexpress.app/api/v1/")).toBe("https://api.zrexpress.app");
    expect(normalizeZrExpressBaseUrl("api.zrexpress.app")).toBe("https://api.zrexpress.app");
    expect(formatZrInternationalPhone("0560849761")).toBe("+213560849761");
    expect(formatZrInternationalPhone("+213699880353")).toBe("+213699880353");
    expect(formatZrInternationalPhone("00213550112233")).toBe("+213550112233");
    expect(formatZrInternationalPhone("771929576")).toBe("+213771929576");
  });

  it("validates credentials, resolves territories/hubs/rates, creates and validates home & pickup-point parcels", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: any }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method || "GET").toUpperCase();
      const headers = Object.fromEntries(
        Object.entries((init?.headers as Record<string, string>) || {}).map(([k, v]) => [k.toLowerCase(), v])
      );
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, headers, body });

      if (headers["x-tenant"] !== "tenant-uuid-1" || headers["x-api-key"] !== "zre_key_secret_999") {
        return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
      }

      if (url.endsWith("/api/v1/territories/search")) {
        return new Response(
          JSON.stringify({
            hasNext: false,
            items: [
              { id: "wil-16", code: "16", name: "Alger", level: "wilaya", parentId: null },
              {
                id: "com-1601",
                code: "1601",
                name: "Bab El Oued",
                level: "commune",
                parentId: "wil-16",
                delivery: { hasHomeDelivery: true, hasPickupPoint: true },
              },
              {
                id: "com-1602",
                code: "1602",
                name: "Hydra",
                level: "commune",
                parentId: "wil-16",
                delivery: { hasHomeDelivery: true, hasPickupPoint: true },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/v1/hubs/search")) {
        return new Response(
          JSON.stringify({
            hasNext: false,
            items: [
              {
                id: "hub-16-central",
                name: "Agence ZR Bab El Oued",
                isPickupPoint: true,
                address: {
                  city: "Alger",
                  cityTerritoryId: "wil-16",
                  district: "Bab El Oued",
                  districtTerritoryId: "com-1601",
                  street: "Rue Hassiba 12",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/v1/delivery-pricing/rates")) {
        return new Response(
          JSON.stringify({
            rates: [
              {
                toTerritoryId: "wil-16",
                toTerritoryCode: "16",
                toTerritoryName: "Alger",
                toTerritoryLevel: "wilaya",
                deliveryPrices: [
                  { deliveryType: "home", price: 500 },
                  { deliveryType: "pickup-point", price: 350 },
                  { deliveryType: "return", price: 0 },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/v1/workflows/search")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "wf-default",
                states: [
                  { id: "state-rec", name: "commande_recue", slug: "commande_recue" },
                  { id: "state-ready", name: "pret_a_expedier", slug: "pret_a_expedier" },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/v1/parcels") && method === "POST") {
        const isPickup = body?.deliveryType === "pickup-point";
        return new Response(
          JSON.stringify({ id: isPickup ? "parcel-uuid-pickup" : "parcel-uuid-home" }),
          { status: 201 }
        );
      }

      if (url.includes("/api/v1/parcels/parcel-uuid-home/state") && method === "PATCH") {
        return new Response(
          JSON.stringify({
            parcelId: "parcel-uuid-home",
            newStateId: "state-ready",
            newStateName: "pret_a_expedier",
            trackingNumber: "ZR-ALG-1001",
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/api/v1/parcels/parcel-uuid-pickup") && method === "GET") {
        return new Response(
          JSON.stringify({
            id: "parcel-uuid-pickup",
            trackingNumber: "ZR-ALG-1002",
            state: { name: "commande_recue" },
          }),
          { status: 200 }
        );
      }

      if (url.includes("/api/v1/parcels/parcel-uuid-pickup/state") && method === "PATCH") {
        return new Response(
          JSON.stringify({
            parcelId: "parcel-uuid-pickup",
            newStateId: "state-ready",
            newStateName: "pret_a_expedier",
            trackingNumber: "ZR-ALG-1002",
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const status = await saveZrCredentials("tenant-uuid-1", "zre_key_secret_999");
    expect(status.configured).toBe(true);
    expect(status.label).toBe("ZR Express");

    const locations = await getZrLocations(16);
    expect(locations.cityTerritoryId).toBe("wil-16");
    expect(locations.communes.map(c => c.commune)).toContain("Hydra");
    expect(locations.stopdesks[0]?.id).toBe("hub-16-central");

    const fees = await getZrFees();
    expect(fees.configured).toBe(true);
    expect(fees.rates["16"]).toEqual({ domicile: 500, stopdesk: 350 });

    const homeCreated = await submitCheckoutOrder({
      token: "990e8400-e29b-41d4-a716-446655440001",
      payload: {
        source: "abaya",
        customer: "Amira Test",
        phone: "0551234567",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Hydra",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 1, color: "1: Noir | 2: Chocolat", size: "1: M | 2: L" }],
      },
    });

    const pickupCreated = await submitCheckoutOrder({
      token: "990e8400-e29b-41d4-a716-446655440002",
      payload: {
        source: "abaya",
        customer: "Nour StopDesk",
        phone: "0661234567",
        wilaya: "Alger",
        commune: "Bab El Oued",
        address: "Bab El Oued",
        note: "",
        delivery: "office",
        items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
      },
    });

    const allOrders = await listCheckoutOrders();
    const homeOrder = allOrders.find(o => o.dbId === homeCreated.orderId)!;
    const pickupOrder = allOrders.find(o => o.dbId === pickupCreated.orderId)!;

    const homeRes = await shipZrOrders(
      [homeOrder],
      [{ orderId: homeOrder.id, deliveryMode: "home", commune: "Hydra" }],
      true
    );
    expect(homeRes[0]).toMatchObject({
      orderId: homeOrder.id,
      ok: true,
      parcelId: "parcel-uuid-home",
      tracking: "ZR-ALG-1001",
      readyToShip: true,
    });

    const postHome = calls.find(
      c => c.url.endsWith("/api/v1/parcels") && c.body?.externalId === homeOrder.id
    );
    expect(postHome?.body?.customer?.phone?.number1).toBe("+213551234567");
    expect(postHome?.body?.orderedProducts?.[0]?.productName).not.toContain("|");
    expect(postHome?.body?.description).not.toContain("|");
    expect(postHome?.body?.deliveryAddress?.cityTerritoryId).toBe("wil-16");
    expect(postHome?.body?.deliveryAddress?.districtTerritoryId).toBe("com-1602");
    expect(postHome?.body?.deliveryAddress?.country).toBe("algeria");
    expect(postHome?.body?.deliveryAddress?.postalCode).toBe("16000");

    const pickupRes = await shipZrOrders(
      [pickupOrder],
      [{ orderId: pickupOrder.id, deliveryMode: "office", hubId: "hub-16-central" }],
      false
    );
    expect(pickupRes[0]).toMatchObject({
      orderId: pickupOrder.id,
      ok: true,
      parcelId: "parcel-uuid-pickup",
      tracking: "ZR-ALG-1002",
      readyToShip: false,
    });

    const postPickup = calls.find(
      c => c.url.endsWith("/api/v1/parcels") && c.body?.externalId === pickupOrder.id
    );
    expect(postPickup?.body?.customer?.phone?.number1).toBe("+213661234567");
    expect(postPickup?.body?.hubId).toBe("hub-16-central");
    expect(postPickup?.body?.deliveryAddress).toBeUndefined();

    // Ensure detailed RFC7807 validation messages from ZR Express are preserved in ship results
    const validationOrderCreated = await submitCheckoutOrder({
      token: "990e8400-e29b-41d4-a716-446655440099",
      payload: {
        source: "abaya",
        customer: "Test Error Detail",
        phone: "0550998877",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Hydra",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 1, color: "Noir", size: "M" }],
      },
    });
    const validationOrder = (await listCheckoutOrders()).find(
      o => o.dbId === validationOrderCreated.orderId
    )!;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          title: "General.Validation",
          status: 400,
          detail: "One or more validation errors occurred",
          errors: [
            {
              code: "PredicateValidator",
              description: "Phone_Number1 must be a valid international phone number.",
            },
          ],
        }),
        { status: 400 }
      )
    ) as typeof fetch;
    const errRes = await shipZrOrders(
      [validationOrder],
      [{ orderId: validationOrder.id, deliveryMode: "home", commune: "Hydra" }],
      true
    );
    expect(errRes[0]?.ok).toBe(false);
    expect(errRes[0]?.error).toContain("Phone_Number1 must be a valid international phone number.");
    globalThis.fetch = prevFetch;

    const validated = await validateZrOrder("ZR-ALG-1002");
    expect(validated.ok).toBe(true);
    expect(validated.tracking).toBe("ZR-ALG-1002");

    const latestStatus = await getZrStatus();
    expect(latestStatus.shipments[pickupOrder.id]?.readyToShip).toBe(true);
  });

  it("handles 429 rate-limit cooldown, webhooks, order reconciliation, carrier binding, and Finance IA", async () => {
    let parcelSearchCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/territories/search")) {
        return new Response(
          JSON.stringify({ items: [{ id: "wil-16", code: "16", name: "Alger", level: "wilaya" }] }),
          { status: 200 }
        );
      }
      if (url.endsWith("/api/v1/parcels/search")) {
        parcelSearchCount++;
        return new Response(JSON.stringify({ message: "Rate limit" }), {
          status: 429,
          headers: { "retry-after": "90" },
        });
      }
      return new Response(JSON.stringify({}), { status: 429 });
    }) as typeof fetch;

    await saveZrCredentials("tenant-2", "key-2");

    const created = await submitCheckoutOrder({
      token: "990e8400-e29b-41d4-a716-446655440003",
      payload: {
        source: "abaya",
        customer: "Sonia Webhook",
        phone: "0770112233",
        wilaya: "Alger",
        commune: "Hydra",
        address: "Hydra",
        note: "",
        delivery: "home",
        items: [{ productId: "p-007", quantity: 2, color: "Noir", size: "M" }],
      },
    });
    const order = (await listCheckoutOrders()).find(o => o.dbId === created.orderId)!;

    const updated = await setMemoryOrderCarrier(order.dbId, "zrexpress");
    expect(updated.carrier).toBe("zrexpress");

    const webhookRes = await recordZrWebhookStatus({
      eventType: "parcel.state.updated",
      occurredAt: "2026-12-05T20:00:00Z",
      data: {
        parcelId: "p-uuid-wh",
        trackingNumber: "ZR-WH-777",
        externalId: order.id,
        state: { name: "livree" },
        situation: { name: "Livré client", slug: "livree" },
        isReturn: false,
      },
    });
    expect(webhookRes.ok).toBe(true);
    expect(webhookRes.isDelivered).toBe(true);
    expect(webhookRes.tracking).toBe("ZR-WH-777");

    // 429 during background batch should short-circuit on cooldown on 2nd call without burning quota
    const firstBatch = await getZrTrackingBatch(["ZR-OTHER-999"], false);
    expect(firstBatch["ZR-OTHER-999"]).toBeUndefined();
    const secondBatch = await getZrTrackingBatch(["ZR-OTHER-888"], false);
    expect(secondBatch["ZR-OTHER-888"]).toBeUndefined();
    expect(parcelSearchCount).toBe(1);

    const status = await getZrStatus();
    const cachedBatch = await getZrTrackingBatch(["ZR-WH-777"], false);
    expect(isCarrierTrackingDelivered(cachedBatch["ZR-WH-777"])).toBe(true);

    const recon = await reconcileCarrierBatchOrders({
      carrier: "zrexpress",
      orders: [updated],
      shipments: status.shipments,
      trackingMap: cachedBatch,
    });
    expect(recon.syncedCount).toBe(1);

    // Check finance computation includes ZR Express
    const finState = createDefaultPersistedFinanceState();
    finState.settings.zrReturnFeeDzd = 100;
    const overview = computeFinanceDashboard({
      orders: [{ ...updated, isDelivered: true }],
      catalog: TEST_CATALOG,
      staffMembers: [],
      ecomShipments: {},
      ecoShipments: {},
      zrShipments: status.shipments,
      trackingMap: cachedBatch,
      ecomRates: {},
      ecoRates: {},
      zrRates: { "16": { domicile: 500, stopdesk: 350 } },
      financeState: finState,
      adConnectionsPublic: {
        meta: { connected: false, adAccountId: "", accountName: "", lastSyncAt: null, lastError: null },
        tiktok: { connected: false, advertiserId: "", accountName: "", lastSyncAt: null, lastError: null },
      },
      viewMode: "cohort",
      startDate: "2020-01-01",
      endDate: "2030-12-31",
    });

    const zrSummary = overview.carriers.find(c => c.carrier === "zrexpress");
    expect(zrSummary?.label).toBe("ZR Express");
    expect(zrSummary?.deliveredCount).toBe(1);
    expect(zrSummary?.shippingFeeDzd).toBe(500);
    expect(wasOrderAutoDelivered(updated, "zrexpress")).toBe(true);
    expect(wasOrderAutoDelivered(updated, "ecotrack")).toBe(false);
  });
});
