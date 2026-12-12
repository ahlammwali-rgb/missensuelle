import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import type { CheckoutOrder } from "../shared/checkout";
import {
  WILAYA_FRENCH_NAMES,
  matchEcomCommune,
  normalizeArabic,
  normalizeLatin,
  normalizeOrderLocation,
  wilayaIdFromName,
  type ShippingRate,
} from "../shared/shipping";
import {
  isCarrierStatusTextDelivered,
  isCarrierStatusTextReturned,
  isCarrierTrackingDelivered,
  parseCarrierBoolean,
  type CarrierTrackingSummary,
} from "../shared/carrierStatus";
import type { EcomTrackingHistory, EcomTrackingInfo } from "./ecomDelivery";
import { getCloudToken } from "./persistentStore";

export const DEFAULT_ZREXPRESS_BASE_URL = "https://api.zrexpress.app";

const CLOUD_URL =
  "https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/contents/zrexpress-state.json";
const LOCAL_DIR = path.resolve(process.cwd(), ".data");
const LOCAL_FILE = path.join(LOCAL_DIR, "zrexpress-state.json");

export type ZrShipment = {
  parcelId: string;
  tracking: string;
  at: string;
  readyToShip?: boolean;
};

export type ZrDeskOption = {
  id: string;
  code_stopdesk: string;
  nom_bureau: string;
  commune: string;
  adresse: string;
  cityTerritoryId?: string;
  districtTerritoryId?: string;
};

export type ZrCommuneOption = {
  id: string;
  commune: string;
  postalCode?: string;
  livrable: boolean;
  hasPickupPoint: boolean;
};

export type ZrTerritory = {
  id: string;
  code: string;
  name: string;
  postalCode?: string;
  level: "wilaya" | "commune";
  parentId?: string | null;
  hasHomeDelivery: boolean;
  hasPickupPoint: boolean;
};

export type ZrHub = {
  id: string;
  name: string;
  type?: string;
  isPickupPoint: boolean;
  street: string;
  city: string;
  cityTerritoryId?: string;
  district: string;
  districtTerritoryId?: string;
  postalCode?: string;
  phone?: string;
};

export type ZrProductOption = {
  id: string;
  name: string;
  sku: string;
  priceBase: number;
  localStock: number;
  warehouseStock: number;
  hubId?: string;
};

export type ZrWorkflowState = {
  id: string;
  name: string;
  slug: string;
  description?: string;
};

type ZrState = {
  tenantId: string;
  apiKey: string;
  bearerToken: string;
  baseUrl: string;
  label: string;
  shipments: Record<string, ZrShipment>;
  trackingSnapshots: Record<string, EcomTrackingInfo>;
};

let state: ZrState = {
  tenantId: "",
  apiKey: "",
  bearerToken: "",
  baseUrl: DEFAULT_ZREXPRESS_BASE_URL,
  label: "ZR Express",
  shipments: {},
  trackingSnapshots: {},
};

let loaded = false;
let cloudSha: string | null = null;
let loadPromise: Promise<void> | null = null;

function isTestEnv(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
}

export function __resetZrExpressTestState() {
  state = {
    tenantId: "",
    apiKey: "",
    bearerToken: "",
    baseUrl: DEFAULT_ZREXPRESS_BASE_URL,
    label: "ZR Express",
    shipments: {},
    trackingSnapshots: {},
  };
  loaded = true;
  cloudSha = null;
  loadPromise = null;
  ratesCache = null;
  territoriesCache = null;
  hubsCache = null;
  workflowsCache = null;
  productsCache = null;
  trackingCache.clear();
  zrRateCooldownUntil = 0;
  zrBackgroundCooldownUntil = 0;
  zrNextCriticalAt = 0;
  zrNextNormalAt = 0;
  zrNextBackgroundAt = 0;
}

