import { z } from "zod";

export const shippingRateSourceSchema = z.enum(["auto", "ecom", "ecotrack", "zrexpress"]);
export type ShippingRateSource = z.infer<typeof shippingRateSourceSchema>;

export const DEFAULT_STORE_ID = "miss-sensuelle";

export const storeBrandSchema = z.object({
  id: z.string().trim().min(1).max(64),
  slug: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  tagline: z.string().trim().max(180).default(""),
  taglineAr: z.string().trim().max(180).default(""),
  announcement: z.string().trim().max(220).default(""),
  accentColor: z.string().trim().max(24).default("#ec4899"),
  shippingSource: shippingRateSourceSchema.optional(),
  isDefault: z.boolean().optional(),
  active: z.boolean().default(true),
  createdAt: z.string().optional(),
});

export type StoreBrandConfig = z.infer<typeof storeBrandSchema>;

export const upsertStoreInputSchema = z.object({
  id: z.string().trim().max(64).optional(),
  slug: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1, "Nom de boutique requis").max(80),
  tagline: z.string().trim().max(180).optional().default(""),
  taglineAr: z.string().trim().max(180).optional().default(""),
  announcement: z.string().trim().max(220).optional().default(""),
  accentColor: z.string().trim().max(24).optional().default("#6366f1"),
  shippingSource: shippingRateSourceSchema.nullable().optional(),
  active: z.boolean().optional().default(true),
});
export type UpsertStoreInput = z.infer<typeof upsertStoreInputSchema>;

export const DEFAULT_STORES: StoreBrandConfig[] = [
  {
    id: DEFAULT_STORE_ID,
    slug: DEFAULT_STORE_ID,
    name: "Miss Sensuelle",
    tagline: "Mode féminine, robes, pyjamas & beauté en Algérie",
    taglineAr: "أزياء نسائية أنيقة وجودة عالية في كل الجزائر",
    announcement: "✨ Livraison rapide 58 wilayas · Paiement à la livraison",
    accentColor: "#ec4899",
    isDefault: true,
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "friendz",
    slug: "friendz",
    name: "FRiendz",
    tagline: "FRiendz — Collections lifestyle, ensembles & tendances en Algérie",
    taglineAr: "فريندز — تشكيلة عصرية مميزة والتوصيل لجميع الولايات",
    announcement: "🔥 Boutique FRiendz · Livraison 58 wilayas & Paiement à la réception",
    accentColor: "#6366f1",
    isDefault: false,
    active: true,
    createdAt: "2026-12-06T00:00:00.000Z",
  },
];

export function normalizeStoreSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || `boutique-${Date.now().toString().slice(-6)}`;
}

export function getProductStoreIds(product: { storeId?: string; storeIds?: string[] }): string[] {
  if (Array.isArray(product.storeIds) && product.storeIds.length > 0) {
    const clean = Array.from(new Set(product.storeIds.map(s => String(s || "").trim()).filter(Boolean)));
    if (clean.length > 0) return clean;
  }
  const single = typeof product.storeId === "string" ? product.storeId.trim() : "";
  if (single) return [single];
  return [DEFAULT_STORE_ID];
}

export function doesProductBelongToStore(
  product: { storeId?: string; storeIds?: string[] },
  storeId?: string | null,
): boolean {
  const target = (storeId || DEFAULT_STORE_ID).trim() || DEFAULT_STORE_ID;
  return getProductStoreIds(product).includes(target);
}

export function normalizeStoresList(rawStores?: StoreBrandConfig[] | null): StoreBrandConfig[] {
  const baseDefault = DEFAULT_STORES[0];
  if (!Array.isArray(rawStores) || rawStores.length === 0) {
    return DEFAULT_STORES.map(store => ({ ...store }));
  }
  const byId = new Map<string, StoreBrandConfig>();
  for (const item of rawStores) {
    const parsed = storeBrandSchema.safeParse(item);
    if (!parsed.success) continue;
    const id = normalizeStoreSlug(parsed.data.id || parsed.data.slug || parsed.data.name);
    const slug = id === DEFAULT_STORE_ID ? DEFAULT_STORE_ID : normalizeStoreSlug(parsed.data.slug || id);
    byId.set(id, {
      ...parsed.data,
      id,
      slug,
      isDefault: id === DEFAULT_STORE_ID,
      active: id === DEFAULT_STORE_ID ? true : parsed.data.active !== false,
    });
  }
  if (!byId.has(DEFAULT_STORE_ID)) {
    byId.set(DEFAULT_STORE_ID, { ...baseDefault });
  }
  const result = Array.from(byId.values());
  result.sort((a, b) => (a.isDefault ? -1 : b.isDefault ? 1 : (a.createdAt || "").localeCompare(b.createdAt || "")));
  return result;
}

export type ResolvedStoreRoute = {
  store: StoreBrandConfig;
  basePath: string;
  subPath: string;
};

const RESERVED_TOP_SEGMENTS = new Set([
  "admin",
  "gcome",
  "catalogue",
  "produit",
  "commande",
  "abaya-emerald",
  "vest-collection",
  "doudoune-luxe",
  "extensions-cheveux",
  "perruque-naturelle",
  "badil-luxe",
  "pyjama-soie",
  "pyjama-hiver",
  "petit-meche",
  "sport",
  "dahab",
  "jupe",
  "jupe-cuir",
  "jupe-cuir-noir",
  "api",
]);

/**
 * Resolve boutique context from URL pathname:
 * - Supports `/boutique/:slug`, `/boutique/:slug/catalogue`, `/boutique/:slug/produit/:p`, `/boutique/:slug/commande`
 * - Also supports clean top-level `/:shopSlug` (e.g. `/friendz`, `/friendz/catalogue`, `/friendz/produit/:p`)
 *   when `shopSlug` matches an active non-default boutique in `stores`.
 */
export function resolveStoreRouteFromPathname(
  pathname: string,
  stores: StoreBrandConfig[],
): ResolvedStoreRoute {
  const list = stores.length > 0 ? stores : DEFAULT_STORES;
  const defaultStore = list.find(s => s.isDefault) ?? list[0] ?? DEFAULT_STORES[0];
  const cleanPath = (pathname || "/").replace(/\/+$/, "") || "/";
  const segments = cleanPath.split("/").filter(Boolean);

  if (segments[0] === "boutique" && segments[1]) {
    const slug = segments[1].toLowerCase();
    const matched = list.find(s => (s.slug.toLowerCase() === slug || s.id.toLowerCase() === slug) && s.active !== false);
    if (matched) {
      const rest = segments.slice(2).join("/");
      return {
        store: matched,
        basePath: `/boutique/${matched.slug}`,
        subPath: rest ? `/${rest}` : "/",
      };
    }
  }

  if (segments[0] && !RESERVED_TOP_SEGMENTS.has(segments[0].toLowerCase())) {
    const slug = segments[0].toLowerCase();
    const matched = list.find(
      s => !s.isDefault && s.active !== false && (s.slug.toLowerCase() === slug || s.id.toLowerCase() === slug),
    );
    if (matched) {
      const rest = segments.slice(1).join("/");
      return {
        store: matched,
        basePath: `/${matched.slug}`,
        subPath: rest ? `/${rest}` : "/",
      };
    }
  }

  return {
    store: defaultStore,
    basePath: "",
    subPath: cleanPath,
  };
}
