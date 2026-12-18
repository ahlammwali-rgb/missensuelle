import { describe, expect, it } from "vitest";
import type { CheckoutOrder as Order } from "@shared/checkout";
import { products } from "../client/src/lib/store-data";
import { computeOrderMetrics } from "../client/src/lib/order-metrics";

function makeOrder(partial: Partial<Order>): Order {
  return {
    id: partial.id ?? "MS-1",
    dbId: partial.dbId ?? 1,
    createdAt: partial.createdAt ?? new Date().toISOString(),
    customer: partial.customer ?? "Cliente",
    phone: partial.phone ?? "0550000000",
    productId: partial.productId ?? "p-016",
    product: partial.product ?? "Jupe Cuir Noir × 1",
    quantity: partial.quantity ?? 1,
    total: partial.total ?? 3400,
    delivery: partial.delivery ?? "home",
    wilaya: partial.wilaya ?? "الجزائر",
    commune: partial.commune ?? "القبة",
    address: "",
    note: partial.note ?? "",
    status: partial.status ?? "nouvelle",
    attribution: partial.attribution,
    isDelivered: partial.isDelivered,
    returnReceived: partial.returnReceived,
    archived: partial.archived,
  };
}

describe("computeOrderMetrics", () => {
  it("computes confirmation rate and delivery rate by platform, product, and platform x product matrix", () => {
    const orders: Order[] = [
      makeOrder({
        id: "MS-1",
        productId: "p-016",
        product: "Jupe Cuir Noir × 1",
        status: "transferee",
        isDelivered: true,
        total: 3400,
        attribution: { channel: "tiktok" },
      }),
      makeOrder({
        id: "MS-2",
        productId: "p-016",
        product: "Jupe Cuir Noir × 1",
        status: "transferee",
        isDelivered: false,
        returnReceived: true,
        total: 3400,
        attribution: { channel: "tiktok" },
      }),
      makeOrder({
        id: "MS-3",
        productId: "p-016",
        product: "Jupe Cuir Noir × 1",
        status: "annulee",
        attribution: { channel: "tiktok" },
      }),
      makeOrder({
        id: "MS-4",
        productId: "p-015",
        product: "Lentilles Dahab Original × 1",
        status: "confirmee",
        attribution: { channel: "facebook" },
      }),
      makeOrder({
        id: "MS-TT-9988776655",
        productId: "p-005",
        product: "EXTENTION × 1",
        status: "transferee",
        isDelivered: true,
        total: 4500,
        note: "Lead TikTok Ads #9988776655",
      }),
      makeOrder({
        id: "MS-ARCHIVED",
        archived: true,
        status: "nouvelle",
      }),
    ];

    const result = computeOrderMetrics(orders, {}, products);

    expect(result.summary.total).toBe(5);
    expect(result.summary.confirmed).toBe(4);
    expect(result.summary.shipped).toBe(3);
    expect(result.summary.delivered).toBe(2);
    expect(result.summary.returned).toBe(1);
    expect(result.summary.confirmationRate).toBeCloseTo(80, 1);
    expect(result.summary.deliveryRate).toBeCloseTo(66.666, 1);
    expect(result.summary.deliveredRevenue).toBe(7900);

    const tiktok = result.byPlatform.find(p => p.key === "tiktok");
    expect(tiktok?.total).toBe(3);
    expect(tiktok?.confirmed).toBe(2);
    expect(tiktok?.delivered).toBe(1);
    expect(tiktok?.confirmationRate).toBeCloseTo(66.666, 1);
    expect(tiktok?.deliveryRate).toBeCloseTo(50, 1);

    const sheet = result.byPlatform.find(p => p.key === "sheet");
    expect(sheet?.total).toBe(1);
    expect(sheet?.deliveryRate).toBe(100);

    const jupe = result.byProduct.find(p => p.key === "p-016");
    expect(jupe?.total).toBe(3);
    expect(jupe?.label).toBe("Jupe Cuir Noir");

    const jupeTiktok = result.matrix.find(m => m.platformKey === "tiktok" && m.productKey === "p-016");
    expect(jupeTiktok?.total).toBe(3);
    expect(jupeTiktok?.delivered).toBe(1);
  });
});