export function normalizeZrExpressBaseUrl(raw: string): string {
  let clean = (raw || "").trim();
  if (!clean) return DEFAULT_ZREXPRESS_BASE_URL;
  if (!/^https?:\/\//i.test(clean)) clean = `https://${clean}`;
  clean = clean.replace(/\/+$/, "");
  clean = clean.replace(/\/api\/v1$/i, "").replace(/\/api$/i, "");
  return clean || DEFAULT_ZREXPRESS_BASE_URL;
}

const githubHeaders = () => ({
  Authorization: `Bearer ${getCloudToken()}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "MissSensuelle-Server",
});

function mergeTrackingSnapshot(existing: EcomTrackingInfo | undefined, incoming: EcomTrackingInfo): EcomTrackingInfo {
  if (!existing) return incoming;
  const incomingHist = incoming.historique || [];
  const existingHist = existing.historique || [];
  const mergedHist = incomingHist.length > 0 ? incomingHist : existingHist;
  return {
    ...existing,
    ...incoming,
    historique: mergedHist,
    encaisser: incoming.encaisser ?? existing.encaisser,
    recouvert: incoming.recouvert ?? existing.recouvert,
    date_creation: incoming.date_creation || existing.date_creation,
    situation: incoming.situation || existing.situation,
    etat_logistique: incoming.etat_logistique || existing.etat_logistique,
  };
}

function applyRawState(parsed: Partial<ZrState> | null | undefined) {
  if (!parsed || typeof parsed !== "object") return;
  if (parsed.tenantId) state.tenantId = String(parsed.tenantId).trim();
  if (parsed.apiKey) state.apiKey = String(parsed.apiKey).trim();
  if (parsed.bearerToken) state.bearerToken = String(parsed.bearerToken).trim();
  if (parsed.baseUrl) state.baseUrl = normalizeZrExpressBaseUrl(String(parsed.baseUrl));
  if (parsed.label) state.label = String(parsed.label).trim() || "ZR Express";
  if (parsed.shipments && typeof parsed.shipments === "object") {
    state.shipments = { ...state.shipments, ...parsed.shipments };
  }
  if (parsed.trackingSnapshots && typeof parsed.trackingSnapshots === "object") {
    for (const [trk, snap] of Object.entries(parsed.trackingSnapshots)) {
      if (snap && typeof snap === "object") {
        state.trackingSnapshots[trk] = mergeTrackingSnapshot(state.trackingSnapshots[trk], snap);
      }
    }
  }
}

async function fetchCloudState(): Promise<Partial<ZrState> | null> {
  if (isTestEnv()) return null;
  try {
    const res = await fetch(CLOUD_URL, { headers: githubHeaders(), signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const json = (await res.json()) as { sha?: string; content?: string; encoding?: string };
    cloudSha = json.sha || null;
    let rawText = "";
    if (json.content && json.encoding === "base64") {
      rawText = Buffer.from(json.content, "base64").toString("utf8");
    } else if (json.sha) {
      const blobRes = await fetch(
        `https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/git/blobs/${json.sha}`,
        { headers: githubHeaders(), signal: AbortSignal.timeout(12000) }
      );
      if (blobRes.ok) {
        const blob = (await blobRes.json()) as { content?: string; encoding?: string };
        if (blob.content) {
          rawText = Buffer.from(blob.content, "base64").toString("utf8");
        }
      }
    }
    if (!rawText) return null;
    return JSON.parse(rawText) as Partial<ZrState>;
  } catch {
    return null;
  }
}

function loadLocalFile(): Partial<ZrState> | null {
  try {
    if (fs.existsSync(LOCAL_FILE)) {
      return JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8")) as Partial<ZrState>;
    }
  } catch {}
  return null;
}

async function loadState() {
  if (loaded) return;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const localParsed = loadLocalFile();
    if (localParsed) applyRawState(localParsed);

    const cloudParsed = await fetchCloudState();
    if (cloudParsed) applyRawState(cloudParsed);

    loaded = true;
    loadPromise = null;
  })();
  return loadPromise;
}

let saveTimer: NodeJS.Timeout | null = null;
function persistState() {
  if (isTestEnv()) return;
  try {
    if (!fs.existsSync(LOCAL_DIR)) fs.mkdirSync(LOCAL_DIR, { recursive: true });
    fs.writeFileSync(LOCAL_FILE, JSON.stringify(state, null, 2), "utf8");
  } catch {}
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void pushCloudState();
  }, 600);
}

async function pushCloudState() {
  if (isTestEnv()) return;
  try {
    if (!cloudSha) {
      const headRes = await fetch(CLOUD_URL, { headers: githubHeaders(), signal: AbortSignal.timeout(8000) });
      if (headRes.ok) {
        const headJson = (await headRes.json()) as { sha?: string };
        cloudSha = headJson.sha || null;
      }
    }
    const content = Buffer.from(JSON.stringify(state, null, 2), "utf8").toString("base64");
    const body: Record<string, string> = {
      message: "sync zrexpress state",
      content,
    };
    if (cloudSha) body.sha = cloudSha;
    const putRes = await fetch(CLOUD_URL, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (putRes.ok) {
      const resJson = (await putRes.json()) as { content?: { sha?: string } };
      if (resJson.content?.sha) cloudSha = resJson.content.sha;
    }
  } catch {}
}

type ZrPriority = "critical" | "normal" | "background";

let zrRateCooldownUntil = 0;
let zrBackgroundCooldownUntil = 0;
let zrNextCriticalAt = 0;
let zrNextNormalAt = 0;
let zrNextBackgroundAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function scheduleZrSlot(priority: ZrPriority): Promise<void> {
  if (isTestEnv()) return;
  const now = Date.now();
  if (priority === "background" && now < zrBackgroundCooldownUntil) {
    throw new Error("ZR_RATE_LIMITED");
  }
  const spacing = priority === "critical" ? 240 : priority === "normal" ? 380 : 650;
  const base =
    priority === "critical"
      ? zrNextCriticalAt
      : priority === "normal"
        ? Math.max(zrNextNormalAt, zrRateCooldownUntil)
        : Math.max(zrNextBackgroundAt, zrRateCooldownUntil, zrBackgroundCooldownUntil);
  const scheduled = Math.max(now, base);
  const next = scheduled + spacing;
  if (priority === "critical") zrNextCriticalAt = next;
  else if (priority === "normal") zrNextNormalAt = next;
  else zrNextBackgroundAt = next;

  const waitMs = scheduled - now;
  if (waitMs > 0) await sleep(waitMs);
}

function noteZrRateLimit(retryAfterHeader: string | null, priority: ZrPriority) {
  const retrySec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const delayMs =
    Number.isFinite(retrySec) && retrySec > 0
      ? Math.min(180_000, Math.max(5_000, retrySec * 1000))
      : 75_000;
  zrBackgroundCooldownUntil = Math.max(zrBackgroundCooldownUntil, Date.now() + delayMs);
  if (priority !== "critical") {
    zrRateCooldownUntil = Math.max(zrRateCooldownUntil, Date.now() + Math.min(delayMs, 30_000));
  }
}

export class ZrApiError extends Error {
  status: number;
  bodyText: string;
  constructor(status: number, message: string, bodyText = "") {
    super(message);
    this.status = status;
    this.bodyText = bodyText;
  }
}

async function zrFetch<T>(
  endpointPath: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    priority?: ZrPriority;
    useBearer?: boolean;
    creds?: { tenantId: string; apiKey: string; bearerToken?: string; baseUrl: string };
    timeoutMs?: number;
  }
): Promise<T> {
  await loadState();
  const tenantId = (options?.creds?.tenantId ?? state.tenantId).trim();
  const apiKey = (options?.creds?.apiKey ?? state.apiKey).trim();
  const bearerToken = (options?.creds?.bearerToken ?? state.bearerToken).trim();
  const baseUrl = normalizeZrExpressBaseUrl(options?.creds?.baseUrl ?? state.baseUrl);
  if (!tenantId || !apiKey) {
    throw new Error("Identifiants ZR Express (X-Tenant et X-Api-Key) manquants");
  }

  const priority = options?.priority || "normal";
  await scheduleZrSlot(priority);

  const method = options?.method || "GET";
  const url = `${baseUrl}${endpointPath.startsWith("/") ? "" : "/"}${endpointPath}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-Tenant": tenantId,
    "X-Api-Key": apiKey,
  };
  if (options?.useBearer && (bearerToken || apiKey)) {
    headers.Authorization = `Bearer ${bearerToken || apiKey}`;
  } else if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options?.timeoutMs ?? 20_000),
  });

  if (res.status === 429) {
    noteZrRateLimit(res.headers.get("retry-after"), priority);
    throw new ZrApiError(429, "Quota API ZR Express atteint (429) — pause automatique", "");
  }

  const text = await res.text().catch(() => "");
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const errObj = (parsed && typeof parsed === "object" ? parsed : null) as Record<string, unknown> | null;
    const errorDetails: string[] = [];
    if (Array.isArray(errObj?.errors)) {
      for (const item of errObj.errors) {
        if (typeof item === "string" && item.trim()) {
          errorDetails.push(item.trim());
        } else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const desc = String(
            rec.description || rec.errorMessage || rec.message || rec.code || ""
          ).trim();
          if (desc) errorDetails.push(desc);
        }
      }
    } else if (errObj?.errors && typeof errObj.errors === "object") {
      for (const [field, vals] of Object.entries(errObj.errors as Record<string, unknown>)) {
        if (Array.isArray(vals)) {
          for (const v of vals) {
            if (String(v || "").trim()) errorDetails.push(`${field}: ${String(v).trim()}`);
          }
        } else if (vals !== undefined && vals !== null && String(vals).trim()) {
          errorDetails.push(`${field}: ${String(vals).trim()}`);
        }
      }
    }
    const baseMsg =
      (typeof errObj?.message === "string" && errObj.message) ||
      (typeof errObj?.error === "string" && errObj.error) ||
      (typeof errObj?.detail === "string" && errObj.detail) ||
      (typeof errObj?.title === "string" && errObj.title) ||
      (typeof parsed === "string" && parsed.slice(0, 220)) ||
      `Erreur HTTP ${res.status} ZR Express`;
    const msg = errorDetails.length > 0 ? `${baseMsg} (${errorDetails.join(" ; ")})` : baseMsg;
    throw new ZrApiError(res.status, msg, text);
  }

  return parsed as T;
}

const META_TTL_MS = 60 * 60 * 1000;
const PRODUCTS_TTL_MS = 15 * 60 * 1000;
const TRACKING_TTL_MS = 4 * 60 * 1000;

let ratesCache: { data: Record<string, ShippingRate>; at: number } | null = null;
let territoriesCache: { items: ZrTerritory[]; at: number } | null = null;
let hubsCache: { items: ZrHub[]; at: number } | null = null;
let workflowsCache: { states: ZrWorkflowState[]; at: number } | null = null;
let productsCache: { items: ZrProductOption[]; at: number } | null = null;
const trackingCache = new Map<string, { data: EcomTrackingInfo; at: number }>();

function invalidateMetaCaches() {
  ratesCache = null;
  territoriesCache = null;
  hubsCache = null;
  workflowsCache = null;
  productsCache = null;
}

export async function getZrStatus() {
  await loadState();
  return {
    configured: Boolean(state.tenantId && state.apiKey),
    baseUrl: state.baseUrl || DEFAULT_ZREXPRESS_BASE_URL,
    label: state.label || "ZR Express",
    tenantMasked: state.tenantId
      ? state.tenantId.length > 8
        ? `${state.tenantId.slice(0, 4)}••••${state.tenantId.slice(-4)}`
        : "••••"
      : "",
    keyMasked: state.apiKey ? `••••${state.apiKey.slice(-6)}` : "",
    hasBearerToken: Boolean(state.bearerToken),
    shippedCount: Object.keys(state.shipments).length,
    shipments: state.shipments,
  };
}

export async function saveZrCredentials(
  tenantIdRaw: string,
  apiKeyRaw: string,
  baseUrlRaw?: string,
  labelRaw?: string,
  bearerTokenRaw?: string
) {
  await loadState();
  const tenantId = (tenantIdRaw || "").trim();
  const apiKey = (apiKeyRaw || "").trim();
  const bearerToken = (bearerTokenRaw || "").trim();
  const baseUrl = normalizeZrExpressBaseUrl(baseUrlRaw || DEFAULT_ZREXPRESS_BASE_URL);
  const label = (labelRaw || "").trim() || "ZR Express";

  if (!tenantId || !apiKey) {
    throw new Error("Tenant ID (X-Tenant) et API Key (X-Api-Key) requis");
  }

  // Test credentials cleanly using territories/search (read-only lightweight lookup)
  try {
    await zrFetch<{ items?: unknown[] }>("/api/v1/territories/search", {
      method: "POST",
      body: { pageNumber: 1, pageSize: 5, orderBy: ["code asc"] },
      priority: "critical",
      creds: { tenantId, apiKey, bearerToken, baseUrl },
    });
  } catch (err: unknown) {
    if (err instanceof ZrApiError && (err.status === 401 || err.status === 403)) {
      throw new Error(`Identifiants ZR Express rejetés (${err.status}) : vérifiez X-Tenant et X-Api-Key.`);
    }
    // Try workflows/search in case account disables territories read or uses different gateway route
    await zrFetch<unknown>("/api/v1/workflows/search", {
      method: "POST",
      body: { OnlyDefault: false, pageNumber: 1, pageSize: 5 },
      priority: "critical",
      creds: { tenantId, apiKey, bearerToken, baseUrl },
    });
  }

  state.tenantId = tenantId;
  state.apiKey = apiKey;
  state.bearerToken = bearerToken;
  state.baseUrl = baseUrl;
  state.label = label;
  invalidateMetaCaches();
  persistState();
  return getZrStatus();
}

