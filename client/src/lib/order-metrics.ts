import type { CheckoutOrder as Order } from "@shared/checkout";
import type { Product } from "@/lib/store-data";

export type PlatformKey = "facebook" | "tiktok" | "sheet" | "google" | "direct";
export type OrderOriginVariant = "all" | "direct_real" | "abandoned_transferred";

export function isAbandonedTransferredOrder(order: Pick<Order, "note">): boolean {
  const note = (order.note || "").toLowerCase();
  return note.includes("transférée depuis commande abandonnée") || note.includes("commande abandonnée");
}

export type MetricBucket = {
  key: string;
  label: string;
  total: number;
  confirmed: number;
  shipped: number;
  delivered: number;
  returned: number;
  cancelled: number;
  confirmationRate: number | null;
  deliveryRate: number | null;
  deliveredOfTotalRate: number | null;
  returnRate: number | null;
  deliveredRevenue: number;
};

export type PlatformProductMetric = MetricBucket & {
  platformKey: PlatformKey;
  platformLabel: string;
  productKey: string;
  productLabel: string;
};

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  facebook: "Meta Ads",
  tiktok: "TikTok Ads",
  sheet: "Google Sheet",
  google: "Google",
  direct: "Direct / Autre",
};

export function resolveOrderPlatform(order: Pick<Order, "id" | "note" | "attribution">): PlatformKey {
  if (
    order.id.startsWith("MS-GS-") ||
    order.id.startsWith("MS-TT-") ||
    (order.note || "").includes("Google Sheet") ||
    (order.note || "").includes("Lead TikTok Ads")
  ) {
    return "sheet";
  }
  return order.attribution?.channel || "direct";
}

export function resolveProductGroup(
  order: Pick<Order, "productId" | "product">,
  catalogById: Map<string, Product>,
): { key: string; label: string } {
  const pid = (order.productId || "").trim();
  const catProd = pid ? catalogById.get(pid) : undefined;
  const cleanedRaw = (order.product || "")
    .replace(/\s*[×x]\s*\d+\s*$/i, "")
    .trim();
  const label = catProd?.name || cleanedRaw || pid || "Produit inconnu";
  const key = pid || label.toLowerCase();
  return { key, label };
}

type MutableAcc = {
  key: string;
  label: string;
  total: number;
  confirmed: number;
  shipped: number;
  delivered: number;
  returned: number;
  cancelled: number;
  deliveredRevenue: number;
};

function createAcc(key: string, label: string): MutableAcc {
  return {
    key,
    label,
    total: 0,
    confirmed: 0,
    shipped: 0,
    delivered: 0,
    returned: 0,
    cancelled: 0,
    deliveredRevenue: 0,
  };
}

function finalizeBucket(acc: MutableAcc): MetricBucket {
  return {
    ...acc,
    confirmationRate: acc.total > 0 ? (acc.confirmed * 100) / acc.total : null,
    deliveryRate: acc.shipped > 0 ? (acc.delivered * 100) / acc.shipped : null,
    deliveredOfTotalRate: acc.total > 0 ? (acc.delivered * 100) / acc.total : null,
    returnRate: acc.shipped > 0 ? (acc.returned * 100) / acc.shipped : null,
  };
}

export function computeOrderMetrics(
  orders: Order[],
  shipments: Record<string, { tracking?: string; carrierStatus?: string } | undefined>,
  catalog: Product[],
) {
  const catalogById = new Map(catalog.map(p => [p.id, p]));
  const summaryAcc = createAcc("all", "Global");
  const realAcc = createAcc("direct_real", "Vraies commandes");
  const abandonedAcc = createAcc("abandoned_transferred", "Abandonnées transférées");
  const platformMap = new Map<PlatformKey, MutableAcc>();
  const productMap = new Map<string, MutableAcc>();
  const matrixMap = new Map<
    string,
    MutableAcc & {
      platformKey: PlatformKey;
      platformLabel: string;
      productKey: string;
      productLabel: string;
    }
  >();

  for (const order of orders) {
    if (order.archived) continue;

    const platformKey = resolveOrderPlatform(order);
    const platformLabel = PLATFORM_LABELS[platformKey];
    const prod = resolveProductGroup(order, catalogById);

    const hasShipment = Boolean(shipments[order.id]);
    const isDelivered = Boolean(order.isDelivered);
    const isReturned = Boolean(order.returnReceived);
    const isCancelled = order.status === "annulee";
    const isShipped = order.status === "transferee" || hasShipment || isDelivered || isReturned;
    const isConfirmed = order.status === "confirmee" || isShipped;

    const applyTo = (acc: MutableAcc) => {
      acc.total += 1;
      if (isConfirmed) acc.confirmed += 1;
      if (isShipped) acc.shipped += 1;
      if (isDelivered) {
        acc.delivered += 1;
        acc.deliveredRevenue += Number(order.total) || 0;
      }
      if (isReturned) acc.returned += 1;
      if (isCancelled) acc.cancelled += 1;
    };

    applyTo(summaryAcc);
    applyTo(isAbandonedTransferredOrder(order) ? abandonedAcc : realAcc);

    let platAcc = platformMap.get(platformKey);
    if (!platAcc) {
      platAcc = createAcc(platformKey, platformLabel);
      platformMap.set(platformKey, platAcc);
    }
    applyTo(platAcc);

    let prodAcc = productMap.get(prod.key);
    if (!prodAcc) {
      prodAcc = createAcc(prod.key, prod.label);
      productMap.set(prod.key, prodAcc);
    }
    applyTo(prodAcc);

    const mxKey = `${platformKey}::${prod.key}`;
    let mxAcc = matrixMap.get(mxKey);
    if (!mxAcc) {
      mxAcc = {
        ...createAcc(mxKey, `${prod.label} · ${platformLabel}`),
        platformKey,
        platformLabel,
        productKey: prod.key,
        productLabel: prod.label,
      };
      matrixMap.set(mxKey, mxAcc);
    }
    applyTo(mxAcc);
  }

  const byPlatform = Array.from(platformMap.values())
    .map(finalizeBucket)
    .sort((a, b) => b.total - a.total);

  const byProduct = Array.from(productMap.values())
    .map(finalizeBucket)
    .sort((a, b) => b.total - a.total);

  const matrix: PlatformProductMetric[] = Array.from(matrixMap.values())
    .map(m => ({
      ...finalizeBucket(m),
      platformKey: m.platformKey,
      platformLabel: m.platformLabel,
      productKey: m.productKey,
      productLabel: m.productLabel,
    }))
    .sort((a, b) => b.total - a.total);

  return {
    summary: finalizeBucket(summaryAcc),
    byOrigin: [finalizeBucket(realAcc), finalizeBucket(abandonedAcc)],
    byPlatform,
    byProduct,
    matrix,
  };
}
