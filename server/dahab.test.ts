import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import DahabLanding, { DAHAB_SHADES } from "../client/src/pages/DahabLanding";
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
      search: "?fbclid=IwAR_DAHAB_123&ttclid=TT_DAHAB_456&utm_source=fb",
      href: "https://missensuelle.onrender.com/dahab?fbclid=IwAR_DAHAB_123",
    },
  };
  const scripts: Array<{ dataset: Record<string, string>; src: string; textContent: string; async: boolean }> = [];
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", {
    cookie: "_fbp=fb.1.1700000000000.55667788; _fbc=fb.1.1700000000000.IwAR_DAHAB_123",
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

describe("Lentilles Dahab Original (p-015) catalog, 8 Miss Sensuelle variants, 2+1 pack & tracking", () => {
  it("registers p-015 at 2000 DA (oldPrice 2900 DA, packPrice 4000 DA for 2+1) with 8 shades", () => {
    const dahab = products.find(p => p.id === "p-015");
    expect(dahab).toBeDefined();
    expect(dahab?.slug).toBe("lentilles-dahab");
    expect(dahab?.name).toBe("Lentilles Dahab Original");
    expect(dahab?.arName).toBe("عدسات دهب الأصلية");
    expect(dahab?.price).toBe(2000);
    expect(dahab?.oldPrice).toBe(2900);
    expect(dahab?.packPrice).toBe(4000);
    expect(dahab?.landingTemplate).toBe("dahab");
    expect(dahab?.image).toBe("/images/dahab/hero-dahab.jpg");
    expect(dahab?.colors).toEqual([
      "Green 5",
      "Sky 13",
      "Lumirer Green",
      "Solitaire",
      "Sabrin Gray",
      "Hazel 2",
      "Diamond 11",
      "Lumirer Bleu",
    ]);
    expect(dahab?.variantImages?.length).toBe(8);
    expect(DAHAB_SHADES.length).toBe(8);
  });

  it("auto-injects p-015 via getCatalogProducts when missing from stored localStorage", () => {
    const legacy = products.filter(p => p.id !== "p-015");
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
      const injected = migrated.find(p => p.id === "p-015");
      expect(injected).toBeDefined();
      expect(injected?.price).toBe(2000);
      expect(injected?.packPrice).toBe(4000);
      expect(injected?.slug).toBe("lentilles-dahab");
    } finally {
      Object.assign(globalThis, { window: origWin, localStorage: origLs });
    }
  });

  it("renders DahabLanding with all 8 shade photos, 2000 DA & 4000 DA 2+1 promo, specs & 58 wilayas", () => {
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
          createElement(DahabLanding, { product: products.find(p => p.id === "p-015") })
        )
      )
    );
    expect(html).toContain("/images/dahab/hero-dahab.jpg");
    for (const shade of DAHAB_SHADES) {
      expect(html).toContain(shade.image);
      expect(html).toContain(shade.value);
    }
    expect(html).toMatch(/2[\s\u00a0\u202f]?000\s*DA/);
    expect(html).toMatch(/4[\s\u00a0\u202f]?000\s*DA/);
    expect(html).toContain("DIA: 14.2 mm");
    expect(html).toContain("تشري 2 وتدي 1 باطل");
    expect(html).toContain("16 - الجزائر");
    expect(html).toContain("58 - المنيعة");
  });

  it("captures abandoned checkout draft for p-015 and computes packPrice 4000 DA on 2+1 order", async () => {
    const token = "cc0e8400-e29b-41d4-a716-446655440016";
    const customerPhone = "0771223344";

    const draftResult = await saveCheckoutDraft({
      token,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "ياسمين قاسمي",
        phone: customerPhone,
        wilaya: "الجزائر",
        commune: "القبة",
        address: "القبة",
        note: "عرض 2 + 1 مجاناً | الألوان: Hazel 2 + Solitaire + Green 5",
        delivery: "home",
        items: [
          {
            productId: "p-015",
            quantity: 2,
            color: "Hazel 2 + Solitaire + Green 5",
            size: "3 أزواج (2+1 مجاناً)",
          },
        ],
      },
    });
    expect(draftResult.accepted).toBe(true);

    const abandonedList = await listAbandonedCheckouts();
    const draft = abandonedList.find(item => item.phone === customerPhone);
    expect(draft).toBeDefined();
    expect(draft?.product).toContain("Lentilles Dahab Original");
    expect(draft?.total).toBe(4000);
    expect(draft?.quantity).toBe(2);

    expect(abayaCommunesByWilaya["الجزائر"]).toContain("القبة");
    const validated = validateFullCheckoutPayload({
      source: "product",
      customer: "ياسمين قاسمي",
      phone: customerPhone,
      wilaya: "الجزائر",
      commune: "القبة",
      address: "القبة",
      delivery: "home",
      items: [
        {
          productId: "p-015",
          quantity: 2,
          color: "Hazel 2 + Solitaire + Green 5",
          size: "3 أزواج (2+1 مجاناً)",
        },
      ],
    });
    expect(validated.phone).toBe(customerPhone);

    const expectedDelivery = shippingFeeFor(undefined, "الجزائر", "home", ["p-015"]);
    const orderResult = await submitCheckoutOrder({
      token,
      payload: {
        source: "product",
        customer: "ياسمين قاسمي",
        phone: customerPhone,
        wilaya: "الجزائر",
        commune: "القبة",
        address: "القبة",
        delivery: "home",
        items: [
          {
            productId: "p-015",
            quantity: 2,
            color: "Hazel 2 + Solitaire + Green 5",
            size: "3 أزواج (2+1 مجاناً)",
          },
        ],
        tracking: {
          fbclid: "IwAR_DAHAB_123",
          fbc: "fb.1.1700000000000.IwAR_DAHAB_123",
          fbp: "fb.1.1700000000000.55667788",
          ttclid: "TT_DAHAB_456",
          utmSource: "fb",
          eventId: "purchase_dahab_test_1",
        },
      },
    });

    expect(orderResult.created).toBe(true);
    expect(orderResult.total).toBe(4000 + expectedDelivery);

    const remainingAbandoned = await listAbandonedCheckouts();
    expect(remainingAbandoned.some(item => item.phone === customerPhone)).toBe(false);

    const orders = await listCheckoutOrders();
    const createdOrder = orders.find(o => o.id === orderResult.orderNumber);
    expect(createdOrder?.productId).toBe("p-015");
    expect(createdOrder?.total).toBe(4000 + expectedDelivery);
    expect(createdOrder?.attribution?.fbclid).toBe("IwAR_DAHAB_123");
    expect(createdOrder?.attribution?.ttclid).toBe("TT_DAHAB_456");
  });

  it("fires Meta fbq (clean payload + eventID) and TikTok ttq events for p-015", () => {
    const { win } = setupPixelEnv({
      facebookPixelId: "1704139624720433",
      tiktokPixelId: "TEST_TIKTOK_DAHAB",
      tiktokCode: "",
    });

    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: "p-015",
      content_ids: ["p-015"],
      content_name: "Lentilles Dahab Original",
      value: 2000,
      currency: "DZD",
    });

    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: "p-015",
      content_ids: ["p-015"],
      content_name: "Lentilles Dahab Original - Solitaire",
      value: 2000,
      currency: "DZD",
      num_items: 1,
    });

    trackPixelEvent("Purchase", {
      content_type: "product",
      content_id: "p-015",
      content_ids: ["p-015"],
      content_name: "Lentilles Dahab Original",
      value: 2500,
      currency: "DZD",
      order_id: "MS-DAHAB-01",
      event_id: "purchase_MS-DAHAB-01",
      num_items: 1,
      phone: "0771223344",
      customer: "ياسمين قاسمي",
      wilaya: "الجزائر",
      commune: "القبة",
    });

    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "ViewContent")).toBe(true);
    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "AddToCart")).toBe(true);

    const fbPurchase = win.fbq.queue.find((c: unknown[]) => c[0] === "track" && c[1] === "Purchase");
    expect(fbPurchase).toBeDefined();
    expect(fbPurchase[2]).not.toHaveProperty("phone");
    expect(fbPurchase[2]).not.toHaveProperty("customer");
    expect(fbPurchase[3]).toEqual({ eventID: "purchase_MS-DAHAB-01" });

    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "Purchase")).toBe(true);
    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "CompletePayment")).toBe(true);
  });
});