export async function clearZrCredentials() {
  await loadState();
  state.tenantId = "";
  state.apiKey = "";
  state.bearerToken = "";
  state.baseUrl = DEFAULT_ZREXPRESS_BASE_URL;
  invalidateMetaCaches();
  persistState();
  return { ok: true };
}

function resolveWilayaIdFromTerritory(codeRaw?: string, nameRaw?: string): number | null {
  const code = String(codeRaw || "").trim();
  const numeric = parseInt(code.replace(/\D/g, ""), 10);
  if (numeric >= 1 && numeric <= 58 && String(code).length <= 2) {
    return numeric;
  }
  const byName = wilayaIdFromName(nameRaw || "");
  if (byName) return byName;
  if (numeric >= 1 && numeric <= 58) return numeric;
  return null;
}

export async function fetchAllZrTerritories(force = false): Promise<ZrTerritory[]> {
  await loadState();
  if (!state.tenantId || !state.apiKey) return [];
  if (!force && territoriesCache && Date.now() - territoriesCache.at < META_TTL_MS && territoriesCache.items.length) {
    return territoriesCache.items;
  }

  const all: ZrTerritory[] = [];
  for (let page = 1; page <= 12; page++) {
    const res = await zrFetch<{
      items?: Array<{
        id?: string;
        code?: string | number;
        name?: string;
        postalCode?: string;
        level?: string;
        parentId?: string | null;
        delivery?: { hasHomeDelivery?: boolean; hasPickupPoint?: boolean };
      }>;
      hasNext?: boolean;
      totalPages?: number;
      lastPage?: number;
    }>("/api/v1/territories/search", {
      method: "POST",
      body: { pageNumber: page, pageSize: 1000, orderBy: ["code asc"], includeUnavailable: true },
      priority: "normal",
    });

    const items = Array.isArray(res?.items) ? res.items : [];
    for (const item of items) {
      if (!item?.id || !item?.name) continue;
      const lvl = String(item.level || "").toLowerCase();
      const level: "wilaya" | "commune" =
        lvl.includes("wilaya") || (!item.parentId && Number(item.code) >= 1 && Number(item.code) <= 58)
          ? "wilaya"
          : "commune";
      all.push({
        id: String(item.id),
        code: String(item.code ?? "").trim(),
        name: String(item.name).trim(),
        postalCode: item.postalCode ? String(item.postalCode).trim() : undefined,
        level,
        parentId: item.parentId ? String(item.parentId) : null,
        hasHomeDelivery: item.delivery?.hasHomeDelivery !== false,
        hasPickupPoint: item.delivery?.hasPickupPoint !== false,
      });
    }

    const totalPages = Number(res?.totalPages || res?.lastPage || 0);
    if (res?.hasNext === false || (!res?.hasNext && (!totalPages || page >= totalPages)) || items.length < 1000) {
      break;
    }
  }

  if (all.length > 0) {
    territoriesCache = { items: all, at: Date.now() };
  }
  return all;
}

export async function fetchAllZrHubs(force = false): Promise<ZrHub[]> {
  await loadState();
  if (!state.tenantId || !state.apiKey) return [];
  if (!force && hubsCache && Date.now() - hubsCache.at < META_TTL_MS) {
    return hubsCache.items;
  }

  const all: ZrHub[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await zrFetch<{
      items?: Array<{
        id?: string;
        name?: string;
        type?: string;
        isPickupPoint?: boolean;
        address?: {
          street?: string;
          city?: string;
          cityTerritoryId?: string;
          district?: string;
          districtTerritoryId?: string;
          postalCode?: string;
        };
        phone?: { number1?: string } | string;
      }>;
      hasNext?: boolean;
    }>("/api/v1/hubs/search", {
      method: "POST",
      body: { pageNumber: page, pageSize: 1000 },
      priority: "normal",
    });

    const items = Array.isArray(res?.items) ? res.items : [];
    for (const h of items) {
      if (!h?.id) continue;
      const phone =
        typeof h.phone === "string"
          ? h.phone
          : typeof h.phone === "object" && h.phone?.number1
            ? h.phone.number1
            : "";
      all.push({
        id: String(h.id),
        name: String(h.name || "Agence ZR Express").trim(),
        type: h.type ? String(h.type) : undefined,
        isPickupPoint: h.isPickupPoint !== false,
        street: String(h.address?.street || "").trim(),
        city: String(h.address?.city || "").trim(),
        cityTerritoryId: h.address?.cityTerritoryId ? String(h.address.cityTerritoryId) : undefined,
        district: String(h.address?.district || "").trim(),
        districtTerritoryId: h.address?.districtTerritoryId ? String(h.address.districtTerritoryId) : undefined,
        postalCode: h.address?.postalCode ? String(h.address.postalCode) : undefined,
        phone,
      });
    }
    if (res?.hasNext !== true || items.length < 1000) break;
  }

  if (all.length > 0 || !hubsCache) {
    hubsCache = { items: all, at: Date.now() };
  }
  return all;
}

export async function getZrLocations(wilayaId: number): Promise<{
  cityTerritoryId: string | null;
  wilayaPostalCode?: string;
  hasHomeDelivery: boolean;
  hasPickupPoint: boolean;
  communes: ZrCommuneOption[];
  stopdesks: ZrDeskOption[];
}> {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    return {
      cityTerritoryId: null,
      hasHomeDelivery: true,
      hasPickupPoint: true,
      communes: [],
      stopdesks: [],
    };
  }

  const [territories, hubs] = await Promise.all([
    fetchAllZrTerritories().catch(() => [] as ZrTerritory[]),
    fetchAllZrHubs().catch(() => [] as ZrHub[]),
  ]);

  const wilayaTerritories = territories.filter(t => t.level === "wilaya");
  const expectedFr = WILAYA_FRENCH_NAMES[wilayaId] || "";
  const expectedNorm = normalizeLatin(expectedFr);
  const paddedCode = String(wilayaId).padStart(2, "0");

  const matchedWilaya =
    wilayaTerritories.find(t => {
      const n = parseInt(t.code.replace(/\D/g, ""), 10);
      return n === wilayaId;
    }) ||
    wilayaTerritories.find(t => {
      const nameNorm = normalizeLatin(t.name);
      return nameNorm === expectedNorm || nameNorm.includes(expectedNorm) || expectedNorm.includes(nameNorm);
    });

  const cityTerritoryId = matchedWilaya?.id || null;
  const wilayaPostalCode = matchedWilaya?.postalCode || `${paddedCode}000`;
  const hasHomeDelivery = matchedWilaya ? matchedWilaya.hasHomeDelivery : true;
  const hasPickupPoint = matchedWilaya ? matchedWilaya.hasPickupPoint : true;

  const communeTerritories = territories.filter(t => {
    if (t.level !== "commune") return false;
    if (cityTerritoryId && t.parentId === cityTerritoryId) return true;
    if (!t.parentId && t.code && t.code.startsWith(paddedCode) && t.code.length >= 3) return true;
    return false;
  });

  const communes: ZrCommuneOption[] = communeTerritories.map(c => ({
    id: c.id,
    commune: c.name,
    postalCode: c.postalCode,
    livrable: c.hasHomeDelivery,
    hasPickupPoint: c.hasPickupPoint,
  }));

  const communeIds = new Set(communes.map(c => c.id));
  const matchedHubs = hubs.filter(h => {
    if (h.isPickupPoint === false) return false;
    if (cityTerritoryId && h.cityTerritoryId === cityTerritoryId) return true;
    if (h.districtTerritoryId && communeIds.has(h.districtTerritoryId)) return true;
    const hubCityId = wilayaIdFromName(h.city || "", h.district || "");
    if (hubCityId === wilayaId) return true;
    return false;
  });

  const stopdesks: ZrDeskOption[] = matchedHubs.map(h => ({
    id: h.id,
    code_stopdesk: h.id,
    nom_bureau: h.name,
    commune: h.district || h.city,
    adresse: h.street || [h.district, h.city].filter(Boolean).join(", "),
    cityTerritoryId: h.cityTerritoryId,
    districtTerritoryId: h.districtTerritoryId,
  }));

  return {
    cityTerritoryId,
    wilayaPostalCode,
    hasHomeDelivery,
    hasPickupPoint,
    communes,
    stopdesks,
  };
}

