import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import JupeLanding from "../client/src/pages/JupeLanding";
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
      search: "?fbclid=IwAR_JUPE_123&ttclid=TT_JUPE_456&utm_source=fb",
      href: "https://missensuelle.onrender.com/jupe?fbclid=IwAR_JUPE_123",
    },
  };
  const scripts: Array<{ dataset: Record<string, string>; src: string; textContent: string; async: boolean }> = [];
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", {
    cookie: "_fbp=fb.1.1700000000000.99887766; _fbc=fb.1.1700000000000.IwAR_JUPE_123",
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

describe("Jupe Cuir Noir (p-016) catalog, floating CTA, upgraded COD form, pixels & abandoned checkouts", () => {
  it("registers p-016 at 2900 DA with jupe landingTemplate and extracted images", () => {
    const jupe = products.find(p => p.id === "p-016");
    expect(jupe).toBeDefined();
    expect(jupe?.slug).toBe("jupe-cuir-noir");
    expect(jupe?.name).toBe("Jupe Cuir Noir");
    expect(jupe?.arName).toBe("تنورة سوداء جلدية");
    expect(jupe?.price).toBe(2900);
    expect(jupe?.landingTemplate).toBe("jupe");
    expect(jupe?.image).toBe("/images/jupe/hero-jupe.jpg");
    expect(jupe?.gallery?.length).toBe(5);
  });

  it("auto-injects p-016 via getCatalogProducts when missing from stored localStorage", () => {
    const legacy = products.filter(p => p.id !== "p-016");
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
      const injected = migrated.find(p => p.id === "p-016");
      expect(injected).toBeDefined();
      expect(injected?.slug).toBe("jupe-cuir-noir");
      expect(injected?.price).toBe(2900);
    } finally {
      Object.assign(globalThis, { window: origWin, localStorage: origLs });
    }
  });

  it("renders JupeLanding with sticky floating CTA, upgraded COD form (sizes, delivery, 58 wilayas) & images", () => {
    const queryClient = new QueryClient();
    const trpcClient = trpc.createClient({
      links: [httpBatchLink({ url: "http://127.0.0.1:0/api/trpc", transformer: superjson })],
    });
    const html = renderToStaticMarkup(
      createElement(
        trpc.Provider,
        { client: trpcClient, queryClient },
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(JupeLanding, { product: products.find(p => p.id === "p-016") }),
        ),
      ),
    );
    expect(html).toContain("/images/jupe/hero-jupe.jpg");
    expect(html).toContain("/images/jupe/gal-1.jpg");
    expect(html).toContain("/images/jupe/bot-jupe.jpg");
    expect(html).toContain("jp-sticky");
    expect(html).toContain("2900 DA");
    expect(html).toContain(">S<");
    expect(html).toContain(">M<");
    expect(html).toContain(">L<");
    expect(html).toContain(">XL<");
    expect(html).toContain(">XXL<");
    expect(html).toContain("Stopdesk");
    expect(html).toContain("الجزائر");
    expect(html).toContain("تمنراست");
  });

  it("captures abandoned checkout draft for p-016 and converts it cleanly on submit", async () => {
    const token = "dd0e8400-e29b-41d4-a716-446655440017";
    const customerPhone = "0554332211";

    const draftResult = await saveCheckoutDraft({
      token,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "سارة بن علي",
        phone: customerPhone,
        wilaya: "الجزائر",
        commune: "القبة",
        address: "القبة",
        delivery: "home",
        items: [
          {
            productId: "p-016",
            quantity: 1,
            color: "Noir",
            size: "L",
          },
        ],
      },
    });
    expect(draftResult.accepted).toBe(true);

    const abandonedList = await listAbandonedCheckouts();
    const draft = abandonedList.find(item => item.phone === customerPhone);
    expect(draft).toBeDefined();
    expect(draft?.product).toContain("Jupe Cuir Noir");
    expect(draft?.total).toBe(2900);

    expect(abayaCommunesByWilaya["الجزائر"]).toContain("القبة");
    const validated = validateFullCheckoutPayload({
      source: "product",
      customer: "سارة بن علي",
      phone: customerPhone,
      wilaya: "الجزائر",
      commune: "القبة",
      address: "القبة",
      delivery: "home",
      items: [
        {
          productId: "p-016",
          quantity: 1,
          color: "Noir",
          size: "L",
        },
      ],
    });
    expect(validated.phone).toBe(customerPhone);

    const expectedDelivery = shippingFeeFor(undefined, "الجزائر", "home", ["p-016"]);
    const orderResult = await submitCheckoutOrder({
      token,
      payload: {
        source: "product",
        customer: "سارة بن علي",
        phone: customerPhone,
        wilaya: "الجزائر",
        commune: "القبة",
        address: "القبة",
        delivery: "home",
        items: [
          {
            productId: "p-016",
            quantity: 1,
            color: "Noir",
            size: "L",
          },
        ],
        tracking: {
          fbclid: "IwAR_JUPE_123",
          fbc: "fb.1.1700000000000.IwAR_JUPE_123",
          fbp: "fb.1.1700000000000.99887766",
          ttclid: "TT_JUPE_456",
          utmSource: "fb",
          eventId: "purchase_jupe_test_1",
        },
      },
    });

    expect(orderResult.created).toBe(true);
    expect(orderResult.total).toBe(2900 + expectedDelivery);

    const remainingAbandoned = await listAbandonedCheckouts();
    expect(remainingAbandoned.some(item => item.phone === customerPhone)).toBe(false);

    const orders = await listCheckoutOrders();
    const createdOrder = orders.find(o => o.id === orderResult.orderNumber);
    expect(createdOrder?.productId).toBe("p-016");
    expect(createdOrder?.total).toBe(2900 + expectedDelivery);
    expect(createdOrder?.attribution?.fbclid).toBe("IwAR_JUPE_123");
    expect(createdOrder?.attribution?.ttclid).toBe("TT_JUPE_456");
  });

  it("fires Meta fbq (with eventID) and TikTok ttq events for p-016", () => {
    const { win } = setupPixelEnv({
      facebookPixelId: "1234567890",
      tiktokPixelId: "TT_JUPE_PX",
      tiktokCode: "",
    });

    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: "p-016",
      content_ids: ["p-016"],
      content_name: "تنورة سوداء جلدية",
      value: 2900,
      currency: "DZD",
    });

    trackPixelEvent("Purchase", {
      content_type: "product",
      content_id: "p-016",
      content_ids: ["p-016"],
      content_name: "تنورة سوداء جلدية",
      value: 3400,
      currency: "DZD",
      order_id: "MS-JUPE-01",
      event_id: "purchase_MS-JUPE-01",
      phone: "0554332211",
      customer: "سارة بن علي",
    });

    const fbPurchase = win.fbq.queue.find((c: unknown[]) => c[0] === "track" && c[1] === "Purchase");
    expect(fbPurchase).toBeDefined();
    expect(fbPurchase?.[2]).not.toHaveProperty("phone");
    expect(fbPurchase?.[3]).toEqual({ eventID: "purchase_MS-JUPE-01" });

    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "Purchase")).toBe(true);
    expect(win.ttq.some((c: unknown[]) => c[0] === "track" && c[1] === "CompletePayment")).toBe(true);
  });
});
