import { beforeEach, describe, expect, it, vi } from "vitest";

const ecomMock = vi.fn();
const ecoMock = vi.fn();
const zrMock = vi.fn();

vi.mock("./ecomDelivery", () => ({
  getShippingRates: (...args: unknown[]) => ecomMock(...args),
}));

vi.mock("./ecotrackDelivery", () => ({
  getEcoTrackFees: (...args: unknown[]) => ecoMock(...args),
}));

vi.mock("./zrExpressDelivery", () => ({
  getZrFees: (...args: unknown[]) => zrMock(...args),
}));

import {
  DEFAULT_STORES,
  DEFAULT_STORE_ID,
  doesProductBelongToStore,
  normalizeStoreSlug,
  resolveStoreRouteFromPathname,
} from "../shared/stores";
import {
  deleteStoreConfig,
  getShippingRateSource,
  getStoresList,
  setShippingRateSource,
  upsertStoreConfig,
} from "./persistentStore";
import {
  computeConfiguredShippingFee,
  getConfiguredShippingRates,
  getShippingRateDiagnostics,
} from "./shippingRatesService";

describe("shared multi-boutique routing & helpers", () => {
  it("seeds Miss Sensuelle by default and FRiendz ready to use", () => {
    expect(DEFAULT_STORES.some(s => s.id === DEFAULT_STORE_ID && s.isDefault)).toBe(true);
    const friendz = DEFAULT_STORES.find(s => s.slug === "friendz");
    expect(friendz?.name).toBe("FRiendz");
    expect(friendz?.active).toBe(true);
  });

  it("normalizes store slugs cleanly", () => {
    expect(normalizeStoreSlug("FRiendz")).toBe("friendz");
    expect(normalizeStoreSlug("Boutique d'Été 2026!")).toBe("boutique-d-ete-2026");
  });

  it("resolves /friendz and /boutique/friendz routes without colliding with product shortcuts", () => {
    const r1 = resolveStoreRouteFromPathname("/friendz", DEFAULT_STORES);
    expect(r1.store.id).toBe("friendz");
    expect(r1.basePath).toBe("/friendz");
    expect(r1.subPath).toBe("/");

    const r2 = resolveStoreRouteFromPathname("/boutique/friendz/produit/ensemble-chill", DEFAULT_STORES);
    expect(r2.store.id).toBe("friendz");
    expect(r2.basePath).toBe("/boutique/friendz");
    expect(r2.subPath).toBe("/produit/ensemble-chill");

    const r3 = resolveStoreRouteFromPathname("/friendz/commande", DEFAULT_STORES);
    expect(r3.store.id).toBe("friendz");
    expect(r3.subPath).toBe("/commande");

    const shortcut = resolveStoreRouteFromPathname("/sport", DEFAULT_STORES);
    expect(shortcut.store.id).toBe(DEFAULT_STORE_ID);
    expect(shortcut.subPath).toBe("/sport");
  });

  it("maps legacy products cleanly to Miss Sensuelle and supports multi-boutique assignments", () => {
    expect(doesProductBelongToStore({}, DEFAULT_STORE_ID)).toBe(true);
    expect(doesProductBelongToStore({}, "friendz")).toBe(false);
    expect(doesProductBelongToStore({ storeIds: ["miss-sensuelle", "friendz"] }, "friendz")).toBe(true);
    expect(doesProductBelongToStore({ storeId: "friendz" }, DEFAULT_STORE_ID)).toBe(false);
    expect(doesProductBelongToStore({ storeId: "friendz" }, "friendz")).toBe(true);
  });
});