export async function getZrFees(): Promise<{
  configured: boolean;
  rates: Record<string, ShippingRate>;
}> {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    return { configured: false, rates: {} };
  }
  if (ratesCache && Date.now() - ratesCache.at < META_TTL_MS && Object.keys(ratesCache.data).length > 0) {
    return { configured: true, rates: ratesCache.data };
  }

  try {
    const res = await zrFetch<{
      rates?: Array<{
        toTerritoryId?: string;
        toTerritoryCode?: string | number;
        toTerritoryName?: string;
        toTerritoryLevel?: string;
        deliveryPrices?: Array<{ deliveryType?: string; price?: number }>;
      }>;
    }>("/api/v1/delivery-pricing/rates", { method: "GET", priority: "normal" });

    const territoryById = new Map<string, ZrTerritory>();
    if (territoriesCache?.items?.length) {
      for (const t of territoriesCache.items) territoryById.set(t.id, t);
    }

    const rates: Record<string, ShippingRate> = {};
    for (const item of res?.rates || []) {
      const level = String(item.toTerritoryLevel || "").toLowerCase();
      if (level && level !== "wilaya") continue;
      const ter = item.toTerritoryId ? territoryById.get(item.toTerritoryId) : undefined;
      const wid = resolveWilayaIdFromTerritory(
        String(item.toTerritoryCode ?? ter?.code ?? ""),
        item.toTerritoryName || ter?.name || ""
      );
      if (!wid) continue;

      let domicile = 0;
      let stopdesk = 0;
      for (const dp of item.deliveryPrices || []) {
        const dt = String(dp.deliveryType || "").toLowerCase();
        const price = Math.max(0, Math.round(Number(dp.price || 0)));
        if (dt === "home") domicile = price;
        else if (dt === "pickup-point" || dt === "stopdesk" || dt === "desk") stopdesk = price;
      }
      if (domicile > 0 || stopdesk > 0) {
        rates[String(wid)] = {
          domicile: domicile || stopdesk,
          stopdesk: stopdesk || domicile,
        };
      }
    }

    if (Object.keys(rates).length > 0) {
      ratesCache = { data: rates, at: Date.now() };
    }
    return { configured: true, rates };
  } catch {
    return { configured: true, rates: ratesCache?.data || {} };
  }
}

export async function getZrProducts(): Promise<{
  configured: boolean;
  products: ZrProductOption[];
}> {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    return { configured: false, products: [] };
  }
  if (productsCache && Date.now() - productsCache.at < PRODUCTS_TTL_MS) {
    return { configured: true, products: productsCache.items };
  }

  try {
    const res = await zrFetch<{
      items?: Array<{
        id?: string;
        name?: string;
        sku?: string;
        localStock?: number;
        price?: { base?: number } | number;
        warehouseStock?: { availableQuantity?: number; hubId?: string };
      }>;
    }>("/api/v1/products/search", {
      method: "POST",
      body: { pageNumber: 1, pageSize: 200 },
      priority: "normal",
    });

    const products: ZrProductOption[] = (res?.items || [])
      .filter(p => Boolean(p?.id && p?.name))
      .map(p => ({
        id: String(p.id),
        name: String(p.name),
        sku: String(p.sku || ""),
        priceBase:
          typeof p.price === "number"
            ? Math.round(p.price)
            : Math.round(Number(p.price?.base || 0)),
        localStock: Math.max(0, Number(p.localStock || 0)),
        warehouseStock: Math.max(0, Number(p.warehouseStock?.availableQuantity || 0)),
        hubId: p.warehouseStock?.hubId ? String(p.warehouseStock.hubId) : undefined,
      }));

    productsCache = { items: products, at: Date.now() };
    return { configured: true, products };
  } catch {
    return { configured: true, products: productsCache?.items || [] };
  }
}

async function getZrWorkflowStates(force = false): Promise<ZrWorkflowState[]> {
  if (!force && workflowsCache && Date.now() - workflowsCache.at < META_TTL_MS && workflowsCache.states.length) {
    return workflowsCache.states;
  }

  try {
    const res = await zrFetch<Record<string, unknown>>("/api/v1/workflows/search", {
      method: "POST",
      body: { OnlyDefault: false, pageNumber: 1, pageSize: 50 },
      priority: "normal",
    });

    const rawItems = (Array.isArray(res?.items)
      ? res.items
      : Array.isArray(res?.workflows)
        ? res.workflows
        : Array.isArray(res)
          ? res
          : []) as Array<Record<string, unknown>>;

    const collected: ZrWorkflowState[] = [];
    for (const wf of rawItems) {
      const statesList = (Array.isArray(wf.states)
        ? wf.states
        : Array.isArray(wf.States)
          ? wf.States
          : []) as Array<Record<string, unknown>>;
      for (const st of statesList) {
        if (!st?.id) continue;
        const name = String(st.name || st.Name || "").trim();
        const slug = String(st.slug || st.Slug || name).trim().toLowerCase();
        collected.push({
          id: String(st.id),
          name,
          slug,
          description: typeof st.description === "string" ? st.description : undefined,
        });
      }
    }

    if (collected.length > 0) {
      workflowsCache = { states: collected, at: Date.now() };
    }
    return collected;
  } catch {
    return workflowsCache?.states || [];
  }
}

async function resolveReadyToShipStateId(): Promise<string | null> {
  const states = await getZrWorkflowStates();
  const match = states.find(s => {
    const raw = `${s.slug} ${s.name}`.toLowerCase();
    const key = normalizeLatin(raw.replace(/[_-]+/g, " "));
    return (
      raw.includes("pret_a_expedier") ||
      key.includes("pret a expedier") ||
      key.includes("readytodispatch") ||
      raw.includes("ready_to_ship") ||
      key.includes("ready to ship")
    );
  });
  return match?.id || null;
}

export function formatZrInternationalPhone(phone: string): string {
  const raw = (phone || "").replace(/[^\d+]/g, "").trim();
  if (!raw) return "";
  if (raw.startsWith("+213")) {
    const rest = raw.slice(4).replace(/\D/g, "").replace(/^0+/, "");
    return `+213${rest}`;
  }
  if (raw.startsWith("+") && raw.length >= 10) {
    return "+" + raw.slice(1).replace(/\D/g, "");
  }
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00213")) {
    return `+213${digits.slice(5).replace(/^0+/, "")}`;
  }
  if (digits.startsWith("213") && digits.length >= 12) {
    return `+213${digits.slice(3).replace(/^0+/, "")}`;
  }
  if (digits.startsWith("0") && digits.length >= 10) {
    return `+213${digits.slice(1)}`;
  }
  if (digits.length === 9 && /^[567]/.test(digits)) {
    return `+213${digits}`;
  }
  return raw.startsWith("+") ? raw : `+${digits}`;
}

export type ZrShipInput = {
  orderId: string;
  commune?: string;
  districtTerritoryId?: string;
  deliveryMode?: "home" | "office";
  hubId?: string;
  stopdeskCode?: string;
  montant?: number;
  remarque?: string;
  zrProductId?: string;
  zrProductSku?: string;
  zrProductName?: string;
  stockType?: "local" | "warehouse" | "none";
  validateImmediately?: boolean;
};

export type ZrShipResult = {
  orderId: string;
  ok: boolean;
  parcelId?: string;
  tracking?: string;
  error?: string;
  readyToShip?: boolean;
};

type RawZrParcelNode = {
  id?: string;
  trackingNumber?: string;
  externalId?: string;
  amount?: number;
  deliveryPrice?: number;
  isReturn?: boolean;
  isPaid?: boolean;
  isCollected?: boolean;
  collected?: boolean;
  deliveredAt?: string;
  stateChangedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  state?: { id?: string; name?: string; slug?: string; description?: string };
  situation?: { id?: string; name?: string; slug?: string };
  customer?: { name?: string };
};

async function transitionParcelToReady(parcelId: string): Promise<{
  ok: boolean;
  trackingNumber?: string;
  newStateName?: string;
}> {
  const readyStateId = await resolveReadyToShipStateId();
  if (!readyStateId) {
    return { ok: false };
  }
  const payload = { parcelId, newStateId: readyStateId };
  try {
    const res = await zrFetch<{ parcelId?: string; trackingNumber?: string; newStateName?: string }>(
      `/api/v1/parcels/${encodeURIComponent(parcelId)}/state`,
      { method: "PATCH", body: payload, priority: "critical" }
    );
    return {
      ok: true,
      trackingNumber: res?.trackingNumber ? String(res.trackingNumber).trim() : undefined,
      newStateName: res?.newStateName,
    };
  } catch (err) {
    if (err instanceof ZrApiError && (err.status === 404 || err.status === 405)) {
      const res = await zrFetch<{ parcelId?: string; trackingNumber?: string; newStateName?: string }>(
        `/api/v1/parcels/${encodeURIComponent(parcelId)}/state`,
        { method: "POST", body: payload, priority: "critical" }
      );
      return {
        ok: true,
        trackingNumber: res?.trackingNumber ? String(res.trackingNumber).trim() : undefined,
        newStateName: res?.newStateName,
      };
    }
    throw err;
  }
}

