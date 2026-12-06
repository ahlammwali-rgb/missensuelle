import { isFreeShippingProduct, shippingFeeFor, type ShippingRate, type ShippingRates } from "../shared/shipping";
import type { CheckoutPayload } from "../shared/checkout";
import type { ShippingRateSource } from "../shared/stores";
import { getShippingRates as getEcomShippingRates } from "./ecomDelivery";
import { getEcoTrackFees } from "./ecotrackDelivery";
import { getZrFees } from "./zrExpressDelivery";
import { getShippingRateSource, getStoreBySlugOrId } from "./persistentStore";

export type ResolvedShippingCarrier = "ecom" | "ecotrack" | "zrexpress";

export type ConfiguredShippingRatesResult = ShippingRates & {
  source: ShippingRateSource;
  resolvedCarrier: ResolvedShippingCarrier | null;
  count: number;
};

export type ShippingRateDiagnostics = {
  source: ShippingRateSource;
  resolvedCarrier: ResolvedShippingCarrier | null;
  activeCount: number;
  available: {
    ecom: { configured: boolean; count: number };
    ecotrack: { configured: boolean; count: number };
    zrexpress: { configured: boolean; count: number };
  };
};

type CarrierRatesMap = Record<ResolvedShippingCarrier, ShippingRates>;

async function fetchAllCarrierRates(carriers: ResolvedShippingCarrier[]): Promise<CarrierRatesMap> {
  const result: CarrierRatesMap = {
    ecom: { configured: false, rates: {} },
    ecotrack: { configured: false, rates: {} },
    zrexpress: { configured: false, rates: {} },
  };
  await Promise.all(
    carriers.map(async carrier => {
      try {
        if (carrier === "ecom") result.ecom = await getEcomShippingRates();
        else if (carrier === "ecotrack") result.ecotrack = await getEcoTrackFees();
        else result.zrexpress = await getZrFees();
      } catch {
        // Ignore carrier fetch error so configured fallback can still serve tariffs
      }
    }),
  );
  return result;
}

function hasRates(entry?: ShippingRates): boolean {
  return Boolean(entry && Object.keys(entry.rates ?? {}).length > 0);
}

export function resolveEffectiveShippingSource(options?: {
  carrierOverride?: ShippingRateSource;
  storeSlugOrId?: string | null;
}): ShippingRateSource {
  if (options?.carrierOverride) return options.carrierOverride;
  if (options?.storeSlugOrId) {
    const store = getStoreBySlugOrId(options.storeSlugOrId);
    if (store?.shippingSource) return store.shippingSource;
  }
  return getShippingRateSource();
}

export async function getConfiguredShippingRates(options?: {
  carrierOverride?: ShippingRateSource;
  storeSlugOrId?: string | null;
}): Promise<ConfiguredShippingRatesResult> {
  const source = resolveEffectiveShippingSource(options);

  if (source !== "auto") {
    const map = await fetchAllCarrierRates([source]);
    const preferred = map[source];
    if (hasRates(preferred)) {
      return {
        configured: true,
        rates: preferred.rates,
        source,
        resolvedCarrier: source,
        count: Object.keys(preferred.rates).length,
      };
    }
    // Requested carrier has no rates or is disconnected: gracefully fall back to any active carrier
    const others = (["ecom", "ecotrack", "zrexpress"] as ResolvedShippingCarrier[]).filter(c => c !== source);
    const fallbackMap = await fetchAllCarrierRates(others);
    for (const candidate of others) {
      if (hasRates(fallbackMap[candidate])) {
        return {
          configured: true,
          rates: fallbackMap[candidate].rates,
          source,
          resolvedCarrier: candidate,
          count: Object.keys(fallbackMap[candidate].rates).length,
        };
      }
    }
    return {
      configured: preferred.configured,
      rates: preferred.rates ?? {},
      source,
      resolvedCarrier: preferred.configured ? source : null,
      count: Object.keys(preferred.rates ?? {}).length,
    };
  }

  const all = await fetchAllCarrierRates(["ecom", "ecotrack", "zrexpress"]);
  for (const candidate of ["ecom", "ecotrack", "zrexpress"] as ResolvedShippingCarrier[]) {
    if (hasRates(all[candidate])) {
      return {
        configured: true,
        rates: all[candidate].rates,
        source: "auto",
        resolvedCarrier: candidate,
        count: Object.keys(all[candidate].rates).length,
      };
    }
  }
  return {
    configured: all.ecom.configured || all.ecotrack.configured || all.zrexpress.configured,
    rates: {},
    source: "auto",
    resolvedCarrier: null,
    count: 0,
  };
}

export async function getShippingRateDiagnostics(): Promise<ShippingRateDiagnostics> {
  const source = getShippingRateSource();
  const all = await fetchAllCarrierRates(["ecom", "ecotrack", "zrexpress"]);
  const available = {
    ecom: { configured: all.ecom.configured, count: Object.keys(all.ecom.rates ?? {}).length },
    ecotrack: { configured: all.ecotrack.configured, count: Object.keys(all.ecotrack.rates ?? {}).length },
    zrexpress: { configured: all.zrexpress.configured, count: Object.keys(all.zrexpress.rates ?? {}).length },
  };
  let resolvedCarrier: ResolvedShippingCarrier | null = null;
  let activeCount = 0;
  if (source !== "auto" && available[source].count > 0) {
    resolvedCarrier = source;
    activeCount = available[source].count;
  } else {
    for (const candidate of ["ecom", "ecotrack", "zrexpress"] as ResolvedShippingCarrier[]) {
      if (available[candidate].count > 0) {
        resolvedCarrier = candidate;
        activeCount = available[candidate].count;
        break;
      }
    }
  }
  return { source, resolvedCarrier, activeCount, available };
}

export async function computeConfiguredShippingFee(
  payload: Pick<CheckoutPayload, "wilaya" | "delivery" | "items" | "storeId" | "storeSlug">,
): Promise<number> {
  const productIds = payload.items.map(item => item.productId);
  if (productIds.length === 0 || productIds.every(isFreeShippingProduct)) {
    return 0;
  }
  const { rates } = await getConfiguredShippingRates({
    storeSlugOrId: payload.storeId || payload.storeSlug,
  });
  return shippingFeeFor(
    rates as Record<string, ShippingRate>,
    payload.wilaya,
    payload.delivery,
    productIds,
  );
}