describe("persistentStore multi-boutique CRUD", () => {
  beforeEach(() => {
    setShippingRateSource("auto");
  });

  it("creates, edits, and removes non-default boutiques while protecting default store", () => {
    const afterCreate = upsertStoreConfig({
      name: "Mode Alger",
      tagline: "Mode chic",
      accentColor: "#10b981",
      active: true,
    });
    const created = afterCreate.find(s => s.slug === "mode-alger");
    expect(created).toBeDefined();
    expect(created?.name).toBe("Mode Alger");

    const afterUpdate = upsertStoreConfig({
      id: "friendz",
      name: "FRiendz",
      shippingSource: "zrexpress",
      accentColor: "#6366f1",
      tagline: "Streetwear FRiendz",
      taglineAr: "",
      announcement: "",
      active: true,
    });
    expect(afterUpdate.find(s => s.id === "friendz")?.shippingSource).toBe("zrexpress");

    const afterDelete = deleteStoreConfig("mode-alger");
    expect(afterDelete.some(s => s.slug === "mode-alger")).toBe(false);
    expect(() => deleteStoreConfig(DEFAULT_STORE_ID)).toThrow();
    expect(getStoresList().some(s => s.id === DEFAULT_STORE_ID)).toBe(true);
  });
});

describe("shippingRatesService tariff source selector", () => {
  beforeEach(() => {
    ecomMock.mockReset().mockResolvedValue({
      configured: true,
      rates: { "16": { domicile: 450, stopdesk: 250 }, "31": { domicile: 700, stopdesk: 400 } },
    });
    ecoMock.mockReset().mockResolvedValue({
      configured: true,
      rates: { "16": { domicile: 500, stopdesk: 300 }, "31": { domicile: 800, stopdesk: 500 } },
    });
    zrMock.mockReset().mockResolvedValue({
      configured: true,
      rates: { "16": { domicile: 600, stopdesk: 350 }, "31": { domicile: 900, stopdesk: 550 } },
    });
    setShippingRateSource("auto");
    upsertStoreConfig({
      id: "friendz",
      name: "FRiendz",
      shippingSource: null,
      tagline: "FRiendz",
      taglineAr: "",
      announcement: "",
      accentColor: "#6366f1",
      active: true,
    });
  });

  it("uses the selected carrier tariff table for product pages and checkout computation", async () => {
    setShippingRateSource("zrexpress");
    expect(getShippingRateSource()).toBe("zrexpress");

    const zrRes = await getConfiguredShippingRates();
    expect(zrRes.resolvedCarrier).toBe("zrexpress");
    expect(zrRes.rates["16"]).toEqual({ domicile: 600, stopdesk: 350 });

    const feeHome = await computeConfiguredShippingFee({
      wilaya: "الجزائر",
      delivery: "home",
      items: [{ productId: "p-013", quantity: 1, color: "Noir", size: "M" }],
    });
    expect(feeHome).toBe(600);

    setShippingRateSource("ecotrack");
    const feeStopdesk = await computeConfiguredShippingFee({
      wilaya: "وهران",
      delivery: "office",
      items: [{ productId: "p-013", quantity: 1, color: "Noir", size: "M" }],
    });
    expect(feeStopdesk).toBe(500);

    const diag = await getShippingRateDiagnostics();
    expect(diag.source).toBe("ecotrack");
    expect(diag.resolvedCarrier).toBe("ecotrack");
    expect(diag.available.ecom.count).toBe(2);
    expect(diag.available.ecotrack.count).toBe(2);
    expect(diag.available.zrexpress.count).toBe(2);
  });

  it("falls back automatically when a requested carrier is empty/disconnected and supports per-boutique override", async () => {
    ecomMock.mockResolvedValue({ configured: false, rates: {} });
    setShippingRateSource("ecom");

    const fallbackRes = await getConfiguredShippingRates();
    expect(fallbackRes.resolvedCarrier).toBe("ecotrack");

    // Configure global to DHD, but FRiendz to ZR Express
    setShippingRateSource("ecotrack");
    upsertStoreConfig({
      id: "friendz",
      name: "FRiendz",
      shippingSource: "zrexpress",
      tagline: "FRiendz",
      taglineAr: "",
      announcement: "",
      accentColor: "#6366f1",
      active: true,
    });

    const friendzRates = await getConfiguredShippingRates({ storeSlugOrId: "friendz" });
    expect(friendzRates.resolvedCarrier).toBe("zrexpress");
    expect(friendzRates.rates["16"].domicile).toBe(600);

    const friendzFee = await computeConfiguredShippingFee({
      wilaya: "Alger",
      delivery: "office",
      storeSlug: "friendz",
      items: [{ productId: "p-013", quantity: 1, color: "Noir", size: "M" }],
    });
    expect(friendzFee).toBe(350);
  });
});