export async function shipZrOrders(
  orders: CheckoutOrder[],
  inputs: ZrShipInput[],
  validateImmediately: boolean
): Promise<ZrShipResult[]> {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    throw new Error("ZR Express non configuré (X-Tenant ou X-Api-Key manquant).");
  }

  const results: ZrShipResult[] = [];

  for (const input of inputs) {
    const order = orders.find(o => o.id === input.orderId);
    if (!order) {
      results.push({ orderId: input.orderId, ok: false, error: "Commande introuvable" });
      continue;
    }

    const wantReady = input.validateImmediately ?? validateImmediately;
    const existingShipment = state.shipments[order.id];
    if (existingShipment && (existingShipment.parcelId || existingShipment.tracking)) {
      if (existingShipment.readyToShip) {
        results.push({
          orderId: order.id,
          ok: true,
          parcelId: existingShipment.parcelId,
          tracking: existingShipment.tracking,
          readyToShip: true,
        });
        continue;
      }
      if (wantReady) {
        try {
          const validated = await validateZrOrder(order.id);
          results.push({
            orderId: order.id,
            ok: true,
            parcelId: validated.parcelId,
            tracking: validated.tracking,
            readyToShip: true,
          });
        } catch (err: unknown) {
          results.push({
            orderId: order.id,
            ok: false,
            error: err instanceof Error ? err.message : "Validation ZR Express échouée",
          });
        }
        continue;
      }
    }

    try {
      const loc = normalizeOrderLocation(order.wilaya, order.commune || "");
      const wid = loc.wilayaId || wilayaIdFromName(order.wilaya, order.commune || "");
      if (!wid) {
        results.push({
          orderId: order.id,
          ok: false,
          error: `Wilaya non reconnue: "${order.wilaya}"`,
        });
        continue;
      }

      const locations = await getZrLocations(wid);
      const cityTerritoryId = locations.cityTerritoryId;
      const wilayaLabel = WILAYA_FRENCH_NAMES[wid] || order.wilaya;
      if (!cityTerritoryId) {
        results.push({
          orderId: order.id,
          ok: false,
          error: `Territoire ZR Express introuvable pour la wilaya ${wid} (${wilayaLabel})`,
        });
        continue;
      }

      const mode: "home" | "office" =
        input.deliveryMode || (order.delivery === "office" ? "office" : "home");
      const deliveryType = mode === "office" ? "pickup-point" : "home";

      if (deliveryType === "home" && !locations.hasHomeDelivery) {
        results.push({
          orderId: order.id,
          ok: false,
          error: `La wilaya ${wid} (${wilayaLabel}) n'est pas couverte à domicile par ZR Express.`,
        });
        continue;
      }

      let chosenHub: ZrDeskOption | undefined;
      if (deliveryType === "pickup-point") {
        const wantedHubId = (input.hubId || input.stopdeskCode || "").trim();
        chosenHub =
          locations.stopdesks.find(s => s.id === wantedHubId) || locations.stopdesks[0];
        if (!chosenHub) {
          results.push({
            orderId: order.id,
            ok: false,
            error: `Aucun point relais (Hub) ZR Express disponible pour la wilaya ${wid} (${wilayaLabel}).`,
          });
          continue;
        }
      }

      let matchedCommune = locations.communes.find(c => c.id === input.districtTerritoryId);
      if (!matchedCommune && input.commune) {
        matchedCommune = locations.communes.find(c => c.id === input.commune);
      }
      if (!matchedCommune && locations.communes.length > 0) {
        const rawCommune = (input.commune || loc.commune || order.commune || "").trim();
        const bestName = matchEcomCommune(
          wid,
          rawCommune,
          locations.communes.map(c => c.commune)
        );
        matchedCommune =
          locations.communes.find(c => c.commune === bestName) || locations.communes[0];
      }

      const districtTerritoryId =
        deliveryType === "pickup-point"
          ? chosenHub?.districtTerritoryId || matchedCommune?.id
          : matchedCommune?.id;

      if (deliveryType === "home" && !districtTerritoryId) {
        results.push({
          orderId: order.id,
          ok: false,
          error: `Commune ZR Express introuvable pour la wilaya ${wid} (${wilayaLabel}).`,
        });
        continue;
      }

      const sanitizeZrText = (raw: string, maxLen: number, fallback: string) => {
        const cleaned = raw
          .replace(/\|+/g, " · ")
          .replace(/[\r\n\t]+/g, " ")
          .replace(/\s{2,}/g, " ")
          .trim()
          .slice(0, maxLen)
          .trim();
        return cleaned.length >= 2 ? cleaned : fallback;
      };

      const intlPhone = formatZrInternationalPhone(order.phone);
      const amount = Math.max(
        0,
        Math.min(150_000, Math.round(Number(input.montant ?? order.total ?? 0)))
      );

      const orderedProducts = [
        {
          ...(input.zrProductId ? { productId: input.zrProductId } : {}),
          ...(input.zrProductId && input.zrProductSku ? { ProductSku: input.zrProductSku } : {}),
          productName: sanitizeZrText(
            input.zrProductName ||
              [order.product, order.color, order.size].filter(Boolean).join(" — "),
            120,
            "Produit Miss Sensuelle"
          ),
          unitPrice: Math.max(0, Math.round(amount / Math.max(1, order.quantity || 1))),
          quantity: Math.max(1, Math.round(Number(order.quantity || 1))),
          stockType: input.zrProductId ? input.stockType || "local" : "none",
        },
      ];

      const description = sanitizeZrText(
        [
          order.product,
          order.color,
          order.size,
          `x${order.quantity || 1}`,
          input.remarque || order.note,
        ]
          .filter(Boolean)
          .join(" - "),
        250,
        "Commande Miss Sensuelle"
      );

      const rawCustomerName = (order.customer || "").trim();
      const safeCustomerName =
        rawCustomerName.length >= 2
          ? rawCustomerName.slice(0, 100)
          : rawCustomerName
            ? `Client ${rawCustomerName}`.slice(0, 100)
            : "Client Miss Sensuelle";

      const body: Record<string, unknown> = {
        customer: {
          customerId: randomUUID(),
          name: safeCustomerName,
          phone: {
            number1: intlPhone,
          },
        },
        orderedProducts,
        deliveryType,
        description,
        amount,
        externalId: order.id,
      };

      if (deliveryType === "pickup-point" && chosenHub) {
        body.hubId = chosenHub.id;
      } else {
        body.deliveryAddress = {
          cityTerritoryId,
          districtTerritoryId,
          street: (order.address || order.commune || wilayaLabel || "Algérie").slice(0, 180),
          city: wilayaLabel,
          district: matchedCommune?.commune || loc.commune || order.commune || "",
          postalCode:
            matchedCommune?.postalCode ||
            locations.wilayaPostalCode ||
            `${String(wid).padStart(2, "0")}000`,
          country: "algeria",
        };
      }

      const created = await zrFetch<{ id?: string; parcelId?: string; trackingNumber?: string }>(
        "/api/v1/parcels",
        {
          method: "POST",
          body,
          priority: "critical",
        }
      );

      const parcelId = String(created?.id || created?.parcelId || "").trim();
      if (!parcelId) {
        results.push({
          orderId: order.id,
          ok: false,
          error: "ZR Express n'a pas retourné d'identifiant de colis (id)",
        });
        continue;
      }

      let trackingNumber = created?.trackingNumber
        ? String(created.trackingNumber).trim()
        : "";
      const wantReady = input.validateImmediately ?? validateImmediately;
      let readyToShip = false;

      if (wantReady) {
        try {
          const valRes = await transitionParcelToReady(parcelId);
          if (valRes.ok) readyToShip = true;
          if (valRes.trackingNumber) trackingNumber = valRes.trackingNumber;
        } catch (err) {
          console.warn("[ZR Express] validation immédiate échouée:", err);
        }
      }

      if (!trackingNumber) {
        try {
          const detail = await zrFetch<RawZrParcelNode>(
            `/api/v1/parcels/${encodeURIComponent(parcelId)}`,
            { method: "GET", priority: "critical" }
          );
          if (detail?.trackingNumber) {
            trackingNumber = String(detail.trackingNumber).trim();
          }
        } catch {}
      }

      const finalTracking = trackingNumber || parcelId;
      const nowIso = new Date().toISOString();
      state.shipments[order.id] = {
        parcelId,
        tracking: finalTracking,
        at: nowIso,
        readyToShip,
      };
      state.trackingSnapshots[finalTracking] = mergeTrackingSnapshot(
        state.trackingSnapshots[finalTracking],
        {
          tracking: finalTracking,
          date_creation: nowIso,
          situation: readyToShip ? "Prêt à expédier" : "En préparation",
          etat_logistique: readyToShip ? "pret_a_expedier" : "commande_recue",
          encaisser: false,
          recouvert: false,
          historique: [
            {
              date: nowIso,
              ville: WILAYA_FRENCH_NAMES[wid] || order.wilaya || "",
              situation: readyToShip ? "Prêt à expédier" : "Commande reçue",
              commentaire: readyToShip ? "Colis validé ZR Express" : "Colis créé sur ZR Express",
            },
          ],
        }
      );

      results.push({
        orderId: order.id,
        ok: true,
        parcelId,
        tracking: finalTracking,
        readyToShip,
      });
    } catch (err: unknown) {
      results.push({
        orderId: order.id,
        ok: false,
        error: err instanceof Error ? err.message : "Erreur ZR Express",
      });
    }
  }

  persistState();
  return results;
}

