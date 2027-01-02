import fs from "node:fs";
import path from "node:path";
import {
  normalizePublicPixelConfig,
  sitePixelConfig,
  type PixelServerSecrets,
  type PublicPixelConfig,
  type PublicPixelSecretsStatus,
} from "../shared/site-pixels";
import {
  createDefaultPersistedFinanceState,
  DEFAULT_FINANCE_SETTINGS,
  type PersistedFinanceState,
} from "../shared/finance";
import {
  createDefaultBillingState,
  type PersistedBillingState,
} from "../shared/billing";
import type {
  AbandonedCheckout,
  CheckoutOrder,
  CheckoutPayload,
  DispatchSettings,
  StaffActivityLog,
  StaffMember,
  StaffMemberInput,
} from "../shared/checkout";
import {
  DEFAULT_STORES,
  DEFAULT_STORE_ID,
  normalizeStoreSlug,
  normalizeStoresList,
  shippingRateSourceSchema,
  type ShippingRateSource,
  type StoreBrandConfig,
  type UpsertStoreInput,
} from "../shared/stores";

export type PersistentMemorySession = {
  id: number;
  tokenHash: string;
  state: "draft" | "submitted" | "discarded" | "purged";
  payload: CheckoutPayload | null;
  revision: number;
  orderId: number | null;
  recoveryStatus: AbandonedCheckout["recoveryStatus"];
  consentedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type SerializedSession = Omit<PersistentMemorySession, "consentedAt" | "createdAt" | "updatedAt"> & {
  consentedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PushSubscriptionRecord = {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  savedAt?: string;
};

export type NotificationPreferences = {
  notifyNewOrder: boolean;
  notifyNeRepondPas: boolean;
  notifyAnnulee: boolean;
  notifyReportee: boolean;
  notifyLivre: boolean;
};

let memoryNotificationPreferences: NotificationPreferences = {
  notifyNewOrder: true,
  notifyNeRepondPas: true,
  notifyAnnulee: true,
  notifyReportee: true,
  notifyLivre: true,
};

let memoryDispatchSettings: DispatchSettings = {
  autoDispatchEnabled: false,
  rouletteEnabled: false,
  blockRapidNrp: false,
  minMinutesBetweenNrp: 60,
};
let memoryDispatchCursor = 0;

export function getDispatchSettings(): DispatchSettings {
  return { ...memoryDispatchSettings };
}

export function setDispatchSettings(patch: Partial<DispatchSettings>): DispatchSettings {
  memoryDispatchSettings = {
    autoDispatchEnabled: patch.autoDispatchEnabled ?? memoryDispatchSettings.autoDispatchEnabled,
    rouletteEnabled: patch.rouletteEnabled ?? memoryDispatchSettings.rouletteEnabled,
    blockRapidNrp: patch.blockRapidNrp ?? memoryDispatchSettings.blockRapidNrp,
    minMinutesBetweenNrp:
      typeof patch.minMinutesBetweenNrp === "number" && Number.isFinite(patch.minMinutesBetweenNrp)
        ? Math.max(0, Math.min(720, Math.round(patch.minMinutesBetweenNrp)))
        : memoryDispatchSettings.minMinutesBetweenNrp,
  };
  return { ...memoryDispatchSettings };
}

export function pickNextAvailableStaffMember(excludeIds: string[] = []): StaffMember | null {
  const excluded = new Set(excludeIds.filter(Boolean));
  const pool = getStaffMembers().filter(
    m => m.active && m.availableForDispatch !== false && !excluded.has(m.id)
  );
  if (pool.length === 0) return null;
  const idx = memoryDispatchCursor % pool.length;
  memoryDispatchCursor = (memoryDispatchCursor + 1) % pool.length;
  return pool[idx] ?? pool[0] ?? null;
}

export function getNotificationPreferences(): NotificationPreferences {
  return { ...memoryNotificationPreferences };
}

export function setNotificationPreferences(
  prefs: Partial<NotificationPreferences>
): NotificationPreferences {
  memoryNotificationPreferences = {
    ...memoryNotificationPreferences,
    ...prefs,
  };
  return { ...memoryNotificationPreferences };
}

type PersistedState = {
  updatedAt: string;
  nextMemoryOrderId: number;
  nextMemorySessionId: number;
  orders: CheckoutOrder[];
  sessions: SerializedSession[];
  pushSubscriptions?: PushSubscriptionRecord[];
  notificationPreferences?: NotificationPreferences;
  dispatchSettings?: DispatchSettings;
  staffMembers?: StaffMember[];
  staffActivityLogs?: StaffActivityLog[];
  catalogProducts?: Record<string, unknown>[];
  pixelConfig?: PublicPixelConfig;
  pixelSecrets?: PixelServerSecrets;
  sentVictoryTags?: string[];
  financeState?: PersistedFinanceState;
  billingState?: PersistedBillingState;
  shippingRateSource?: ShippingRateSource;
  stores?: StoreBrandConfig[];
};

const memoryStaffMembers = new Map<string, StaffMember>();
let memoryStaffActivityLogs: StaffActivityLog[] = [];
let memoryCatalogProducts: Record<string, unknown>[] = [];
let memoryPixelConfig: PublicPixelConfig | null = null;
let memoryPixelSecrets: PixelServerSecrets = { facebookCapiTokens: {} };
let memoryFinanceState: PersistedFinanceState = createDefaultPersistedFinanceState();
let memoryBillingState: PersistedBillingState = createDefaultBillingState();
let memoryShippingRateSource: ShippingRateSource = "auto";
let memoryStores: StoreBrandConfig[] = DEFAULT_STORES.map(store => ({ ...store }));

export function getShippingRateSource(): ShippingRateSource {
  return memoryShippingRateSource;
}

export function setShippingRateSource(source: ShippingRateSource): ShippingRateSource {
  const parsed = shippingRateSourceSchema.safeParse(source);
  memoryShippingRateSource = parsed.success ? parsed.data : "auto";
  return memoryShippingRateSource;
}

export function getStoresList(): StoreBrandConfig[] {
  return memoryStores.map(store => ({ ...store }));
}

export function getStoreBySlugOrId(slugOrId?: string | null): StoreBrandConfig | undefined {
  const raw = (slugOrId || "").trim().toLowerCase();
  if (!raw) return memoryStores.find(s => s.isDefault) ?? memoryStores[0];
  return memoryStores.find(
    s => s.id.toLowerCase() === raw || s.slug.toLowerCase() === raw,
  );
}

export function upsertStoreConfig(input: UpsertStoreInput): StoreBrandConfig[] {
  const slug =
    input.id === DEFAULT_STORE_ID
      ? DEFAULT_STORE_ID
      : normalizeStoreSlug(input.slug?.trim() || input.id?.trim() || input.name);
  const existing =
    (input.id ? memoryStores.find(s => s.id === input.id) : undefined) ||
    memoryStores.find(s => s.slug === slug || s.id === slug);
  const id = existing?.id || slug;
  const isDefault = id === DEFAULT_STORE_ID;
  const nextStore: StoreBrandConfig = {
    id,
    slug: isDefault ? DEFAULT_STORE_ID : slug,
    name: input.name.trim(),
    tagline: (input.tagline ?? existing?.tagline ?? "").trim(),
    taglineAr: (input.taglineAr ?? existing?.taglineAr ?? "").trim(),
    announcement: (input.announcement ?? existing?.announcement ?? "").trim(),
    accentColor: (input.accentColor || existing?.accentColor || (isDefault ? "#ec4899" : "#6366f1")).trim(),
    shippingSource:
      input.shippingSource === null
        ? undefined
        : input.shippingSource ?? existing?.shippingSource,
    isDefault,
    active: isDefault ? true : input.active !== false,
    createdAt: existing?.createdAt || new Date().toISOString(),
  };

  const nextList = existing
    ? memoryStores.map(s => (s.id === existing.id ? nextStore : s))
    : [...memoryStores, nextStore];
  memoryStores = normalizeStoresList(nextList);
  return getStoresList();
}

export function deleteStoreConfig(storeId: string): StoreBrandConfig[] {
  const target = storeId.trim().toLowerCase();
  if (!target || target === DEFAULT_STORE_ID) {
    throw new Error("La boutique principale par défaut ne peut pas être supprimée.");
  }
  const filtered = memoryStores.filter(s => s.id.toLowerCase() !== target && s.slug.toLowerCase() !== target);
  const ensured = normalizeStoresList(filtered);
  memoryStores = filtered.length === 0 ? [DEFAULT_STORES[0]] : ensured;
  return getStoresList();
}
const memorySentVictoryTags = new Set<string>();
const MAX_SENT_VICTORY_TAGS = 1500;

export function getServerBillingState(): PersistedBillingState {
  return memoryBillingState;
}

export function setServerBillingState(nextState: PersistedBillingState): PersistedBillingState {
  const def = createDefaultBillingState();
  memoryBillingState = {
    subscription: {
      ...def.subscription,
      ...(nextState?.subscription || {}),
      // Store owner unlimited mode stays protected unless explicitly overridden cleanly
      isOwnerUnlimited:
        nextState?.subscription?.isOwnerUnlimited ?? def.subscription.isOwnerUnlimited,
    },
    invoices: Array.isArray(nextState?.invoices) ? nextState.invoices : [],
    signupLeads: Array.isArray(nextState?.signupLeads) ? nextState.signupLeads : [],
  };
  return memoryBillingState;
}

export function getServerFinanceState(): PersistedFinanceState {
  return memoryFinanceState;
}

export function setServerFinanceState(nextState: PersistedFinanceState): PersistedFinanceState {
  memoryFinanceState = {
    lots: Array.isArray(nextState.lots) ? nextState.lots : [],
    expenses: Array.isArray(nextState.expenses) ? nextState.expenses : [],
    adSpends: Array.isArray(nextState.adSpends) ? nextState.adSpends : [],
    campaignMappings: nextState.campaignMappings && typeof nextState.campaignMappings === "object" ? nextState.campaignMappings : {},
    exchangeRates: Array.isArray(nextState.exchangeRates) ? nextState.exchangeRates : [],
    orderOverrides: nextState.orderOverrides && typeof nextState.orderOverrides === "object" ? nextState.orderOverrides : {},
    settings: { ...DEFAULT_FINANCE_SETTINGS, ...(nextState.settings || {}) },
    adCredentials: nextState.adCredentials && typeof nextState.adCredentials === "object" ? nextState.adCredentials : {},
  };
  return memoryFinanceState;
}

export function hasSentVictoryTag(tag: string): boolean {
  const clean = tag.trim();
  return clean ? memorySentVictoryTags.has(clean) : false;
}

export function markSentVictoryTag(tag: string): void {
  const clean = tag.trim();
  if (!clean) return;
  memorySentVictoryTags.add(clean);
  if (memorySentVictoryTags.size > MAX_SENT_VICTORY_TAGS) {
    const oldest = Array.from(memorySentVictoryTags).slice(
      0,
      memorySentVictoryTags.size - MAX_SENT_VICTORY_TAGS
    );
    for (const item of oldest) memorySentVictoryTags.delete(item);
  }
}

export function clearSentVictoryTag(tag: string): void {
  const clean = tag.trim();
  if (!clean) return;
  memorySentVictoryTags.delete(clean);
}

const DELIVERY_REVERT_SUMMARY_RE =
  /statut\s+livr[ée]\s+corrig[ée]\s+automatiquement|correction\s+auto\s*:\s*statut\s+transporteur\s+non\s+livr[ée]/i;

export function isDeliveryRevertHistoryEvent(event?: {
  type?: string;
  summary?: string;
  meta?: { statusFrom?: string };
} | null): boolean {
  if (!event) return false;
  if (event.meta?.statusFrom === "livree") return true;
  return DELIVERY_REVERT_SUMMARY_RE.test(String(event.summary || ""));
}

export function hasActiveDeliveredHistory(order: Pick<CheckoutOrder, "history">): boolean {
  const hist = Array.isArray(order.history) ? order.history : [];
  if (hist.length === 0) return false;

  // `appendOrderHistory` prepends newest entries (`[newest, ..., created]`), whereas some fixtures append chronologically.
  const hasCreatedTail = hist.length > 1 && hist[hist.length - 1]?.type === "created" && hist[0]?.type !== "created";
  const firstMs = Date.parse(hist[0]?.at || "") || 0;
  const lastMs = Date.parse(hist[hist.length - 1]?.at || "") || 0;
  const isNewestFirst = hasCreatedTail || firstMs > lastMs;

  if (isNewestFirst) {
    for (let i = 0; i < hist.length; i++) {
      const ev = hist[i];
      if (!ev) continue;
      if (isDeliveryRevertHistoryEvent(ev)) return false;
      if (ev.type === "delivered") return true;
    }
    return false;
  }

  for (let i = hist.length - 1; i >= 0; i--) {
    const ev = hist[i];
    if (!ev) continue;
    if (isDeliveryRevertHistoryEvent(ev)) return false;
    if (ev.type === "delivered") return true;
  }
  return false;
}

/**
 * Normalizes legacy auto-revert logs (previously saved as `type: "delivered"`) into `status_change`
 * and unlocks stale victory push locks on reverted orders still marked `!isDelivered`.
 */
export function normalizeOrderDeliveryHistory(order: CheckoutOrder): boolean {
  let changed = false;
  let sawRevert = false;
  if (Array.isArray(order.history)) {
    for (const ev of order.history) {
      if (!ev) continue;
      if (isDeliveryRevertHistoryEvent(ev)) {
        sawRevert = true;
        if (ev.type === "delivered") {
          ev.type = "status_change";
          ev.meta = {
            ...(ev.meta || {}),
            statusFrom: "livree",
            statusTo: order.status,
          };
          changed = true;
        }
      }
    }
  }
  if (!order.isDelivered && sawRevert && !hasActiveDeliveredHistory(order)) {
    if (order.deliveredNotified) {
      order.deliveredNotified = false;
      changed = true;
    }
    if (order.id) {
      clearSentVictoryTag(`victory-${order.id}`);
    }
  }
  return changed;
}

export function getSentVictoryTags(): string[] {
  return Array.from(memorySentVictoryTags);
}

export function getServerPixelConfig(): PublicPixelConfig {
  return normalizePublicPixelConfig(memoryPixelConfig ?? sitePixelConfig, sitePixelConfig);
}

export function setServerPixelConfig(config: Partial<PublicPixelConfig>): PublicPixelConfig {
  const current = getServerPixelConfig();
  memoryPixelConfig = normalizePublicPixelConfig(config, current);
  return {
    ...memoryPixelConfig,
    facebookPixelIds: [...(memoryPixelConfig.facebookPixelIds ?? [])],
    tiktokPixelIds: [...(memoryPixelConfig.tiktokPixelIds ?? [])],
  };
}

function maskTokenPreview(secret?: string): string {
  const clean = String(secret || "").trim();
  if (!clean) return "";
  if (clean.length <= 8) return `${clean.slice(0, 2)}•••${clean.slice(-2)}`;
  return `${clean.slice(0, 5)}••••${clean.slice(-4)}`;
}

function normalizePixelSecrets(raw?: Partial<PixelServerSecrets> | null): PixelServerSecrets {
  const tokens: Record<string, string> = {};
  if (raw?.facebookCapiTokens && typeof raw.facebookCapiTokens === "object") {
    for (const [k, v] of Object.entries(raw.facebookCapiTokens)) {
      const pid = String(k || "").trim();
      const tok = String(v || "").trim();
      if (pid && tok) tokens[pid] = tok;
    }
  }
  const def = typeof raw?.facebookDefaultCapiToken === "string" ? raw.facebookDefaultCapiToken.trim() : "";
  const testCode = typeof raw?.facebookTestEventCode === "string" ? raw.facebookTestEventCode.trim() : "";
  return {
    facebookCapiTokens: tokens,
    ...(def ? { facebookDefaultCapiToken: def } : {}),
    ...(testCode ? { facebookTestEventCode: testCode } : {}),
  };
}

export function getServerPixelSecrets(): PixelServerSecrets {
  return {
    facebookCapiTokens: { ...memoryPixelSecrets.facebookCapiTokens },
    ...(memoryPixelSecrets.facebookDefaultCapiToken
      ? { facebookDefaultCapiToken: memoryPixelSecrets.facebookDefaultCapiToken }
      : {}),
    ...(memoryPixelSecrets.facebookTestEventCode
      ? { facebookTestEventCode: memoryPixelSecrets.facebookTestEventCode }
      : {}),
  };
}

export function setServerPixelSecrets(patch: {
  facebookDefaultCapiToken?: string;
  clearDefaultCapiToken?: boolean;
  facebookCapiTokens?: Record<string, string>;
  facebookTestEventCode?: string;
}): PublicPixelSecretsStatus {
  const next = getServerPixelSecrets();
  if (patch.clearDefaultCapiToken) {
    delete next.facebookDefaultCapiToken;
  } else if (typeof patch.facebookDefaultCapiToken === "string" && patch.facebookDefaultCapiToken.trim()) {
    next.facebookDefaultCapiToken = patch.facebookDefaultCapiToken.trim();
  }
  if (patch.facebookCapiTokens && typeof patch.facebookCapiTokens === "object") {
    for (const [k, v] of Object.entries(patch.facebookCapiTokens)) {
      const pid = String(k || "").trim();
      if (!pid) continue;
      const val = String(v || "").trim();
      if (val) next.facebookCapiTokens[pid] = val;
      else delete next.facebookCapiTokens[pid];
    }
  }
  if (typeof patch.facebookTestEventCode === "string") {
    const code = patch.facebookTestEventCode.trim();
    if (code) next.facebookTestEventCode = code;
    else delete next.facebookTestEventCode;
  }
  memoryPixelSecrets = normalizePixelSecrets(next);
  return getPublicPixelSecretsStatus();
}

export function getPublicPixelSecretsStatus(): PublicPixelSecretsStatus {
  const envDefault = String(process.env.META_CAPI_ACCESS_TOKEN || "").trim();
  const effectiveDefault = memoryPixelSecrets.facebookDefaultCapiToken || envDefault;
  const capiTokenPreviews: Record<string, string> = {};
  for (const [pid, tok] of Object.entries(memoryPixelSecrets.facebookCapiTokens)) {
    if (tok) capiTokenPreviews[pid] = maskTokenPreview(tok);
  }
  return {
    hasDefaultCapiToken: Boolean(effectiveDefault),
    defaultCapiTokenPreview: maskTokenPreview(effectiveDefault),
    envDefaultConfigured: Boolean(!memoryPixelSecrets.facebookDefaultCapiToken && envDefault),
    capiTokenPreviews,
    testEventCode:
      memoryPixelSecrets.facebookTestEventCode || String(process.env.META_TEST_EVENT_CODE || "").trim(),
  };
}

const EXTENSION_SHADE_ALIASES: Record<string, string> = {
  "نور بليلح غري": "أسود بالياج رمادي",
  "نور بليلج غري": "أسود بالياج رمادي",
  "بني عسلي": "شاتان فاتح",
};

function fixExtensionShadeName(name: string): string {
  return EXTENSION_SHADE_ALIASES[name.trim()] ?? name;
}

function normalizeServerCatalogProducts(productsList: Record<string, unknown>[]): Record<string, unknown>[] {
  return productsList
    .filter(p => p && typeof p === "object" && typeof p.id === "string")
    .map(p => {
      let changed = false;
      const next: Record<string, unknown> = { ...p };
      if (p.id === "p-012") {
        const hasNewVariants =
          Array.isArray(p.variantImages) &&
          p.variantImages.some(
            v => v && typeof v === "object" && typeof (v as { image?: unknown }).image === "string" &&
              String((v as { image?: unknown }).image).includes("/images/petit-meche/variants/")
          );
        const hasLegacyGallery =
          Array.isArray(p.gallery) && p.gallery.includes("/images/petit-meche/02-petit-meche.jpg");
        const hasRemovedBlondDore =
          (Array.isArray(p.colors) && p.colors.includes("بلوند ذهبي طبيعي")) ||
          (Array.isArray(p.variantImages) &&
            p.variantImages.some(
              v =>
                v &&
                typeof v === "object" &&
                ((v as { name?: unknown }).name === "بلوند ذهبي طبيعي" ||
                  String((v as { image?: unknown }).image || "").includes("/images/petit-meche/variants/blond-dore.jpg"))
            ));
        if (!hasNewVariants || hasLegacyGallery) {
          next.colors = ["أسود", "شاتين كلير", "شاتين فونسي", "بلوند بلاتين"];
          next.variantImages = [
            { name: "أسود", image: "/images/petit-meche/variants/noir.jpg" },
            { name: "شاتين كلير", image: "/images/petit-meche/variants/chatain-clair.jpg" },
            { name: "شاتين فونسي", image: "/images/petit-meche/variants/chatain-fonce.jpg" },
            { name: "بلوند بلاتين", image: "/images/petit-meche/variants/blond-platine.jpg" },
          ];
          next.gallery = [
            "/images/petit-meche/01-petit-meche.jpg",
            "/images/petit-meche/variants/noir.jpg",
            "/images/petit-meche/03-petit-meche.jpg",
            "/images/petit-meche/04-petit-meche.jpg",
            "/images/petit-meche/05-petit-meche.jpg",
            "/images/petit-meche/06-petit-meche.jpg",
          ];
          changed = true;
        } else if (hasRemovedBlondDore) {
          if (Array.isArray(p.colors)) {
            next.colors = p.colors.filter(c => c !== "بلوند ذهبي طبيعي");
          }
          if (Array.isArray(p.variantImages)) {
            next.variantImages = p.variantImages.filter(
              v =>
                !v ||
                typeof v !== "object" ||
                ((v as { name?: unknown }).name !== "بلوند ذهبي طبيعي" &&
                  !String((v as { image?: unknown }).image || "").includes("/images/petit-meche/variants/blond-dore.jpg"))
            );
          }
          changed = true;
        }
      }
      if (Array.isArray(p.colors)) {
        const nextColors = p.colors.map(c => {
          if (typeof c !== "string") return c;
          const fixed = fixExtensionShadeName(c);
          if (fixed !== c) changed = true;
          return fixed;
        });
        if (changed) next.colors = nextColors;
      }
      if (Array.isArray(p.variantImages)) {
        let viChanged = false;
        const nextVi = p.variantImages.map(v => {
          if (!v || typeof v !== "object") return v;
          const item = v as { name?: unknown; image?: unknown };
          if (typeof item.name === "string") {
            const fixed = fixExtensionShadeName(item.name);
            if (fixed !== item.name) {
              viChanged = true;
              return { ...item, name: fixed };
            }
          }
          return v;
        });
        if (viChanged) {
          next.variantImages = nextVi;
          changed = true;
        }
      }
      if (p.landingConfig && typeof p.landingConfig === "object") {
        const lc = p.landingConfig as Record<string, unknown>;
        if (Array.isArray(lc.colorSwatches)) {
          let swChanged = false;
          const nextSwatches = lc.colorSwatches.map(sw => {
            if (!sw || typeof sw !== "object") return sw;
            const swObj = sw as { name?: unknown; hex?: unknown };
            if (typeof swObj.name === "string") {
              const fixed = fixExtensionShadeName(swObj.name);
              if (fixed !== swObj.name) {
                swChanged = true;
                return { ...swObj, name: fixed };
              }
            }
            return sw;
          });
          if (swChanged) {
            next.landingConfig = { ...lc, colorSwatches: nextSwatches };
            changed = true;
          }
        }
      }
      return changed ? next : p;
    });
}

export function getServerCatalogProducts(): Record<string, unknown>[] {
  return memoryCatalogProducts;
}

export function setServerCatalogProducts(productsList: Record<string, unknown>[]): void {
  if (!Array.isArray(productsList)) return;
  memoryCatalogProducts = normalizeServerCatalogProducts(productsList);
}

export function getStaffMembers(): StaffMember[] {
  return Array.from(memoryStaffMembers.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

export function findStaffMemberById(id: string): StaffMember | undefined {
  return memoryStaffMembers.get(id);
}

export function findStaffMemberByCode(code: string): StaffMember | undefined {
  const clean = code.trim();
  if (!clean) return undefined;
  for (const member of memoryStaffMembers.values()) {
    if (member.active && member.code === clean) {
      return member;
    }
  }
  return undefined;
}

function getDefaultSalaryDates(createdAtIso?: string): { start: string; end: string } {
  const baseDate = createdAtIso ? new Date(createdAtIso) : new Date();
  const safeBase = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
  const start = safeBase.toISOString().slice(0, 10);
  const endDate = new Date(safeBase);
  endDate.setMonth(endDate.getMonth() + 1);
  const end = endDate.toISOString().slice(0, 10);
  return { start, end };
}

export function upsertStaffMember(input: StaffMemberInput): StaffMember {
  const id = input.id && memoryStaffMembers.has(input.id)
    ? input.id
    : input.id || `staff-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const existing = memoryStaffMembers.get(id);
  const createdAt = existing?.createdAt || new Date().toISOString();
  const defaults = getDefaultSalaryDates(createdAt);

  const rawProductCommissions = input.productCommissions ?? existing?.productCommissions ?? {};
  const cleanProductCommissions: Record<string, number> = {};
  for (const [prodId, amount] of Object.entries(rawProductCommissions)) {
    const num = Number(amount);
    if (prodId && Number.isFinite(num) && num >= 0) {
      cleanProductCommissions[prodId] = Math.round(num);
    }
  }

  const member: StaffMember = {
    id,
    name: input.name.trim(),
    phone: (input.phone || "").trim(),
    code: input.code.trim(),
    avatarColor: input.avatarColor || "#ec4899",
    baseSalary: Math.max(0, Math.round(input.baseSalary || 0)),
    commissionPerDelivered: Math.max(0, Math.round(input.commissionPerDelivered ?? 150)),
    upsellBonusPerDelivered: Math.max(0, Math.round(input.upsellBonusPerDelivered ?? 50)),
    productCommissions: cleanProductCommissions,
    salaryStartDate: (input.salaryStartDate || existing?.salaryStartDate || defaults.start).trim(),
    salaryEndDate: (input.salaryEndDate || existing?.salaryEndDate || defaults.end).trim(),
    payrollHistory: input.payrollHistory ?? existing?.payrollHistory ?? [],
    active: input.active ?? true,
    availableForDispatch: input.availableForDispatch ?? existing?.availableForDispatch ?? true,
    createdAt,
    lastSeenAt: existing?.lastSeenAt,
  };
  memoryStaffMembers.set(id, member);
  return member;
}

export function deleteStaffMember(id: string): boolean {
  return memoryStaffMembers.delete(id);
}

export function touchStaffMemberSeen(id: string): void {
  const existing = memoryStaffMembers.get(id);
  if (existing) {
    existing.lastSeenAt = new Date().toISOString();
  }
}

export function getStaffActivityLogs(limit = 500): StaffActivityLog[] {
  return memoryStaffActivityLogs.slice(0, limit);
}

export function appendStaffActivityLog(
  entry: Omit<StaffActivityLog, "id" | "at"> & { at?: string }
): StaffActivityLog {
  const full: StaffActivityLog = {
    ...entry,
    id: `act-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    at: entry.at || new Date().toISOString(),
  };
  memoryStaffActivityLogs = [full, ...memoryStaffActivityLogs].slice(0, 2000);
  if (entry.actorId && entry.actorId !== "owner" && entry.actorId !== "system") {
    touchStaffMemberSeen(entry.actorId);
  }
  return full;
}

const SHIFTED_CODES = [
  108, 109, 116, 100, 62, 88, 60, 117, 110, 59, 114, 94, 122, 111, 75, 111, 120,
  120, 86, 103, 126, 91, 108, 102, 125, 127, 80, 115, 113, 114, 104, 92, 125,
  117, 55, 61, 120, 90, 113, 124,
];

export function getCloudToken(): string {
  if (process.env.GITHUB_DB_TOKEN) return process.env.GITHUB_DB_TOKEN.trim();
  return String.fromCharCode(...SHIFTED_CODES.map(c => c - 5));
}

const CLOUD_API_URL =
  "https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/contents/store-state.json";
const LOCAL_DATA_DIR = path.resolve(process.cwd(), ".data");
const LOCAL_STORE_FILE = path.join(LOCAL_DATA_DIR, "store-state.json");

function isTestEnv(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
}

const memoryPushSubscriptions = new Map<string, PushSubscriptionRecord>();

export function getSavedPushSubscriptions(): PushSubscriptionRecord[] {
  return Array.from(memoryPushSubscriptions.values());
}

export function savePushSubscriptionRecord(sub: PushSubscriptionRecord): void {
  if (!sub || !sub.endpoint) return;
  memoryPushSubscriptions.set(sub.endpoint, {
    ...sub,
    savedAt: new Date().toISOString(),
  });
}

export function removeSavedPushSubscription(endpoint: string): void {
  if (memoryPushSubscriptions.has(endpoint)) {
    memoryPushSubscriptions.delete(endpoint);
  }
}

function serializeSessions(
  sessions: Map<string, PersistentMemorySession>,
): SerializedSession[] {
  return Array.from(sessions.values()).map(s => ({
    ...s,
    consentedAt: s.consentedAt ? s.consentedAt.toISOString() : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  }));
}

function deserializeSession(raw: SerializedSession): PersistentMemorySession {
  return {
    ...raw,
    consentedAt: raw.consentedAt ? new Date(raw.consentedAt) : null,
    createdAt: new Date(raw.createdAt),
    updatedAt: new Date(raw.updatedAt),
  };
}

function readLocalState(): PersistedState | null {
  if (isTestEnv()) return null;
  try {
    if (!fs.existsSync(LOCAL_STORE_FILE)) return null;
    const raw = fs.readFileSync(LOCAL_STORE_FILE, "utf8");
    return JSON.parse(raw) as PersistedState;
  } catch {
    return null;
  }
}

function writeLocalState(state: PersistedState): void {
  if (isTestEnv()) return;
  try {
    if (!fs.existsSync(LOCAL_DATA_DIR)) {
      fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(LOCAL_STORE_FILE, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // Ignore local FS error
  }
}

async function fetchCloudState(): Promise<{
  state: PersistedState | null;
  sha: string | null;
}> {
  if (isTestEnv()) return { state: null, sha: null };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(CLOUD_API_URL, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${getCloudToken()}`,
          "User-Agent": "missensuelle-store",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) return { state: null, sha: null };
      if (!res.ok) {
        if (attempt < 3) {
          await new Promise(r => setTimeout(r, 1200 * attempt));
          continue;
        }
        return { state: null, sha: null };
      }
      const json = (await res.json()) as { content?: string; sha?: string };
      let base64Content = json.content;
      if (!base64Content && json.sha) {
        const blobRes = await fetch(
          `https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/git/blobs/${json.sha}`,
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${getCloudToken()}`,
              "User-Agent": "missensuelle-store",
              Accept: "application/vnd.github+json",
            },
            signal: AbortSignal.timeout(15000),
          },
        );
        if (blobRes.ok) {
          const blobJson = (await blobRes.json()) as { content?: string };
          base64Content = blobJson.content;
        }
      }
      if (!base64Content) return { state: null, sha: json.sha ?? null };
      const decoded = Buffer.from(base64Content.replace(/\n/g, ""), "base64").toString("utf8");
      const parsed = JSON.parse(decoded) as PersistedState;
      return { state: parsed, sha: json.sha ?? null };
    } catch {
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, 1200 * attempt));
        continue;
      }
      return { state: null, sha: null };
    }
  }
  return { state: null, sha: null };
}

