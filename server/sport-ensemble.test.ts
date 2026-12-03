import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import SportEnsembleLanding from "../client/src/pages/SportEnsembleLanding";
import { trpc } from "../client/src/lib/trpc";
import { abayaCommunesByWilaya } from "../client/src/lib/abaya-communes";
import { CATALOG_STORAGE_KEY, getCatalogProducts, products } from "../client/src/lib/store-data";
import { trackPixelEvent, type PixelConfig } from "../client/src/lib/tracking";
import { shippingFeeFor } from "../shared/shipping";
import {
  listAbandonedCheckouts,
  listCheckoutOrders,
  saveCheckoutDraft,
  submitCheckoutOrder,
  validateFullCheckoutPayload,
} from "./checkout";

afterEach(() => vi.unstubAllGlobals());

function setupPixelEnv(config: PixelConfig) {
  const win: Record<string, any> = {
    __MISS_SITE_PIXEL_CONFIG: config,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    location: {
      search: "?fbclid=IwAR_SPORT_123&ttclid=TT_SPORT_456&utm_source=tiktok",
      href: "https://missensuelle.onrender.com/sport?fbclid=IwAR_SPORT_123",
    },
  };
  const scripts: Array<{ dataset: Record<string, string>; src: string; textContent: string; async: boolean }> = [];
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", {
    cookie: "_fbp=fb.1.1700000000000.99887766; _fbc=fb.1.1700000000000.IwAR_SPORT_123",
    visibilityState: "visible",
    addEventListener: () => {},
    createElement: () => ({ dataset: {}, src: "", textContent: "", async: false }),
    querySelector: (selector: string) =>
      selector.includes("facebook")
        ? scripts.find(s => s.dataset.missFacebookPixel)
        : scripts.find(s => s.dataset.missTiktokCustom),
    head: { appendChild: (s: typeof scripts[number]) => scripts.push(s) },
  });
  return { win, scripts };
}