const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveZrParcelByLookup(candidates: string[]): Promise<{
  parcelId: string;
  trackingNumber?: string;
} | null> {
  const cleanCandidates = Array.from(new Set(candidates.map(c => c.trim()).filter(Boolean)));
  if (cleanCandidates.length === 0) return null;

  for (const candidate of cleanCandidates) {
    if (!UUID_LIKE_RE.test(candidate)) continue;
    try {
      const looked = await zrFetch<RawZrParcelNode>(
        `/api/v1/parcels/${encodeURIComponent(candidate)}`,
        { method: "GET", priority: "critical" }
      );
      if (looked?.id) {
        return {
          parcelId: String(looked.id).trim(),
          trackingNumber: looked.trackingNumber ? String(looked.trackingNumber).trim() : undefined,
        };
      }
    } catch {}
  }

  const candidateSet = new Set(cleanCandidates.map(c => c.toUpperCase()));
  let useOrderBy = true;
  for (let page = 1; page <= 10; page++) {
    let searchRes: { items?: RawZrParcelNode[]; hasNext?: boolean };
    try {
      searchRes = await zrFetch<{ items?: RawZrParcelNode[]; hasNext?: boolean }>(
        "/api/v1/parcels/search",
        {
          method: "POST",
          body: useOrderBy
            ? { pageNumber: page, pageSize: 100, orderBy: ["updatedAt desc"] }
            : { pageNumber: page, pageSize: 100 },
          priority: "critical",
        }
      );
    } catch (err) {
      if (useOrderBy && err instanceof ZrApiError && err.status === 400) {
        useOrderBy = false;
        searchRes = await zrFetch<{ items?: RawZrParcelNode[]; hasNext?: boolean }>(
          "/api/v1/parcels/search",
          {
            method: "POST",
            body: { pageNumber: page, pageSize: 100 },
            priority: "critical",
          }
        );
      } else {
        break;
      }
    }

    const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
    for (const node of items) {
      const id = String(node.id || "").trim();
      const trk = String(node.trackingNumber || "").trim();
      const ext = String(node.externalId || "").trim();
      if (
        (id && candidateSet.has(id.toUpperCase())) ||
        (trk && candidateSet.has(trk.toUpperCase())) ||
        (ext && candidateSet.has(ext.toUpperCase()))
      ) {
        if (id) {
          return { parcelId: id, trackingNumber: trk || undefined };
        }
      }
    }
    if (searchRes?.hasNext !== true || items.length < 100) break;
  }

  return null;
}

export async function validateZrOrder(orderIdOrTracking: string) {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    throw new Error("ZR Express non configuré");
  }

  let matchedOrderId = orderIdOrTracking;
  let shipment = state.shipments[orderIdOrTracking];
  if (!shipment) {
    const entry = Object.entries(state.shipments).find(
      ([, sh]) => sh.tracking === orderIdOrTracking || sh.parcelId === orderIdOrTracking
    );
    if (entry) {
      matchedOrderId = entry[0];
      shipment = entry[1];
    }
  }

  let parcelId = (shipment?.parcelId || "").trim();
  let trackingNumber = (shipment?.tracking || orderIdOrTracking).trim();

  if (!parcelId || !UUID_LIKE_RE.test(parcelId)) {
    const resolved = await resolveZrParcelByLookup([
      parcelId,
      trackingNumber,
      matchedOrderId,
      orderIdOrTracking,
    ]);
    if (resolved?.parcelId) {
      parcelId = resolved.parcelId;
      if (resolved.trackingNumber) trackingNumber = resolved.trackingNumber;
    }
  }

  if (!parcelId) {
    throw new Error("Identifiant parcelId ZR Express introuvable pour ce colis");
  }

  const res = await transitionParcelToReady(parcelId);
  if (!res.ok) {
    throw new Error("État Prêt à expédier introuvable dans le workflow ZR Express");
  }

  const finalTracking = res.trackingNumber || trackingNumber || parcelId;
  if (shipment) {
    state.shipments[matchedOrderId] = {
      ...shipment,
      parcelId,
      tracking: finalTracking,
      readyToShip: true,
    };
  }
  const nowIso = new Date().toISOString();
  state.trackingSnapshots[finalTracking] = mergeTrackingSnapshot(
    state.trackingSnapshots[finalTracking],
    {
      tracking: finalTracking,
      date_creation: nowIso,
      situation: "Prêt à expédier",
      etat_logistique: "pret_a_expedier",
      encaisser: false,
      recouvert: false,
    }
  );
  persistState();

  return {
    ok: true,
    parcelId,
    tracking: finalTracking,
    newStateName: res.newStateName || "pret_a_expedier",
  };
}

function mapZrStateLabel(rawStateName: string, rawSituationName: string, isReturn: boolean): {
  statut: string;
  statutCode: string;
  delivered: boolean;
  returned: boolean;
  encaisser: boolean;
  recouvert: boolean;
} {
  const combined = `${rawStateName} ${rawSituationName}`.trim();
  const norm = normalizeLatin(combined).replace(/_/g, " ");

  const isRet =
    Boolean(isReturn) ||
    isCarrierStatusTextReturned(combined) ||
    /(?:^|[\s_/|,&()-])return(?:ed|s)?(?:$|[\s_/|,&()-])/.test(norm);

  const hasPaidOrSettledSlug =
    /(?:^|[\s_-])(?:paid|settled)(?:$|[\s_-])/.test(norm) &&
    !/(?:non|not|pas|un)[\s_-]*(?:paid|paye|settled|recouvr)/.test(norm);

  // Strict delivery check: NEVER match "en_cours_de_livraison", "sorti_en_livraison", "tentative de livraison", or "livreur"
  const isDeliv =
    !isRet && (isCarrierStatusTextDelivered(combined) || hasPaidOrSettledSlug);

  const hasNegatedSettlement =
    /(?:non|not|pas|un)[\s_-]*(?:recouvr|vers|vir|pay|paid|settled|encaiss)/.test(norm);

  const isRecov =
    !isRet &&
    !hasNegatedSettlement &&
    (norm.includes("recouvr") ||
      norm.includes("verse") ||
      norm.includes("vire") ||
      norm.includes("rembourse") ||
      /(?:^|[\s_-])(?:paye|payee|paid|settled)(?:$|[\s_-])/.test(norm));

  const isEncaisser =
    !isRet &&
    (isRecov ||
      (!hasNegatedSettlement &&
        isDeliv &&
        (norm.includes("encaiss") || norm.includes("collect"))));

  let statut = rawSituationName || rawStateName || "En cours";
  if (norm === "commande recu" || norm === "commande recue") statut = "En préparation";
  else if (norm.includes("pret a expedier") || norm.includes("ready")) statut = "Prêt à expédier";
  else if (norm.includes("en cours de livraison") || norm.includes("en livraison") || norm.includes("out for delivery"))
    statut = "En livraison";
  else if (isDeliv && !rawSituationName) statut = "Livré";
  else if (isRet && !rawSituationName) statut = "Retour";

  return {
    statut,
    statutCode: rawStateName || rawSituationName || "",
    delivered: isDeliv,
    returned: isRet,
    encaisser: isEncaisser,
    recouvert: isRecov,
  };
}

type RawZrHistoryEntry = {
  id?: string;
  createdAt?: string;
  occurredAt?: string;
  updatedAt?: string;
  newState?: string;
  newStateName?: string;
  stateName?: string;
  state?: { id?: string; name?: string; slug?: string };
  comment?: string;
  location?: { hubName?: string; hubCity?: string; hubDistrict?: string };
  situations?: Array<{ name?: string; slug?: string } | string>;
};

