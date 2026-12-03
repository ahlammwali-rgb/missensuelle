import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import PyjamaHiverLanding from "../client/src/pages/PyjamaHiverLanding";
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
      search: "?fbclid=IwAR_PYJAMA_HIVER_123&ttclid=TT_PYJAMA_HIVER_456&utm_source=meta",
      href: "https://missensuelle.onrender.com/pyjama-hiver?fbclid=IwAR_PYJAMA_HIVER_123",
    },
  };
  const scripts: Array<{ dataset: Record<string, string>; src: string; textContent: string; async: boolean }> = [];
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", {
    cookie: "_fbp=fb.1.1700000000000.11223344; _fbc=fb.1.1700000000000.IwAR_PYJAMA_HIVER_123",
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

describe("Pyjama Hiver 3 Pièces Fashion Home (p-014) catalog, SSR, abandoned checkouts & pixels", () => {
  it("registers p-014 at 4600 DA (oldPrice 5500 DA) with pyjama-hiver template and extracted photos", () => {
    const pyjamaHiver = products.find(p => p.id === "p-014");
    expect(pyjamaHiver).toBeDefined();
    expect(pyjamaHiver?.slug).toBe("pyjama-hiver-3-pieces");
    expect(pyjamaHiver?.name).toBe("Pyjama Hiver 3 Pièces");
    expect(pyjamaHiver?.arName).toBe("طقم بيجامة شتوي");
    expect(pyjamaHiver?.price).toBe(4600);
    expect(pyjamaHiver?.oldPrice).toBe(5500);
    expect(pyjamaHiver?.landingTemplate).toBe("pyjama-hiver");
    expect(pyjamaHiver?.image).toBe("/images/pyjama-hiver/hero.jpg");
    expect(pyjamaHiver?.gallery).toEqual([
      "/images/pyjama-hiver/hero.jpg",
      "/images/pyjama-hiver/q0.jpg",
      "/images/pyjama-hiver/q1.jpg",
      "/images/pyjama-hiver/q2.jpg",
      "/images/pyjama-hiver/q3.jpg",
    ]);
  });

  it("auto-injects p-014 via getCatalogProducts when older localStorage catalogs omit it", () => {
    const legacy = products.filter(p => p.id !== "p-014");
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
      const injected = migrated.find(p => p.id === "p-014");
      expect(injected).toBeDefined();
      expect(injected?.price).toBe(4600);
      expect(injected?.oldPrice).toBe(5500);
      expect(injected?.slug).toBe("pyjama-hiver-3-pieces");
    } finally {
      Object.assign(globalThis, { window: origWin, localStorage: origLs });
    }
  });

  it("renders PyjamaHiverLanding in Fashion Home RTL magenta style with 4600 DA / 5500 DA & 3-piece photos", () => {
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
          createElement(PyjamaHiverLanding, { product: products.find(p => p.id === "p-014") })
        )
      )
    );
    expect(html).toContain("Fashion Home");
    expect(html).toContain("Confort &amp; Élégance");
    expect(html).toContain("/images/pyjama-hiver/hero.jpg");
    expect(html).toContain("/images/pyjama-hiver/q0.jpg");
    expect(html).toContain("/images/pyjama-hiver/q1.jpg");
    expect(html).toContain("/images/pyjama-hiver/q2.jpg");
    expect(html).toContain("/images/pyjama-hiver/q3.jpg");
    expect(html).toMatch(/4[\s\u00a0\u202f]?600\s*(?:<small>)?DA/);
    expect(html).toMatch(/5[\s\u00a0\u202f]?500\s*DA/);
    expect(html).toContain("900 DA");
    expect(html).toContain("هدية مفاجئة مع كل طلب");
    expect(html).toContain("روب مريح ودافئ");
    expect(html).toContain("نسيج قطني ناعم");
    expect(html).toContain("16 - الجزائر");
    expect(html).toContain("58 - المنيعة");
  });

  it("captures abandoned checkout draft for p-014 at 4600 DA and cleans up upon full order submission", async () => {
    const token = "bb0e8400-e29b-41d4-a716-446655440015";
    const abandonedPhone = "0663112233";

    const draftResult = await saveCheckoutDraft({
      token,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "سارة بن علي",
        phone: abandonedPhone,
        wilaya: "الجزائر",
        commune: "باب الزوار",
        address: "باب الزوار",
        note: "طقم 3 قطع + 🎁 هدية مفاجئة",
        delivery: "home",
        items: [
          {
            productId: "p-014",
            quantity: 1,
            color: "أبيض كريمي",
            size: "Standard",
          },
        ],
      },
    });
    expect(draftResult.accepted).toBe(true);

    const abandonedList = await listAbandonedCheckouts();
    const draft = abandonedList.find(item => item.phone === abandonedPhone);
    expect(draft).toBeDefined();
    expect(draft?.product).toContain("Pyjama Hiver 3 Pièces");
    expect(draft?.total).toBe(4600);
    expect(draft?.quantity).toBe(1);

    expect(abayaCommunesByWilaya["الجزائر"]).toContain("باب الزوار");
    const validated = validateFullCheckoutPayload({
      source: "product",
      customer: "سارة بن علي",
      phone: abandonedPhone,
      wilaya: "الجزائر",
      commune: "باب الزوار",
      address: "باب الزوار",
      note: "طقم 3 قطع + 🎁 هدية مفاجئة",
      delivery: "home",
      items: [
        {
          productId: "p-014",
          quantity: 1,
          color: "أبيض كريمي",
          size: "Standard",
        },
      ],
    });
    expect(validated.phone).toBe(abandonedPhone);

    const expectedDelivery = shippingFeeFor(undefined, "الجزائر", "home", ["p-014"]);
    const orderResult = await submitCheckoutOrder({
      token,
      payload: {
        source: "product",
        customer: "سارة بن علي",
        phone: abandonedPhone,
        wilaya: "الجزائر",
        commune: "باب الزوار",
        address: "باب الزوار",
        delivery: "home",
        items: [
          {
            productId: "p-014",
            quantity: 1,
            color: "أبيض كريمي",
            size: "Standard",
          },
        ],
        tracking: {
          fbclid: "IwAR_PYJAMA_HIVER_123",
          fbc: "fb.1.1700000000000.IwAR_PYJAMA_HIVER_123",
          fbp: "fb.1.1700000000000.11223344",
          ttclid: "TT_PYJAMA_HIVER_456",
          utmSource: "meta",
          eventId: "purchase_pyjama_hiver_test_1",
        },
      },
    });

    expect(orderResult.created).toBe(true);
    expect(orderResult.total).toBe(4600 + expectedDelivery);

    const remainingAbandoned = await listAbandonedCheckouts();
    expect(remainingAbandoned.some(item => item.phone === abandonedPhone)).toBe(false);

    const orders = await listCheckoutOrders();
    const createdOrder = orders.find(o => o.id === orderResult.orderNumber);
    expect(createdOrder?.productId).toBe("p-014");
    expect(createdOrder?.total).toBe(4600 + expectedDelivery);
    expect(createdOrder?.attribution?.fbclid).toBe("IwAR_PYJAMA_HIVER_123");
    expect(createdOrder?.attribution?.ttclid).toBe("TT_PYJAMA_HIVER_456");
  });

  it("fires Meta fbq (clean payload + eventID) and TikTok ttq events for p-014", () => {
    const { win } = setupPixelEnv({
      facebookPixelId: "1704139624720433",
      tiktokPixelId: "TEST_TIKTOK_HIVER",
      tiktokCode: "",
    });

    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: "p-014",
      content_ids: ["p-014"],
      content_name: "Pyjama Hiver 3 Pièces",
      value: 4600,
      currency: "DZD",
    });

    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: "p-014",
      content_ids: ["p-014"],
      content_name: "Pyjama Hiver 3 Pièces",
      value: 4600,
      currency: "DZD",
      num_items: 1,
    });

    trackPixelEvent("InitiateCheckout", {
      content_type: "product",
      content_id: "p-014",
      content_ids: ["p-014"],
      content_name: "Pyjama Hiver 3 Pièces",
      value: 4600,
      currency: "DZD",
      num_items: 1,
    });

    trackPixelEvent("Purchase", {
      content_type: "product",
      content_id: "p-014",
      content_ids: ["p-014"],
      content_name: "Pyjama Hiver 3 Pièces",
      value: 5100,
      currency: "DZD",
      order_id: "MS-HIVER-01",
      event_id: "purchase_MS-HIVER-01",
      num_items: 1,
      phone: "0663112233",
      customer: "سارة بن علي",
      wilaya: "الجزائر",
      commune: "باب الزوار",
    });

    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "ViewContent")).toBe(true);
    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "AddToCart")).toBe(true);
    expect(win.fbq.queue.some((c: unknown[]) => c[0] === "track" && c[1] === "InitiateCheckout")).toBe(true);

    const fbPurchase = win.fbq.queue.find((c: unknown[]) => c[0] === "track" && c[1] === "Purchase");
    expect(fbPurchase).toBeDefined();
    expect(fbPurchase[2]).not.toHaveProperty("phone");
    expect(fbPurchase[2]).not.toHaveProperty("customer");
    expect(fbPurchase[3]).toEqual({ eventID: "purchase_MS-HIVER-01" });

    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "Purchase")).toBe(true);
    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "CompletePayment")).toBe(true);
  });
});