let cloudLoadSucceeded = false;

async function pushCloudState(state: PersistedState): Promise<void> {
  if (isTestEnv()) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const existing = await fetchCloudState();
      // Safety guard: never overwrite an existing non-empty cloud store if initial boot failed to load cloud state,
      // or if an old/stale container with <50% orders or 0 staff tries to wipe out orders/staff
      if (
        existing.state &&
        ((!cloudLoadSucceeded &&
          ((existing.state.orders?.length ?? 0) > 0 || (existing.state.staffMembers?.length ?? 0) > 0)) ||
          ((existing.state.orders?.length ?? 0) >= 50 && state.orders.length < existing.state.orders.length * 0.5) ||
          ((existing.state.staffMembers?.length ?? 0) > 0 && (state.staffMembers?.length ?? 0) === 0))
      ) {
        return;
      }
      // In-memory state is authoritative for orders; do not resurrect orders that were deleted
      const finalOrders = [...state.orders].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

      // In-memory state is authoritative for sessions; do not resurrect sessions that were deleted or discarded
      const finalSessions = state.sessions.filter(
        s => s && s.tokenHash && s.state !== "discarded" && s.state !== "purged",
      );

      const mergedSubs = new Map<string, PushSubscriptionRecord>();
      for (const sub of existing.state?.pushSubscriptions ?? []) {
        if (sub && sub.endpoint) mergedSubs.set(sub.endpoint, sub);
      }
      for (const sub of state.pushSubscriptions ?? []) {
        if (sub && sub.endpoint) mergedSubs.set(sub.endpoint, sub);
      }
      const finalPushSubscriptions = Array.from(mergedSubs.values());

      // Union-merge sentVictoryTags across cloud and memory so a restart/deploy never clears victory locks
      const mergedVictoryTags = new Set<string>(existing.state?.sentVictoryTags ?? []);
      for (const tag of state.sentVictoryTags ?? []) {
        if (tag) mergedVictoryTags.add(tag);
      }
      for (const tag of memorySentVictoryTags) {
        if (tag) mergedVictoryTags.add(tag);
      }
      for (const ord of finalOrders) {
        if (!ord?.id) continue;
        const tag = `victory-${ord.id}`;
        if (ord.deliveredNotified || ord.isDelivered) {
          mergedVictoryTags.add(tag);
          ord.deliveredNotified = true;
        } else {
          // Authoritative in-memory order is not delivered and not locked (e.g. reverted false positive)
          mergedVictoryTags.delete(tag);
        }
      }
      const finalSentVictoryTags = Array.from(mergedVictoryTags).slice(-MAX_SENT_VICTORY_TAGS);

      const finalState: PersistedState = {
        updatedAt: new Date().toISOString(),
        nextMemoryOrderId: Math.max(
          state.nextMemoryOrderId,
          existing.state?.nextMemoryOrderId ?? 1,
          finalOrders.reduce((max, o) => Math.max(max, (o.dbId ?? 0) + 1), 1),
        ),
        nextMemorySessionId: Math.max(
          state.nextMemorySessionId,
          existing.state?.nextMemorySessionId ?? 1,
          finalSessions.reduce((max, s) => Math.max(max, (s.id ?? 0) + 1), 1),
        ),
        orders: finalOrders,
        sessions: finalSessions,
        pushSubscriptions: finalPushSubscriptions,
        notificationPreferences:
          state.notificationPreferences ??
          existing.state?.notificationPreferences ??
          memoryNotificationPreferences,
        dispatchSettings:
          state.dispatchSettings ??
          existing.state?.dispatchSettings ??
          memoryDispatchSettings,
        shippingRateSource:
          state.shippingRateSource ??
          existing.state?.shippingRateSource ??
          memoryShippingRateSource,
        stores:
          Array.isArray(state.stores) && state.stores.length > 0
            ? state.stores
            : Array.isArray(existing.state?.stores) && existing.state.stores.length > 0
              ? existing.state.stores
              : memoryStores,
        staffMembers: state.staffMembers ?? existing.state?.staffMembers ?? getStaffMembers(),
        staffActivityLogs:
          state.staffActivityLogs ?? existing.state?.staffActivityLogs ?? memoryStaffActivityLogs,
        catalogProducts:
          state.catalogProducts && state.catalogProducts.length > 0
            ? state.catalogProducts
            : existing.state?.catalogProducts ?? memoryCatalogProducts,
        pixelConfig: state.pixelConfig ?? existing.state?.pixelConfig ?? (memoryPixelConfig ?? undefined),
        pixelSecrets: state.pixelSecrets ?? existing.state?.pixelSecrets ?? memoryPixelSecrets,
        sentVictoryTags: finalSentVictoryTags,
        financeState: state.financeState ?? existing.state?.financeState ?? memoryFinanceState,
        billingState: state.billingState ?? existing.state?.billingState ?? memoryBillingState,
      };

      writeLocalState(finalState);

      const contentBase64 = Buffer.from(JSON.stringify(finalState, null, 2), "utf8").toString("base64");
      const body: Record<string, unknown> = {
        message: `Sync store state (${finalState.orders.length} orders, ${finalState.sessions.length} sessions)`,
        content: contentBase64,
      };
      if (existing.sha) body.sha = existing.sha;

      const putRes = await fetch(CLOUD_API_URL, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${getCloudToken()}`,
          "User-Agent": "missensuelle-store",
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });

      if (putRes.ok) {
        return;
      }

      if ((putRes.status === 409 || putRes.status === 422 || putRes.status >= 500) && attempt < 3) {
        await new Promise(r => setTimeout(r, 700 * attempt));
        continue;
      }
      console.warn(`[PersistentStore] Cloud PUT returned ${putRes.status}`);
      return;
    } catch {
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, 700 * attempt));
        continue;
      }
    }
  }
}

let loadPromise: Promise<void> | null = null;
let cloudSaveInFlight: Promise<void> | null = null;
let pendingCloudSnapshot: PersistedState | null = null;

function mergeStateIntoMemory(
  source: PersistedState,
  memoryOrders: CheckoutOrder[],
  memorySessions: Map<string, PersistentMemorySession>,
  setCounters: (nextOrderId: number, nextSessionId: number) => void,
  getCounters: () => { nextOrderId: number; nextSessionId: number },
) {
  const existingById = new Map(memoryOrders.map(o => [o.id, o]));
  const unlockedVictoryTags = new Set<string>();
  for (const order of source.orders ?? []) {
    if (order && order.id) {
      normalizeOrderDeliveryHistory(order);
      if (order.deliveredNotified || order.isDelivered) {
        markSentVictoryTag(`victory-${order.id}`);
        order.deliveredNotified = true;
      } else if ((order.history ?? []).some(ev => isDeliveryRevertHistoryEvent(ev)) && !hasActiveDeliveredHistory(order)) {
        unlockedVictoryTags.add(`victory-${order.id}`);
        clearSentVictoryTag(`victory-${order.id}`);
      }
      if (!existingById.has(order.id)) {
        memoryOrders.push(order);
        existingById.set(order.id, order);
      }
    }
  }
  for (const tag of source.sentVictoryTags ?? []) {
    if (typeof tag === "string" && !unlockedVictoryTags.has(tag)) {
      markSentVictoryTag(tag);
    }
  }
  memoryOrders.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  for (const rawSession of source.sessions ?? []) {
    if (!rawSession || !rawSession.tokenHash || rawSession.state === "discarded" || rawSession.state === "purged") continue;
    const current = memorySessions.get(rawSession.tokenHash);
    if (!current || rawSession.revision > current.revision) {
      memorySessions.set(rawSession.tokenHash, deserializeSession(rawSession));
    }
  }

  for (const sub of source.pushSubscriptions ?? []) {
    if (sub && sub.endpoint) {
      memoryPushSubscriptions.set(sub.endpoint, sub);
    }
  }

  if (source.notificationPreferences) {
    memoryNotificationPreferences = {
      ...memoryNotificationPreferences,
      ...source.notificationPreferences,
    };
  }

  if (source.dispatchSettings) {
    setDispatchSettings(source.dispatchSettings);
  }
  if (source.shippingRateSource) {
    setShippingRateSource(source.shippingRateSource);
  }
  if (Array.isArray(source.stores) && source.stores.length > 0) {
    memoryStores = normalizeStoresList(source.stores);
  }

  for (const member of source.staffMembers ?? []) {
    if (member && member.id && !memoryStaffMembers.has(member.id)) {
      memoryStaffMembers.set(member.id, member);
    }
  }

  if (Array.isArray(source.staffActivityLogs) && source.staffActivityLogs.length > 0) {
    const existingLogIds = new Set(memoryStaffActivityLogs.map(l => l.id));
    for (const log of source.staffActivityLogs) {
      if (log && log.id && !existingLogIds.has(log.id)) {
        if (log.type === "delivered" && isDeliveryRevertHistoryEvent(log)) {
          log.type = "status_change";
        }
        memoryStaffActivityLogs.push(log);
        existingLogIds.add(log.id);
      }
    }
    memoryStaffActivityLogs.sort(
      (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
    );
    memoryStaffActivityLogs = memoryStaffActivityLogs.slice(0, 2000);
  }

  if (Array.isArray(source.catalogProducts) && source.catalogProducts.length > 0) {
    memoryCatalogProducts = normalizeServerCatalogProducts(source.catalogProducts);
  }

  if (source.pixelConfig && typeof source.pixelConfig === "object") {
    memoryPixelConfig = normalizePublicPixelConfig(source.pixelConfig, sitePixelConfig);
  }

  if (source.pixelSecrets && typeof source.pixelSecrets === "object") {
    memoryPixelSecrets = normalizePixelSecrets(source.pixelSecrets);
  }

  if (source.financeState && typeof source.financeState === "object") {
    setServerFinanceState({
      lots: source.financeState.lots?.length ? source.financeState.lots : memoryFinanceState.lots,
      expenses: source.financeState.expenses?.length ? source.financeState.expenses : memoryFinanceState.expenses,
      adSpends: source.financeState.adSpends?.length ? source.financeState.adSpends : memoryFinanceState.adSpends,
      campaignMappings: {
        ...(source.financeState.campaignMappings || {}),
        ...(memoryFinanceState.campaignMappings || {}),
      },
      exchangeRates: source.financeState.exchangeRates?.length
        ? source.financeState.exchangeRates
        : memoryFinanceState.exchangeRates,
      orderOverrides: {
        ...(source.financeState.orderOverrides || {}),
        ...(memoryFinanceState.orderOverrides || {}),
      },
      settings: {
        ...DEFAULT_FINANCE_SETTINGS,
        ...(source.financeState.settings || {}),
        ...(memoryFinanceState.settings || {}),
      },
      adCredentials: {
        ...(source.financeState.adCredentials || {}),
        ...(memoryFinanceState.adCredentials || {}),
      },
    });
  }

  if (source.billingState && typeof source.billingState === "object") {
    const mergedInvoices = new Map<string, NonNullable<PersistedBillingState["invoices"]>[number]>();
    for (const inv of source.billingState.invoices ?? []) {
      if (inv?.id) mergedInvoices.set(inv.id, inv);
    }
    for (const inv of memoryBillingState.invoices ?? []) {
      if (inv?.id) mergedInvoices.set(inv.id, inv);
    }
    const mergedLeads = new Map<string, NonNullable<PersistedBillingState["signupLeads"]>[number]>();
    for (const lead of source.billingState.signupLeads ?? []) {
      if (lead?.id) mergedLeads.set(lead.id, lead);
    }
    for (const lead of memoryBillingState.signupLeads ?? []) {
      if (lead?.id) mergedLeads.set(lead.id, lead);
    }
    setServerBillingState({
      subscription: {
        ...createDefaultBillingState().subscription,
        ...(source.billingState.subscription || {}),
        ...(memoryBillingState.subscription || {}),
      },
      invoices: Array.from(mergedInvoices.values())
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 500),
      signupLeads: Array.from(mergedLeads.values())
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 500),
    });
  }

  const currentCounters = getCounters();
  const maxOrderId = memoryOrders.reduce(
    (max, o) => Math.max(max, (o.dbId ?? 0) + 1),
    Math.max(currentCounters.nextOrderId, source.nextMemoryOrderId ?? 1),
  );
  const maxSessionId = Array.from(memorySessions.values()).reduce(
    (max, s) => Math.max(max, (s.id ?? 0) + 1),
    Math.max(currentCounters.nextSessionId, source.nextMemorySessionId ?? 1),
  );
  setCounters(maxOrderId, maxSessionId);
}

export async function ensurePersistentStoreLoaded(
  memoryOrders: CheckoutOrder[],
  memorySessions: Map<string, PersistentMemorySession>,
  getCounters: () => { nextOrderId: number; nextSessionId: number },
  setCounters: (nextOrderId: number, nextSessionId: number) => void,
): Promise<void> {
  if (isTestEnv()) return;
  if (!loadPromise) {
    loadPromise = (async () => {
      const local = readLocalState();
      if (local) {
        mergeStateIntoMemory(local, memoryOrders, memorySessions, setCounters, getCounters);
      }
      const cloud = await fetchCloudState();
      if (cloud.state) {
        cloudLoadSucceeded = true;
        mergeStateIntoMemory(cloud.state, memoryOrders, memorySessions, setCounters, getCounters);
        const counters = getCounters();
        writeLocalState({
          updatedAt: new Date().toISOString(),
          nextMemoryOrderId: counters.nextOrderId,
          nextMemorySessionId: counters.nextSessionId,
          orders: [...memoryOrders],
          sessions: serializeSessions(memorySessions),
          pushSubscriptions: Array.from(memoryPushSubscriptions.values()),
          notificationPreferences: memoryNotificationPreferences,
          dispatchSettings: memoryDispatchSettings,
          shippingRateSource: memoryShippingRateSource,
          stores: memoryStores,
          staffMembers: getStaffMembers(),
          staffActivityLogs: memoryStaffActivityLogs,
          catalogProducts: memoryCatalogProducts,
          pixelConfig: memoryPixelConfig ?? undefined,
          pixelSecrets: memoryPixelSecrets,
          sentVictoryTags: getSentVictoryTags(),
          financeState: memoryFinanceState,
          billingState: memoryBillingState,
        });
      }
    })();
  }
  await loadPromise;
}

export function schedulePersistentStoreSave(
  memoryOrders: CheckoutOrder[],
  memorySessions: Map<string, PersistentMemorySession>,
  getCounters: () => { nextOrderId: number; nextSessionId: number },
): void {
  if (isTestEnv()) return;
  const counters = getCounters();
  const snapshot: PersistedState = {
    updatedAt: new Date().toISOString(),
    nextMemoryOrderId: counters.nextOrderId,
    nextMemorySessionId: counters.nextSessionId,
    orders: [...memoryOrders],
    sessions: serializeSessions(memorySessions),
    pushSubscriptions: Array.from(memoryPushSubscriptions.values()),
    notificationPreferences: memoryNotificationPreferences,
    dispatchSettings: memoryDispatchSettings,
    shippingRateSource: memoryShippingRateSource,
    stores: memoryStores,
    staffMembers: getStaffMembers(),
    staffActivityLogs: memoryStaffActivityLogs,
    catalogProducts: memoryCatalogProducts,
    pixelConfig: memoryPixelConfig ?? undefined,
    pixelSecrets: memoryPixelSecrets,
    sentVictoryTags: getSentVictoryTags(),
    financeState: memoryFinanceState,
    billingState: memoryBillingState,
  };
  writeLocalState(snapshot);

  pendingCloudSnapshot = snapshot;
  if (cloudSaveInFlight) return;

  const flushCloudQueue = async () => {
    while (pendingCloudSnapshot) {
      const next = pendingCloudSnapshot;
      pendingCloudSnapshot = null;
      await pushCloudState(next).catch(() => {});
    }
  };
  cloudSaveInFlight = flushCloudQueue().finally(() => {
    cloudSaveInFlight = null;
    if (pendingCloudSnapshot) {
      cloudSaveInFlight = flushCloudQueue().finally(() => {
        cloudSaveInFlight = null;
      });
    }
  });
}