const ZR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildZrTrackingItem(
  trk: string,
  node: RawZrParcelNode,
  historyNodes?: RawZrHistoryEntry[]
): EcomTrackingInfo {
  const stateName = String(
    node.state?.name || node.state?.slug || node.state?.description || ""
  ).trim();
  const situationName = String(node.situation?.name || node.situation?.slug || "").trim();
  const isRetFlag = parseCarrierBoolean(node.isReturn);
  const mapped = mapZrStateLabel(stateName, situationName, isRetFlag);

  const sortedRawHistory = Array.isArray(historyNodes)
    ? [...historyNodes].sort((a, b) => {
        const ta = Date.parse(String(a?.occurredAt || a?.createdAt || a?.updatedAt || "")) || 0;
        const tb = Date.parse(String(b?.occurredAt || b?.createdAt || b?.updatedAt || "")) || 0;
        return tb - ta;
      })
    : [];

  const preliminaryLabels = sortedRawHistory.map(h => {
    const sitStr = (h.situations || [])
      .map(s => (typeof s === "string" ? s : s?.name || s?.slug || ""))
      .filter(Boolean)
      .join(", ");
    const stateLabel = [h.newStateName, h.state?.name, h.state?.slug, h.stateName]
      .find(v => typeof v === "string" && v.trim().length > 0 && !ZR_UUID_RE.test(v.trim()));
    const rawNewState =
      typeof h.newState === "string" && h.newState.trim().length > 0 && !ZR_UUID_RE.test(h.newState.trim())
        ? h.newState.trim()
        : "";
    return sitStr || stateLabel || rawNewState || "";
  });
  const hasExplicitDeliveryInHistory = preliminaryLabels.some(lbl =>
    isCarrierStatusTextDelivered(lbl)
  );

  const historique: EcomTrackingHistory[] = sortedRawHistory.map((h, index) => {
    const ville = [h.location?.hubCity, h.location?.hubDistrict, h.location?.hubName]
      .filter(Boolean)
      .join(" — ");
    const explicit = preliminaryLabels[index];
    const resolvedSituation =
      explicit ||
      (!hasExplicitDeliveryInHistory && index === 0
        ? mapped.delivered
          ? "Livré"
          : mapped.returned
            ? "Retour"
            : mapped.statut
        : "Suivi ZR Express");
    return {
      date: String(h.occurredAt || h.createdAt || h.updatedAt || ""),
      ville: ville || "",
      situation: String(resolvedSituation || mapped.statut),
      commentaire: h.comment || null,
    };
  });

  if (
    mapped.delivered &&
    !historique.some(h => h.date && isCarrierStatusTextDelivered(h.situation))
  ) {
    const explicitDeliveredAt = node.deliveredAt || node.stateChangedAt;
    if (explicitDeliveredAt && Number.isFinite(Date.parse(explicitDeliveredAt))) {
      historique.unshift({
        date: explicitDeliveredAt,
        ville: "",
        situation: "Livré",
        commentaire: null,
      });
    }
  }

  const lastEventAt =
    historique[0]?.date ||
    node.deliveredAt ||
    node.updatedAt ||
    node.createdAt ||
    new Date().toISOString();

  // Only expose encaisser / recouvert when ZR state is genuinely delivered (never on "ramassé"/in-transit)
  const collectedFlag =
    mapped.delivered &&
    !mapped.returned &&
    (mapped.encaisser || parseCarrierBoolean(node.isCollected) || parseCarrierBoolean(node.collected));
  const paidFlag =
    mapped.delivered && !mapped.returned && (mapped.recouvert || parseCarrierBoolean(node.isPaid));

  return {
    tracking: String(node.trackingNumber || trk || node.id || "").trim(),
    date_creation: lastEventAt,
    situation: mapped.delivered ? "Livré" : mapped.returned ? "Retour" : mapped.statut,
    etat_logistique: mapped.statutCode || mapped.statut,
    total: typeof node.amount === "number" ? node.amount : undefined,
    nom_complet: node.customer?.name || undefined,
    encaisser: collectedFlag,
    recouvert: paidFlag,
    historique,
  };
}

function needsZrDeliveredHistory(item?: EcomTrackingInfo): boolean {
  if (!item || !isCarrierTrackingDelivered(item)) return false;
  const hist = Array.isArray(item.historique) ? item.historique : [];
  return !hist.some(h => h?.date && isCarrierStatusTextDelivered(h.situation));
}

export async function getZrTrackingBatch(
  trackings: string[],
  forceRefresh = false
): Promise<Record<string, EcomTrackingInfo>> {
  await loadState();
  const cleanList = Array.from(new Set(trackings.map(t => t.trim()).filter(Boolean)));
  if (!cleanList.length || !state.tenantId || !state.apiKey) {
    const snapshotOnly: Record<string, EcomTrackingInfo> = {};
    for (const trk of cleanList) {
      if (state.trackingSnapshots[trk]) snapshotOnly[trk] = state.trackingSnapshots[trk];
    }
    return snapshotOnly;
  }

  const out: Record<string, EcomTrackingInfo> = {};
  const missing: string[] = [];
  const now = Date.now();

  for (const trk of cleanList) {
    const cached = trackingCache.get(trk);
    if (!forceRefresh && cached && now - cached.at < TRACKING_TTL_MS && !needsZrDeliveredHistory(cached.data)) {
      out[trk] = cached.data;
    } else {
      if (state.trackingSnapshots[trk]) {
        out[trk] = state.trackingSnapshots[trk];
      }
      missing.push(trk);
    }
  }

  if (!missing.length) return out;
  if (!forceRefresh && now < zrBackgroundCooldownUntil) return out;

  const missingSet = new Set(missing);
  const parcelIdByTracking = new Map<string, string>();
  const searchedNodeByTracking = new Map<string, RawZrParcelNode>();
  for (const sh of Object.values(state.shipments)) {
    if (sh.tracking && sh.parcelId) parcelIdByTracking.set(sh.tracking, sh.parcelId);
  }

  let dirty = false;

  // Bulk fetch via POST /api/v1/parcels/search (newest updated first if supported; up to 15 pages on forceRefresh / 8 pages in background)
  try {
    const priority: ZrPriority = forceRefresh ? "normal" : "background";
    const maxPages = forceRefresh ? 15 : 8;
    let useOrderBy = true;
    for (let page = 1; page <= maxPages; page++) {
      if (!forceRefresh && Date.now() < zrBackgroundCooldownUntil) break;
      let searchRes: { items?: RawZrParcelNode[]; hasNext?: boolean };
      try {
        searchRes = await zrFetch<{ items?: RawZrParcelNode[]; hasNext?: boolean }>(
          "/api/v1/parcels/search",
          {
            method: "POST",
            body: useOrderBy
              ? { pageNumber: page, pageSize: 100, orderBy: ["updatedAt desc"] }
              : { pageNumber: page, pageSize: 100 },
            priority,
          }
        );
      } catch (err) {
        if (useOrderBy && err instanceof ZrApiError && err.status === 400) {
          useOrderBy = false;
          searchRes = await zrFetch<{ items?: RawZrParcelNode[]; hasNext?: boolean }>(
            "/api/v1/parcels/search",
            {
              method: "POST",
              body: { pageNumber: page, pageSize: 100 },
              priority,
            }
          );
        } else {
          throw err;
        }
      }

      const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
      for (const node of items) {
        const keyTrk = String(node.trackingNumber || "").trim();
        const keyId = String(node.id || "").trim();
        const targetKey = missingSet.has(keyTrk)
          ? keyTrk
          : missingSet.has(keyId)
            ? keyId
            : "";
        if (targetKey) {
          if (keyId) parcelIdByTracking.set(targetKey, keyId);
          searchedNodeByTracking.set(targetKey, node);
          const item = buildZrTrackingItem(targetKey, node);
          const merged = mergeTrackingSnapshot(state.trackingSnapshots[targetKey], item);
          out[targetKey] = merged;
          trackingCache.set(targetKey, { data: merged, at: Date.now() });
          state.trackingSnapshots[targetKey] = merged;
          missingSet.delete(targetKey);
          dirty = true;
        }
      }

      if (missingSet.size === 0 || searchRes?.hasNext !== true || items.length < 100) {
        break;
      }
    }
  } catch {}

  // Sequential lookup for any requested trackings missed by paginated /parcels/search
  const missingTargets = Array.from(missingSet).slice(0, forceRefresh ? 60 : 25);
  for (const trk of missingTargets) {
    if (!forceRefresh && Date.now() < zrBackgroundCooldownUntil) break;
    try {
      const lookupId = parcelIdByTracking.get(trk) || trk;
      const node = await zrFetch<RawZrParcelNode>(
        `/api/v1/parcels/${encodeURIComponent(lookupId)}`,
        {
          method: "GET",
          priority: forceRefresh ? "normal" : "background",
        }
      );
      if (node) {
        searchedNodeByTracking.set(trk, node);
        if (node.id) parcelIdByTracking.set(trk, String(node.id));
        const item = buildZrTrackingItem(trk, node);
        const merged = mergeTrackingSnapshot(state.trackingSnapshots[trk], item);
        out[trk] = merged;
        trackingCache.set(trk, { data: merged, at: Date.now() });
        state.trackingSnapshots[trk] = merged;
        dirty = true;
      }
    } catch (err) {
      if (err instanceof ZrApiError && err.status === 429) break;
    }
  }

  // Enrich authentic timestamps from /state-history for delivered/returned or history-less parcels
  const historyCandidates = cleanList.filter(trk => {
    const pid = searchedNodeByTracking.get(trk)?.id || parcelIdByTracking.get(trk);
    if (!pid) return false;
    const current = out[trk] ?? state.trackingSnapshots[trk];
    if (!current) return false;
    return needsZrDeliveredHistory(current);
  });
  historyCandidates.sort((a, b) => {
    const da = out[a] && isCarrierStatusTextDelivered(out[a].situation) ? 1 : 0;
    const db = out[b] && isCarrierStatusTextDelivered(out[b].situation) ? 1 : 0;
    return db - da;
  });
  const historyTargets = historyCandidates.slice(0, forceRefresh ? 60 : 25);

  for (const trk of historyTargets) {
    if (!forceRefresh && Date.now() < zrBackgroundCooldownUntil) break;
    const pid = searchedNodeByTracking.get(trk)?.id || parcelIdByTracking.get(trk);
    if (!pid) continue;
    try {
      let node = searchedNodeByTracking.get(trk);
      if (!node) {
        node = await zrFetch<RawZrParcelNode>(
          `/api/v1/parcels/${encodeURIComponent(pid)}`,
          {
            method: "GET",
            priority: forceRefresh ? "normal" : "background",
          }
        );
      }
      if (!node) continue;

      let historyNodes: RawZrHistoryEntry[] | undefined;
      try {
        const hist = await zrFetch<RawZrHistoryEntry[] | { items?: RawZrHistoryEntry[] }>(
          `/api/v1/parcels/${encodeURIComponent(pid)}/state-history`,
          { method: "GET", priority: forceRefresh ? "normal" : "background" }
        );
        historyNodes = Array.isArray(hist) ? hist : Array.isArray(hist?.items) ? hist.items : [];
      } catch {}

      const item = buildZrTrackingItem(trk, node, historyNodes);
      const merged = mergeTrackingSnapshot(state.trackingSnapshots[trk], item);
      out[trk] = merged;
      trackingCache.set(trk, { data: merged, at: Date.now() });
      state.trackingSnapshots[trk] = merged;
      if (node.trackingNumber && node.trackingNumber !== trk) {
        for (const [ordId, sh] of Object.entries(state.shipments)) {
          if (sh.tracking === trk || sh.parcelId === node.id) {
            state.shipments[ordId] = {
              ...sh,
              parcelId: node.id || sh.parcelId,
              tracking: node.trackingNumber,
            };
          }
        }
      }
      dirty = true;
    } catch (err) {
      if (err instanceof ZrApiError && err.status === 429) break;
    }
  }

  if (dirty) persistState();
  return out;
}