describe("Ensemble Sport Chic (p-013) catalog, Hero-style landing, pixels & abandoned checkouts", () => {
  it("registers p-013 at 6900 DA promo (oldPrice 9000 DA), without 1+1 offer, and with Hero-derived variant photos", () => {
    const sport = products.find(p => p.id === "p-013");
    expect(sport).toBeDefined();
    expect(sport?.slug).toBe("ensemble-sport-femme");
    expect(sport?.name).toBe("Ensemble Sport Chic");
    expect(sport?.price).toBe(6900);
    expect(sport?.oldPrice).toBe(9000);
    expect(sport?.packPrice).toBeUndefined();
    expect(sport?.landingTemplate).toBe("sport");
    expect(sport?.image).toBe("/images/sport/hero-sport.jpg");
    expect(sport?.colors).toEqual(["أسود", "أحمر بوردو"]);
    expect(sport?.variantImages).toEqual([
      { name: "أسود", image: "/images/sport/variant-noir.jpg" },
      { name: "أحمر بوردو", image: "/images/sport/variant-bordeaux.jpg" },
    ]);
  });

  it("auto-injects p-013 and migrates legacy 7600 DA / 1+1 drafts via getCatalogProducts", () => {
    const legacy = products.map(p => (p.id === "p-013" ? { ...p, price: 7600 } : p));
    let stored = JSON.stringify(legacy);
    const fakeStorage = {
      getItem: (key: string) => (key === CATALOG_STORAGE_KEY ? stored : null),
      setItem: (key: string, val: string) => {
        if (key === CATALOG_STORAGE_KEY) stored = val;
      },
    };
    const origWin = (globalThis as { window?: unknown }).window;
    const origLs = (globalThis as { localStorage?: unknown }).localStorage;
    Object.assign(globalThis, {
      window: { localStorage: fakeStorage, addEventListener: () => {}, dispatchEvent: () => true },
      localStorage: fakeStorage,
    });
    try {
      const migrated = getCatalogProducts();
      const injected = migrated.find(p => p.id === "p-013");
      expect(injected).toBeDefined();
      expect(injected?.price).toBe(6900);
      expect(injected?.oldPrice).toBe(9000);
      expect(injected?.packPrice).toBeUndefined();
    } finally {
      Object.assign(globalThis, { window: origWin, localStorage: origLs });
    }
  });

  it("renders SportEnsembleLanding in Hero burgundy + chick-yellow style with 6900 DA / 9000 DA promo", () => {
    const qc = new QueryClient();
    const trpcClient = trpc.createClient({
      links: [httpBatchLink({ url: "http://localhost:3000/api/trpc", transformer: superjson })],
    });
    const html = renderToStaticMarkup(
      createElement(
        trpc.Provider,
        { client: trpcClient, queryClient: qc },
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(SportEnsembleLanding, { product: products.find(p => p.id === "p-013") })
        )
      )
    );
    expect(html).toContain("/images/sport/hero-sport.jpg");
    expect(html).toContain("/images/sport/variant-noir.jpg");
    expect(html).toContain("/images/sport/variant-bordeaux.jpg");
    expect(html).toMatch(/6[\s\u00a0\u202f]?900\s*DA/);
    expect(html).toMatch(/9[\s\u00a0\u202f]?000\s*DA/);
    expect(html).toContain("وفري");
    expect(html).not.toContain("1 acheté = 1 offerte");
    expect(html).toContain("قماش مريح");
    expect(html).toContain("مقاس لجميع الأجسام");
    expect(html).toContain("ألوان عصرية");
    expect(html).toContain("أسود");
    expect(html).toContain("أحمر بوردو");
    expect(html).toContain("16 - الجزائر");
    expect(html).toContain("58 - المنيعة");
  });

  it("captures abandoned checkout draft for p-013 at 6900 DA (1 pc) and removes it upon order submission", async () => {
    const token = "aa0e8400-e29b-41d4-a716-446655440014";
    const abandonedPhone = "0552987654";

    const draftResult = await saveCheckoutDraft({
      token,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "إيناس منصوري",
        phone: abandonedPhone,
        wilaya: "الجزائر",
        commune: "حيدرة",
        address: "حيدرة",
        note: "اللون: أحمر بوردو",
        delivery: "home",
        items: [
          {
            productId: "p-013",
            quantity: 1,
            color: "أحمر بوردو",
            size: "Standard",
          },
        ],
      },
    });
    expect(draftResult.accepted).toBe(true);

    const abandonedList = await listAbandonedCheckouts();
    const draft = abandonedList.find(item => item.phone === abandonedPhone);
    expect(draft).toBeDefined();
    expect(draft?.product).toContain("Ensemble Sport Chic");
    expect(draft?.total).toBe(6900);
    expect(draft?.color).toBe("أحمر بوردو");
    expect(draft?.quantity).toBe(1);

    expect(abayaCommunesByWilaya["الجزائر"]).toContain("حيدرة");
    const validated = validateFullCheckoutPayload({
      source: "product",
      customer: "إيناس منصوري",
      phone: abandonedPhone,
      wilaya: "الجزائر",
      commune: "حيدرة",
      address: "حيدرة",
      note: "اللون: أحمر بوردو",
      delivery: "home",
      items: [
        {
          productId: "p-013",
          quantity: 1,
          color: "أحمر بوردو",
          size: "Standard",
        },
      ],
    });
    expect(validated.phone).toBe(abandonedPhone);

    const expectedDelivery = shippingFeeFor(undefined, "الجزائر", "home", ["p-013"]);
    const orderResult = await submitCheckoutOrder({
      token,
      payload: {
        source: "product",
        customer: "إيناس منصوري",
        phone: abandonedPhone,
        wilaya: "الجزائر",
        commune: "حيدرة",
        address: "حيدرة",
        delivery: "home",
        items: [
          {
            productId: "p-013",
            quantity: 1,
            color: "أحمر بوردو",
            size: "Standard",
          },
        ],
        tracking: {
          fbclid: "IwAR_SPORT_123",
          fbc: "fb.1.1700000000000.IwAR_SPORT_123",
          fbp: "fb.1.1700000000000.99887766",
          ttclid: "TT_SPORT_456",
          utmSource: "tiktok",
          eventId: "purchase_sport_test_2",
        },
      },
    });

    expect(orderResult.created).toBe(true);
    expect(orderResult.total).toBe(6900 + expectedDelivery);

    const remainingAbandoned = await listAbandonedCheckouts();
    expect(remainingAbandoned.some(item => item.phone === abandonedPhone)).toBe(false);

    const orders = await listCheckoutOrders();
    const createdOrder = orders.find(o => o.id === orderResult.orderNumber);
    expect(createdOrder?.productId).toBe("p-013");
    expect(createdOrder?.total).toBe(6900 + expectedDelivery);
    expect(createdOrder?.attribution?.fbclid).toBe("IwAR_SPORT_123");
    expect(createdOrder?.attribution?.ttclid).toBe("TT_SPORT_456");
  });

  it("fires Meta fbq (clean payload + Advanced Matching + eventID) and TikTok ttq events for p-013", () => {
    const { win } = setupPixelEnv({
      facebookPixelId: "1704139624720433",
      tiktokPixelId: "TEST_TIKTOK_SPORT",
      tiktokCode: "",
    });

    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: "p-013",
      content_ids: ["p-013"],
      content_name: "Ensemble Sport Chic",
      value: 6900,
      currency: "DZD",
    });

    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: "p-013",
      content_ids: ["p-013"],
      content_name: "Ensemble Sport Chic - أسود",
      value: 6900,
      currency: "DZD",
      num_items: 1,
    });

    trackPixelEvent("InitiateCheckout", {
      content_type: "product",
      content_id: "p-013",
      content_ids: ["p-013"],
      content_name: "Ensemble Sport Chic",
      value: 6900,
      currency: "DZD",
      num_items: 1,
    });

    trackPixelEvent("Purchase", {
      content_type: "product",
      content_id: "p-013",
      content_ids: ["p-013"],
      content_name: "Ensemble Sport Chic",
      value: 7400,
      currency: "DZD",
      order_id: "MS-SPORT-02",
      event_id: "purchase_MS-SPORT-02",
      num_items: 1,
      phone: "0552987654",
      customer: "إيناس منصوري",
      wilaya: "الجزائر",
      commune: "حيدرة",
    });

    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "ViewContent")).toBe(true);
    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "AddToCart")).toBe(true);
    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "InitiateCheckout")).toBe(true);

    const fbPurchase = win.fbq.queue.find((c: unknown[]) => c[0] === "track" && c[1] === "Purchase");
    expect(fbPurchase).toBeDefined();
    expect(fbPurchase[2]).not.toHaveProperty("phone");
    expect(fbPurchase[2]).not.toHaveProperty("customer");
    expect(fbPurchase[3]).toEqual({ eventID: "purchase_MS-SPORT-02" });

    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "Purchase")).toBe(true);
    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "CompletePayment")).toBe(true);
  });
});