export async function generateZrLabels(
  trackingNumbers: string[],
  mode: "multiple" | "individual" = "multiple"
): Promise<{
  ok: boolean;
  contentType: string;
  base64?: string;
  url?: string;
  error?: string;
}> {
  await loadState();
  if (!state.tenantId || !state.apiKey) {
    return { ok: false, contentType: "text/plain", error: "ZR Express non configuré" };
  }
  const clean = Array.from(new Set(trackingNumbers.map(t => t.trim()).filter(Boolean)));
  if (!clean.length) {
    return { ok: false, contentType: "text/plain", error: "Aucun tracking fourni" };
  }

  const endpoint =
    mode === "individual"
      ? "/api/v1/parcels/labels/individual"
      : "/api/v1/parcels/labels/multiple";
  const url = `${normalizeZrExpressBaseUrl(state.baseUrl)}${endpoint}`;
  const token = (state.bearerToken || state.apiKey).trim();

  await scheduleZrSlot("critical");
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-Tenant": state.tenantId,
      "X-Api-Key": state.apiKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/pdf, application/json",
    },
    body: JSON.stringify({ trackingNumbers: clean }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        contentType: "text/plain",
        error:
          "Autorisation Bearer requise par ZR Express pour générer les étiquettes PDF. Renseignez le champ Bearer Token dans ZR Express.",
      };
    }
    return {
      ok: false,
      contentType: "text/plain",
      error: errText || `Erreur HTTP ${res.status} lors de la génération des étiquettes`,
    };
  }

  const ct = res.headers.get("content-type") || "application/pdf";
  if (ct.includes("application/json")) {
    const json = (await res.json()) as {
      url?: string;
      pdfUrl?: string;
      file?: string;
      base64?: string;
      data?: string;
    };
    const b64 = json.base64 || json.file || json.data;
    const pdfUrl = json.url || json.pdfUrl;
    return {
      ok: Boolean(b64 || pdfUrl),
      contentType: "application/pdf",
      base64: b64,
      url: pdfUrl,
      error: !b64 && !pdfUrl ? "Réponse étiquette JSON vide" : undefined,
    };
  }

  const buf = Buffer.from(await res.arrayBuffer());
  return {
    ok: true,
    contentType: "application/pdf",
    base64: buf.toString("base64"),
  };
}

export async function recordZrWebhookStatus(payload: Record<string, unknown>): Promise<{
  ok: boolean;
  tracking?: string;
  orderId?: string;
  externalId?: string;
  statut?: string;
  isDelivered?: boolean;
  occurredAt?: string;
}> {
  await loadState();
  const dataObj = (
    payload.data && typeof payload.data === "object" ? payload.data : payload
  ) as Record<string, unknown>;

  const tracking = String(
    dataObj.trackingNumber || dataObj.tracking || payload.trackingNumber || ""
  ).trim();
  const externalId = String(dataObj.externalId || payload.externalId || "").trim();
  const parcelId = String(dataObj.parcelId || dataObj.id || payload.parcelId || "").trim();

  if (!tracking && !externalId) {
    return { ok: false };
  }

  let resolvedTracking = tracking;
  if (!resolvedTracking && externalId && state.shipments[externalId]) {
    resolvedTracking = state.shipments[externalId].tracking;
  }
  if (!resolvedTracking) resolvedTracking = parcelId || externalId;

  let resolvedOrderId = externalId;
  if (!resolvedOrderId && resolvedTracking) {
    const entry = Object.entries(state.shipments).find(
      ([, sh]) => sh.tracking === resolvedTracking || (parcelId && sh.parcelId === parcelId)
    );
    if (entry) resolvedOrderId = entry[0];
  }

  const stateObj = (dataObj.state && typeof dataObj.state === "object" ? dataObj.state : {}) as Record<
    string,
    unknown
  >;
  const sitObj = (
    dataObj.situation && typeof dataObj.situation === "object" ? dataObj.situation : {}
  ) as Record<string, unknown>;

  const stateName = String(
    stateObj.name || dataObj.newStateName || dataObj.newState || dataObj.state || ""
  ).trim();
  const situationName = String(
    sitObj.name || sitObj.slug || dataObj.situationName || ""
  ).trim();
  const isRet = parseCarrierBoolean(dataObj.isReturn ?? payload.isReturn);
  const occurredAt = String(
    payload.occurredAt || dataObj.occurredAt || new Date().toISOString()
  );

  const mapped = mapZrStateLabel(stateName, situationName, isRet);
  const prev = state.trackingSnapshots[resolvedTracking];
  const prevHist = prev?.historique || [];
  const nextEntry: EcomTrackingHistory = {
    date: occurredAt,
    ville: "",
    situation: mapped.delivered ? "Livré" : mapped.returned ? "Retour" : mapped.statut,
    commentaire: situationName || null,
  };
  const alreadyLogged = prevHist.some(
    h => h.date === nextEntry.date && h.situation === nextEntry.situation
  );
  const updated: EcomTrackingInfo = mergeTrackingSnapshot(prev, {
    tracking: resolvedTracking,
    date_creation: occurredAt,
    situation: nextEntry.situation,
    etat_logistique: mapped.statutCode || mapped.statut,
    encaisser: mapped.encaisser,
    recouvert: mapped.recouvert,
    historique: alreadyLogged ? prevHist : [nextEntry, ...prevHist],
  });

  state.trackingSnapshots[resolvedTracking] = updated;
  trackingCache.set(resolvedTracking, { data: updated, at: Date.now() });

  if (externalId && resolvedTracking) {
    state.shipments[externalId] = {
      parcelId: parcelId || state.shipments[externalId]?.parcelId || "",
      tracking: resolvedTracking,
      at: state.shipments[externalId]?.at || occurredAt,
      readyToShip:
        state.shipments[externalId]?.readyToShip ||
        mapped.statutCode.toLowerCase().includes("pret") ||
        mapped.delivered,
    };
  }

  persistState();
  return {
    ok: true,
    tracking: resolvedTracking,
    orderId: resolvedOrderId || undefined,
    externalId: externalId || undefined,
    statut: mapped.statut,
    isDelivered: mapped.delivered && !mapped.returned,
    occurredAt: updated.date_creation,
  };
}
