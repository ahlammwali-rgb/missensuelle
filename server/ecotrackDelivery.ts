import fs from "node:fs";
import path from "node:path";
import type { CheckoutOrder } from "../shared/checkout";
import {
  WILAYA_FRENCH_NAMES,
  matchEcomCommune,
  normalizeLatin,
  wilayaIdFromName,
  type ShippingRate,
} from "../shared/shipping";
import {
  isCarrierStatusTextDelivered,
  isCarrierStatusTextReturned,
  isCarrierTrackingDelivered,
  normCarrierText,
  parseCarrierBoolean,
} from "../shared/carrierStatus";
import { parseCarrierTimestamp } from "../shared/carrierHistory";
import { getCloudToken } from "./persistentStore";
import type { EcomTrackingHistory, EcomTrackingInfo } from "./ecomDelivery";

const CLOUD_URL =
  "https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/contents/ecotrack-state.json";
const LOCAL_DIR = path.resolve(process.cwd(), ".data");
const LOCAL_FILE = path.join(LOCAL_DIR, "ecotrack-state.json");
const CACHE_TTL = 60 * 60 * 1000;

export type EcoTrackShipment = {
  tracking: string;
  at: string;
  readyToShip?: boolean;
};

type EcoTrackState = {
  baseUrl: string;
  token: string;
  label?: string;
  shipments: Record<string, EcoTrackShipment>;
};

export class EcoTrackError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "EcoTrackError";
  }
}

let state: EcoTrackState = { baseUrl: "", token: "", label: "", shipments: {} };
let loadPromise: Promise<void> | null = null;

type RawEcoCommune = {
  nom?: string;
  name?: string;
  wilaya_id?: number | string;
  code_postal?: string;
  has_stop_desk?: number | boolean;
  is_active?: number | boolean;
};

type RawEcoDesk = {
  hub_id?: number;
  hub_name?: string;
  name?: string;
  nom?: string;
  code_wilaya?: number | string;
  wilaya_id?: number | string;
  wilaya?: string;
  commune?: string;
  adresse?: string;
  phone?: string | null;
  location?: {
    wilaya?: string;
    commune?: string;
    adresse?: string;
    phone?: string;
  };
};

export type EcoTrackDeskOption = {
  code: string;
  commune: string;
  label: string;
};

let wilayasCache: { at: number; items: Array<{ wilaya_id: number; wilaya_name: string }> } | null = null;
let feesCache: { at: number; rates: Record<string, ShippingRate> } | null = null;
let allCommunesCache: { at: number; items: RawEcoCommune[] } | null = null;
let allDesksCache: { at: number; myDesk?: RawEcoDesk | null; otherDesks: RawEcoDesk[] } | null = null;
let wilayasInFlight: Promise<Array<{ wilaya_id: number; wilaya_name: string }>> | null = null;
let feesInFlight: Promise<{ configured: boolean; rates: Record<string, ShippingRate> }> | null = null;
let allCommunesInFlight: Promise<RawEcoCommune[]> | null = null;
let allDesksInFlight: Promise<{ myDesk?: RawEcoDesk | null; otherDesks: RawEcoDesk[] }> | null = null;
const ecoTrackingBatchInFlight = new Map<string, Promise<Record<string, EcomTrackingInfo>>>();
const ECO_STATUS_TTL = 15 * 60 * 1000;
const ECO_TRACKING_TTL = 10 * 60 * 1000;
let ecoStatusCache: { at: number; credsKey: string; error: string | null } | null = null;
const ecoTrackingCache = new Map<string, { at: number; data: EcomTrackingInfo }>();
let ecoBackgroundCooldownUntil = 0;

const isTestEnv = () => Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
const githubHeaders = () => ({
  Authorization: `Bearer ${getCloudToken()}`,
  "User-Agent": "missensuelle-store",
  Accept: "application/vnd.github+json",
});

export function normalizeEcoTrackBaseUrl(raw: string): string {
  let cleaned = (raw || "").trim();
  if (!cleaned) return "";
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  cleaned = cleaned.replace(/\/+$/, "");
  cleaned = cleaned.replace(/\/api\/v1$/i, "");
  return cleaned.replace(/\/+$/, "");
}

async function fetchCloud(): Promise<{ state: Partial<EcoTrackState> | null; sha: string | null }> {
  try {
    const res = await fetch(CLOUD_URL, { headers: githubHeaders(), signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { state: null, sha: null };
    const json = (await res.json()) as { content?: string; sha?: string };
    let base64 = json.content;
    if (!base64 && json.sha) {
      const blobRes = await fetch(
        `https://api.github.com/repos/ahlammwali-rgb/missensuelle-db/git/blobs/${json.sha}`,
        { headers: githubHeaders(), signal: AbortSignal.timeout(12000) }
      );
      if (blobRes.ok) {
        const blobJson = (await blobRes.json()) as { content?: string };
        base64 = blobJson.content;
      }
    }
    if (!base64) return { state: null, sha: json.sha ?? null };
    const decoded = Buffer.from(base64.replace(/\n/g, ""), "base64").toString("utf8");
    return { state: JSON.parse(decoded) as Partial<EcoTrackState>, sha: json.sha ?? null };
  } catch {
    return { state: null, sha: null };
  }
}

function readLocal(): Partial<EcoTrackState> | null {
  try {
    return fs.existsSync(LOCAL_FILE)
      ? (JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8")) as Partial<EcoTrackState>)
      : null;
  } catch {
    return null;
  }
}

function mergeInto(source: Partial<EcoTrackState> | null) {
  if (!source) return;
  if (source.baseUrl && !state.baseUrl) state.baseUrl = source.baseUrl;
  if (source.token && !state.token) state.token = source.token;
  if (source.label && !state.label) state.label = source.label;
  state.shipments = { ...(source.shipments ?? {}), ...state.shipments };
}

async function loadState() {
  if (isTestEnv()) return;
  loadPromise ??= (async () => {
    mergeInto(readLocal());
    mergeInto((await fetchCloud()).state);
  })();
  await loadPromise;
}

async function saveState() {
  if (isTestEnv()) return;
  try {
    fs.mkdirSync(LOCAL_DIR, { recursive: true });
    fs.writeFileSync(LOCAL_FILE, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // Ignore local FS errors
  }
  try {
    const existing = await fetchCloud();
    const merged: EcoTrackState = {
      baseUrl: state.baseUrl,
      token: state.token,
      label: state.label,
      shipments: { ...(existing.state?.shipments ?? {}), ...state.shipments },
    };
    const body: Record<string, unknown> = {
      message: "Sync EcoTrack state",
      content: Buffer.from(JSON.stringify(merged, null, 2), "utf8").toString("base64"),
    };
    if (existing.sha) body.sha = existing.sha;
    await fetch(CLOUD_URL, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // Local copy already saved
  }
}

function clearCaches() {
  wilayasCache = null;
  feesCache = null;
  allCommunesCache = null;
  allDesksCache = null;
  ecoStatusCache = null;
  ecoBackgroundCooldownUntil = 0;
  ecoTrackingCache.clear();
}

async function credentials() {
  await loadState();
  const baseUrl = normalizeEcoTrackBaseUrl(process.env.ECOTRACK_BASE_URL?.trim() || state.baseUrl);
  const token = process.env.ECOTRACK_API_TOKEN?.trim() || state.token;
  return baseUrl && token ? { baseUrl, token } : null;
}

const sleepEco = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let ecoQueueTail: Promise<void> = Promise.resolve();
let lastEcoCallAt = 0;

type EcoPriority = "critical" | "normal" | "background";

function scheduleEcoSlot(priority: EcoPriority = "normal"): Promise<void> {
  const minGapMs = isTestEnv()
    ? 0
    : priority === "critical"
      ? 260
      : priority === "background"
        ? 650
        : 380;
  const slot = ecoQueueTail.then(async () => {
    if (minGapMs > 0) {
      const wait = lastEcoCallAt + minGapMs - Date.now();
      if (wait > 0) await sleepEco(wait);
    }
    lastEcoCallAt = Date.now();
  });
  ecoQueueTail = slot.catch(() => undefined);
  return slot;
}

async function ecoRequest<T>(
  endpoint: string,
  options: {
    method?: string;
    body?: unknown;
    query?: Record<string, string | number>;
    creds?: { baseUrl: string; token: string };
    priority?: EcoPriority;
  } = {}
): Promise<T> {
  const priority: EcoPriority = options.priority ?? "normal";
  if (priority === "background" && !isTestEnv() && Date.now() < ecoBackgroundCooldownUntil) {
    throw new EcoTrackError("Quota EcoTrack dépassé, pause automatique en cours", 429);
  }
  const creds = options.creds ?? (await credentials());
  if (!creds) throw new EcoTrackError("Identifiants EcoTrack non configurés", 400);
  const url = new URL(`${creds.baseUrl}${endpoint}`);
  for (const [k, v] of Object.entries(options.query ?? {})) {
    url.searchParams.set(k, String(v));
  }
  const maxAttempts = priority === "critical" ? 5 : priority === "background" ? 2 : 3;
  let lastError: EcoTrackError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (priority === "background" && !isTestEnv() && Date.now() < ecoBackgroundCooldownUntil) {
      throw new EcoTrackError("Quota EcoTrack dépassé, pause automatique en cours", 429);
    }
    await scheduleEcoSlot(priority);
    let res: Response;
    try {
      res = await fetch(url, {
        method: options.method ?? "GET",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new EcoTrackError("Plateforme EcoTrack injoignable, vérifiez l'URL ou réessayez.", 502);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) {
      return json as T;
    }

    const obj = (json && typeof json === "object" ? json : null) as {
      message?: string;
      errors?: Record<string, string[]>;
    } | null;
    const firstValidationErr = obj?.errors
      ? Object.values(obj.errors).flat().find(Boolean)
      : undefined;
    const msg =
      res.status === 401
        ? "Token EcoTrack invalide ou expiré"
        : res.status === 429
          ? "Quota DHD/EcoTrack saturé — synchronisations en pause 60s, réessayez dans un instant"
          : firstValidationErr || obj?.message || `Erreur EcoTrack (${res.status})`;
    lastError = new EcoTrackError(msg, res.status);

    if (res.status === 429) {
      const retryAfterSec = Number(res.headers.get("retry-after") || "0");
      const cooldownMs =
        retryAfterSec > 0 && retryAfterSec <= 120
          ? retryAfterSec * 1000
          : 60_000;
      ecoBackgroundCooldownUntil = Math.max(ecoBackgroundCooldownUntil, Date.now() + cooldownMs);

      if (attempt < maxAttempts) {
        const backoffMs = isTestEnv()
          ? 15 * attempt
          : retryAfterSec > 0 && retryAfterSec <= 12
            ? retryAfterSec * 1000
            : priority === "critical"
              ? Math.min(12_000, 2000 * attempt)
              : attempt === 1
                ? 2000
                : 4000;
        await sleepEco(backoffMs);
        continue;
      }
    }
    throw lastError;
  }

  throw lastError ?? new EcoTrackError("Quota EcoTrack dépassé, patientez un instant", 429);
}

async function validateToken(creds: { baseUrl: string; token: string }) {
  try {
    const resp = await ecoRequest<{ success?: boolean; message?: string }>(
      "/api/v1/validate/token",
      { creds, query: { api_token: creds.token } }
    );
    if (resp && (resp.success === true || String(resp.message || "").includes("VALID"))) {
      return true;
    }
  } catch (err) {
    if (err instanceof EcoTrackError && err.status === 401) {
      throw err;
    }
  }
  // Fallback test: try /api/v1/get/wilayas with Bearer token if validate/token shape differs
  const w = await ecoRequest<unknown>("/api/v1/get/wilayas", { creds });
  if (Array.isArray(w) || (w && typeof w === "object")) return true;
  throw new EcoTrackError("Token EcoTrack refusé par la plateforme.", 401);
}

export async function getEcoTrackStatus() {
  await loadState();
  const creds = await credentials();
  if (!creds) {
    return { configured: false as const, shipments: state.shipments };
  }
  const tokenPreview = `${creds.token.slice(0, 4)}…${creds.token.slice(-4)}`;
  const credsKey = `${creds.baseUrl}:${creds.token}`;
  if (ecoStatusCache && ecoStatusCache.credsKey === credsKey && Date.now() - ecoStatusCache.at < ECO_STATUS_TTL) {
    return {
      configured: true as const,
      connected: ecoStatusCache.error === null,
      baseUrl: creds.baseUrl,
      label: state.label || creds.baseUrl.replace(/^https?:\/\//, ""),
      tokenPreview,
      error: ecoStatusCache.error,
      shipments: state.shipments,
    };
  }
  try {
    await validateToken(creds);
    ecoStatusCache = { at: Date.now(), credsKey, error: null };
    return {
      configured: true as const,
      connected: true as const,
      baseUrl: creds.baseUrl,
      label: state.label || creds.baseUrl.replace(/^https?:\/\//, ""),
      tokenPreview,
      error: null,
      shipments: state.shipments,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erreur de connexion EcoTrack";
    ecoStatusCache = { at: Date.now(), credsKey, error: message };
    return {
      configured: true as const,
      connected: false as const,
      baseUrl: creds.baseUrl,
      label: state.label || creds.baseUrl.replace(/^https?:\/\//, ""),
      tokenPreview,
      error: message,
      shipments: state.shipments,
    };
  }
}

export async function saveEcoTrackCredentials(baseUrlRaw: string, tokenRaw: string, labelRaw?: string) {
  const baseUrl = normalizeEcoTrackBaseUrl(baseUrlRaw);
  const token = (tokenRaw || "").trim();
  if (!baseUrl || !token) {
    throw new EcoTrackError("L'URL EcoTrack et le Token Bearer sont obligatoires.");
  }
  await validateToken({ baseUrl, token });
  await loadState();
  state.baseUrl = baseUrl;
  state.token = token;
  state.label = (labelRaw || "").trim() || baseUrl.replace(/^https?:\/\//, "");
  clearCaches();
  ecoStatusCache = { at: Date.now(), credsKey: `${baseUrl}:${token}`, error: null };
  await saveState();
  return {
    ok: true,
    baseUrl: state.baseUrl,
    label: state.label,
  };
}

export async function clearEcoTrackCredentials() {
  await loadState();
  state.baseUrl = "";
  state.token = "";
  state.label = "";
  clearCaches();
  await saveState();
  return { cleared: true };
}

export async function getEcoTrackFees(): Promise<{
  configured: boolean;
  rates: Record<string, ShippingRate>;
}> {
  if (isTestEnv()) return { configured: false, rates: {} };
  if (feesCache && Date.now() - feesCache.at < CACHE_TTL) {
    return { configured: true, rates: feesCache.rates };
  }
  if (feesInFlight) return feesInFlight;

  const task = (async () => {
    const creds = await credentials();
    if (!creds) return { configured: false, rates: {} };
    try {
      const data = await ecoRequest<{
        livraison?: Array<{ wilaya_id: number | string; tarif: number | string; tarif_stopdesk: number | string }>;
      }>("/api/v1/get/fees", { creds });
      const rates: Record<string, ShippingRate> = {};
      for (const row of data.livraison ?? []) {
        const wid = Number(row.wilaya_id);
        if (wid > 0) {
          rates[String(wid)] = {
            domicile: Number(row.tarif) || 0,
            stopdesk: Number(row.tarif_stopdesk) || 0,
          };
        }
      }
      feesCache = { at: Date.now(), rates };
      return { configured: true, rates };
    } catch {
      return { configured: true, rates: feesCache?.rates ?? {} };
    }
  })().finally(() => {
    feesInFlight = null;
  });

  feesInFlight = task;
  return task;
}

async function getActiveWilayas(): Promise<Array<{ wilaya_id: number; wilaya_name: string }>> {
  if (wilayasCache && Date.now() - wilayasCache.at < CACHE_TTL) {
    return wilayasCache.items;
  }
  if (wilayasInFlight) return wilayasInFlight;

  const task = (async () => {
    try {
      const data = await ecoRequest<
        Array<{ wilaya_id: number; wilaya_name: string }> | Record<string, { wilaya_id: number; wilaya_name: string }>
      >("/api/v1/get/wilayas");
      const arr = Array.isArray(data) ? data : Object.values(data || {});
      if (arr.length > 0) {
        wilayasCache = { at: Date.now(), items: arr };
      }
      return arr;
    } catch {
      return wilayasCache?.items ?? [];
    }
  })().finally(() => {
    wilayasInFlight = null;
  });

  wilayasInFlight = task;
  return task;
}

async function getAllCommunes(): Promise<RawEcoCommune[]> {
  if (allCommunesCache && Date.now() - allCommunesCache.at < CACHE_TTL) {
    return allCommunesCache.items;
  }
  if (allCommunesInFlight) return allCommunesInFlight;

  const task = (async () => {
    try {
      const raw = await ecoRequest<RawEcoCommune[] | Record<string, RawEcoCommune>>("/api/v1/get/communes");
      const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
      if (arr.length > 0) {
        allCommunesCache = { at: Date.now(), items: arr };
      }
      return arr;
    } catch {
      return allCommunesCache?.items ?? [];
    }
  })().finally(() => {
    allCommunesInFlight = null;
  });

  allCommunesInFlight = task;
  return task;
}

async function getAllDesks() {
  if (allDesksCache && Date.now() - allDesksCache.at < CACHE_TTL) {
    return allDesksCache;
  }
  if (allDesksInFlight) return allDesksInFlight;

  const task = (async () => {
    try {
      const raw = await ecoRequest<
        | {
            my_desk?: RawEcoDesk | null;
            other_desks?: RawEcoDesk[] | Record<string, RawEcoDesk>;
          }
        | RawEcoDesk[]
      >("/api/v1/get/desks");
      const myDesk = !Array.isArray(raw) ? raw?.my_desk ?? null : null;
      const rawOther = Array.isArray(raw) ? raw : raw?.other_desks ?? [];
      const otherDesks = Array.isArray(rawOther) ? rawOther : Object.values(rawOther || {});
      if (myDesk || otherDesks.length > 0) {
        allDesksCache = { at: Date.now(), myDesk, otherDesks };
      }
      return { myDesk, otherDesks };
    } catch {
      return allDesksCache ?? { myDesk: null, otherDesks: [] };
    }
  })().finally(() => {
    allDesksInFlight = null;
  });

  allDesksInFlight = task;
  return task;
}

export async function getEcoTrackLocations(wilayaId: number): Promise<{
  communes: string[];
  desks: EcoTrackDeskOption[];
  activeWilaya: boolean;
}> {
  const [wilayas, allCommunes, desksData] = await Promise.all([
    getActiveWilayas(),
    getAllCommunes(),
    getAllDesks(),
  ]);

  let filteredCommunes = allCommunes.filter(
    c => Number(c.wilaya_id) === wilayaId && (c.is_active === undefined || Number(c.is_active) === 1)
  );
  if (filteredCommunes.length === 0 && allCommunes.length > 0) {
    // Only query per-wilaya when the global list loaded cleanly yet lacks that wilaya
    const perWilaya = await ecoRequest<RawEcoCommune[] | Record<string, RawEcoCommune>>(
      "/api/v1/get/communes",
      { query: { wilaya_id: wilayaId } }
    ).catch(() => []);
    const arr = Array.isArray(perWilaya) ? perWilaya : Object.values(perWilaya || {});
    filteredCommunes = arr.filter(
      c => (c.wilaya_id === undefined || Number(c.wilaya_id) === wilayaId) &&
        (c.is_active === undefined || Number(c.is_active) === 1)
    );
  }

  const communes = Array.from(
    new Set(
      filteredCommunes
        .map(c => String(c.nom || c.name || "").trim())
        .filter(Boolean)
    )
  );

  // Collect Stop Desk bureaux from /get/desks AND from communes with has_stop_desk === 1
  const desks: EcoTrackDeskOption[] = [];
  const seenDeskCommunes = new Set<string>();
  const targetWilayaNorm = normalizeLatin(WILAYA_FRENCH_NAMES[wilayaId] || "");

  if (desksData.myDesk?.location) {
    const locWilayaNorm = normalizeLatin(desksData.myDesk.location.wilaya || "");
    if (locWilayaNorm && targetWilayaNorm && locWilayaNorm === targetWilayaNorm) {
      const c = String(desksData.myDesk.location.commune || WILAYA_FRENCH_NAMES[wilayaId] || "").trim();
      if (c && !seenDeskCommunes.has(normalizeLatin(c))) {
        seenDeskCommunes.add(normalizeLatin(c));
        desks.push({
          code: c,
          commune: c,
          label: `${desksData.myDesk.hub_name || "Station"} — ${c}`,
        });
      }
    }
  }

  for (const d of desksData.otherDesks) {
    const wid = Number(d.code_wilaya ?? d.wilaya_id ?? 0);
    const matchesWid = wid > 0 ? wid === wilayaId : normalizeLatin(d.wilaya || "") === targetWilayaNorm;
    if (!matchesWid) continue;
    const c = String(d.commune || d.wilaya || WILAYA_FRENCH_NAMES[wilayaId] || "").trim();
    if (!c || seenDeskCommunes.has(normalizeLatin(c))) continue;
    seenDeskCommunes.add(normalizeLatin(c));
    desks.push({
      code: c,
      commune: c,
      label: `${d.name || d.nom || "Station"} — ${c}${d.adresse ? ` (${d.adresse})` : ""}`,
    });
  }

  for (const c of filteredCommunes) {
    if (Number(c.has_stop_desk) === 1) {
      const nom = String(c.nom || c.name || "").trim();
      if (nom && !seenDeskCommunes.has(normalizeLatin(nom))) {
        seenDeskCommunes.add(normalizeLatin(nom));
        desks.push({
          code: nom,
          commune: nom,
          label: `Stop Desk — ${nom}`,
        });
      }
    }
  }

  const activeWilaya =
    wilayas.length === 0 || wilayas.some(w => Number(w.wilaya_id) === wilayaId);

  return { communes, desks, activeWilaya };
}

export async function getEcoTrackProducts() {
  const data = await ecoRequest<{
    products?: Array<{
      reference?: string;
      title?: string;
      is_active?: number;
      stock_disponible?: number;
    }>;
  }>("/api/v1/get/products/list").catch(() => ({ products: [] }));
  return (data.products ?? []).filter(p => p && (p.is_active === undefined || Number(p.is_active) === 1));
}

export type EcoTrackShipInput = {
  orderId: string;
  wilayaId?: number;
  stopdesk: boolean;
  commune?: string;
  deskCommune?: string;
  refArticle?: string;
};

export type EcoTrackShipResult = {
  orderId: string;
  ok: boolean;
  tracking?: string;
  error?: string;
  readyToShip?: boolean;
};

function normalizeAlgerianPhone(raw: string): string {
  let digits = (raw || "").replace(/\D/g, "");
  if (digits.startsWith("00213")) digits = digits.slice(5);
  else if (digits.startsWith("213") && digits.length >= 11) digits = digits.slice(3);
  if (/^[567]\d{8}$/.test(digits)) digits = `0${digits}`;
  return digits.slice(0, 15) || raw.trim().slice(0, 20);
}

export async function shipEcoTrackOrders(
  orders: CheckoutOrder[],
  inputs: EcoTrackShipInput[],
  validateImmediately: boolean
): Promise<EcoTrackShipResult[]> {
  await loadState();
  const results: EcoTrackShipResult[] = [];
  let mutated = false;
  const byId = new Map(orders.map(o => [o.id, o]));
  const [feesData] = await Promise.all([
    getEcoTrackFees().catch(() => ({ configured: false, rates: {} as Record<string, ShippingRate> })),
    getActiveWilayas().catch(() => []),
    getAllCommunes().catch(() => []),
    getAllDesks().catch(() => ({ myDesk: null, otherDesks: [] })),
  ]);

  for (const input of inputs) {
    const order = byId.get(input.orderId);
    if (!order) {
      results.push({ orderId: input.orderId, ok: false, error: "Commande introuvable" });
      continue;
    }

    const existing = state.shipments[order.id];
    if (existing) {
      if (validateImmediately && !existing.readyToShip) {
        try {
          await validateEcoTrackOrder(existing.tracking, { save: false });
          existing.readyToShip = true;
          mutated = true;
          results.push({
            orderId: order.id,
            ok: true,
            tracking: existing.tracking,
            readyToShip: true,
          });
          continue;
        } catch (err) {
          results.push({
            orderId: order.id,
            ok: false,
            error: err instanceof Error ? err.message : "Validation échouée",
          });
          continue;
        }
      }
      results.push({
        orderId: order.id,
        ok: false,
        error: `Déjà envoyée sur EcoTrack (${existing.tracking})`,
      });
      continue;
    }

    const wilayaId = input.wilayaId || wilayaIdFromName(order.wilaya, order.commune);
    if (!wilayaId) {
      results.push({
        orderId: order.id,
        ok: false,
        error: `Wilaya non reconnue : ${order.wilaya || "Vide"} (Sélectionnez une wilaya)`,
      });
      continue;
    }

    let loc: Awaited<ReturnType<typeof getEcoTrackLocations>>;
    try {
      loc = await getEcoTrackLocations(wilayaId);
    } catch {
      loc = { communes: [], desks: [], activeWilaya: true };
    }

    if (!loc.activeWilaya) {
      results.push({
        orderId: order.id,
        ok: false,
        error: `La wilaya ${wilayaId} (${WILAYA_FRENCH_NAMES[wilayaId]}) n'est pas activée sur votre compte EcoTrack`,
      });
      continue;
    }

    const wilayaFee = feesData.rates[String(wilayaId)];
    if (input.stopdesk && wilayaFee && wilayaFee.stopdesk === 0 && loc.desks.length === 0) {
      results.push({
        orderId: order.id,
        ok: false,
        error: `Aucun bureau Stop Desk actif dans la wilaya ${wilayaId} (${WILAYA_FRENCH_NAMES[wilayaId]}). Passez en mode Domicile.`,
      });
      continue;
    }

    // Resolve Commune cleanly so EcoTrack NEVER blocks on invalid commune / Stop Desk
    let resolvedCommune = "";
    if (input.stopdesk) {
      const explicitDesk = (input.deskCommune || "").trim();
      if (explicitDesk) {
        resolvedCommune = explicitDesk;
      } else if (loc.desks.length > 0) {
        const deskNames = loc.desks.map(d => d.commune);
        resolvedCommune =
          matchEcomCommune(wilayaId, order.commune, deskNames) || loc.desks[0].commune;
      } else if (loc.communes.length > 0) {
        resolvedCommune =
          matchEcomCommune(wilayaId, order.commune, loc.communes) || loc.communes[0];
      } else {
        resolvedCommune = WILAYA_FRENCH_NAMES[wilayaId] || order.commune || order.wilaya;
      }
    } else {
      const candidate = (input.commune || order.commune || "").trim();
      if (loc.communes.length > 0) {
        resolvedCommune = matchEcomCommune(wilayaId, candidate, loc.communes) || loc.communes[0];
      } else {
        resolvedCommune = candidate || WILAYA_FRENCH_NAMES[wilayaId] || order.wilaya;
      }
    }

    // Ensure commune matches exact casing of /get/communes if available
    if (loc.communes.length > 0) {
      const exactNorm = normalizeLatin(resolvedCommune);
      const canonical = loc.communes.find(c => normalizeLatin(c) === exactNorm);
      if (canonical) resolvedCommune = canonical;
    }

    const baseName = order.product.replace(/\s*×\s*\d+$/, "").trim();
    const articleText = [baseName, order.color, order.size]
      .filter(Boolean)
      .join(" - ")
      .slice(0, 255);
    const hasRef = Boolean(input.refArticle?.trim());

    const payload: Record<string, unknown> = {
      reference: order.id.slice(0, 40),
      nom_client: (order.customer || "Cliente").slice(0, 60),
      telephone: normalizeAlgerianPhone(order.phone),
      adresse: (order.address || resolvedCommune || WILAYA_FRENCH_NAMES[wilayaId] || "Algérie").slice(0, 180),
      code_postal: "",
      commune: resolvedCommune,
      code_wilaya: String(wilayaId),
      montant: String(Math.max(0, Math.round(order.total))),
      remarque: [order.note, `${order.color || ""} ${order.size || ""}`.trim()]
        .filter(Boolean)
        .join(" | ")
        .slice(0, 255),
      produit: hasRef ? input.refArticle!.trim() : articleText || "Produit",
      stock: hasRef ? 1 : 0,
      quantite: String(Math.max(1, order.quantity || 1)),
      type: "1",
      stop_desk: input.stopdesk ? 1 : 0,
    };

    try {
      const resp = await ecoRequest<{
        success?: boolean;
        tracking?: string;
        message?: string;
      }>("/api/v1/create/order", {
        method: "POST",
        body: payload,
        priority: "critical",
      });

      if (resp && resp.success === false) {
        results.push({
          orderId: order.id,
          ok: false,
          error: resp.message || "Refusé par EcoTrack",
        });
        continue;
      }

      const tracking = String(resp?.tracking || "").trim();
      if (!tracking) {
        results.push({
          orderId: order.id,
          ok: false,
          error: resp?.message || "Aucun code tracking retourné par EcoTrack",
        });
        continue;
      }

      let ready = false;
      if (validateImmediately) {
        try {
          await validateEcoTrackOrder(tracking, { save: false });
          ready = true;
        } catch {
          ready = false;
        }
      }

      state.shipments[order.id] = {
        tracking,
        at: new Date().toISOString(),
        readyToShip: ready,
      };
      mutated = true;
      results.push({ orderId: order.id, ok: true, tracking, readyToShip: ready });
    } catch (err) {
      results.push({
        orderId: order.id,
        ok: false,
        error: err instanceof Error ? err.message : "Erreur d'envoi EcoTrack",
      });
    }
  }

  if (mutated || results.some(r => r.ok)) {
    await saveState();
  }
  return results;
}

export async function validateEcoTrackOrder(
  tracking: string,
  options?: { save?: boolean }
) {
  await loadState();
  const creds = await credentials();
  if (!creds) throw new EcoTrackError("EcoTrack non configuré");
  const resp = await ecoRequest<{ success?: boolean; message?: string }>(
    "/api/v1/valid/order",
    {
      method: "POST",
      creds,
      query: { tracking },
      body: { tracking },
      priority: "critical",
    }
  );
  for (const [orderId, sh] of Object.entries(state.shipments)) {
    if (sh.tracking === tracking) {
      state.shipments[orderId] = { ...sh, readyToShip: true };
    }
  }
  if (options?.save !== false) {
    await saveState();
  }
  return resp;
}

const ECOTRACK_STATUS_LABELS: Record<string, string> = {
  prete_a_expedier: "Prêt à expédier",
  pret_a_expedier: "Prêt à expédier",
  en_preparation: "En préparation",
  order_information_received_by_carrier: "En préparation",
  expedie: "Expédié",
  accepted_by_carrier: "Pris en charge (Hub)",
  vers_hub: "En transit vers Hub",
  en_hub: "Au Hub",
  au_bureau: "Au Bureau (Stop Desk)",
  vers_wilaya: "En transit vers Wilaya",
  en_livraison: "En cours de livraison",
  sorti_en_livraison: "En cours de livraison",
  dispatched_to_driver: "En cours de livraison",
  tentative_echouee: "Tentative échouée",
  attempt_delivery: "Tentative de livraison",
  ne_repond_pas: "Ne répond pas",
  reporte: "Reporté",
  suspendu: "Suspendu",
  livre: "Livrée",
  livree: "Livrée",
  livred: "Livrée",
  delivered: "Livrée",
  livre_non_encaisse: "Livrée (Non encaissée)",
  livree_non_encaissee: "Livrée (Non encaissée)",
  livre_encaisse: "Livrée & Encaissée",
  livree_encaissee: "Livrée & Encaissée",
  encaisse: "Encaissée",
  encaissee: "Encaissée",
  encaisse_non_paye: "Livrée & Encaissée",
  encaisse_paye: "Livrée & Encaissée (Payée)",
  paye: "Payé",
  paye_et_archive: "Livrée & Payée",
  retour_en_cours: "Retour en cours",
  retour_en_traitement: "Retour en traitement",
  retour_chez_livreur: "Retour chez livreur",
  retour_recu: "Retour reçu",
  retourne: "Retourné",
  retour_client: "Retourné",
  retour_hub: "Retour au Hub",
  retour_expediteur: "Retourné expéditeur",
  annule: "Annulée",
  annulee: "Annulée",
  refuse: "Refusé",
  refusee: "Refusé",
};

function formatEcoStatusLabel(raw?: string): string {
  const key = normCarrierText(raw).replace(/[\s-]+/g, "_");
  return ECOTRACK_STATUS_LABELS[key] || raw || "En suivi";
}

type RawEcoEvent = {
  reason?: string;
  details?: string;
  description?: string;
  comment?: string;
  commentaire?: string;
  station?: string;
  location?: string;
  wilaya?: string;
  commune?: string;
  hub?: string;
  driver?: string;
  date?: string;
  time?: string;
  heure?: string;
  date_heure?: string;
  datetime?: string;
  created_at?: string;
  updated_at?: string;
  status?: string;
  raw_status?: string;
  status_label?: string;
  situation?: string;
  etat?: string;
};

type RawEcoTrackingNode = {
  tracking?: string;
  tracking_number?: string;
  code?: string;
  status?: string | boolean;
  global_status?: string;
  status_label?: string;
  situation?: string;
  etat?: string;
  raw_status?: string;
  order_id?: string;
  livred_at?: string | null;
  delivered_at?: string | null;
  encaisse?: boolean | number;
  encaisser?: boolean | number;
  recouvrement?: boolean | number;
  date_creation?: string;
  created_at?: string;
  OrderInfo?: RawEcoTrackingNode;
  order?: RawEcoTrackingNode;
  parcel?: RawEcoTrackingNode;
  activity?: RawEcoEvent[];
  activities?: RawEcoEvent[];
  history?: RawEcoEvent[];
  historique?: RawEcoEvent[];
  events?: RawEcoEvent[];
};

function firstNonEmptyStr(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

function resolveEcoEventDate(ev: RawEcoEvent): string {
  return firstNonEmptyStr(
    ev.date_heure,
    ev.datetime,
    [ev.date, ev.time || ev.heure].filter(Boolean).join(" "),
    ev.created_at,
    ev.updated_at
  );
}

function collectEcoEvents(rawNode: RawEcoTrackingNode, info: RawEcoTrackingNode): RawEcoEvent[] {
  const candidates = [
    info.activity,
    rawNode.activity,
    info.history,
    rawNode.history,
    info.historique,
    rawNode.historique,
    info.activities,
    rawNode.activities,
    info.events,
    rawNode.events,
  ];
  const rawList = candidates.find(arr => Array.isArray(arr) && arr.length > 0) ?? [];
  if (rawList.length <= 1) return rawList.filter(Boolean);

  return [...rawList]
    .filter(Boolean)
    .map((ev, index) => ({
      ev,
      index,
      ts: parseCarrierTimestamp(resolveEcoEventDate(ev)),
    }))
    .sort((a, b) => {
      if (a.ts !== null && b.ts !== null && a.ts !== b.ts) {
        return a.ts - b.ts;
      }
      return a.index - b.index;
    })
    .map(entry => entry.ev);
}

function inferStatusFromEcoEvent(ev?: RawEcoEvent): string {
  if (!ev) return "";
  const evStatus = firstNonEmptyStr(ev.status, ev.raw_status, ev.situation, ev.etat);
  const evReason = firstNonEmptyStr(ev.reason, ev.details, ev.description, ev.status_label);
  const evReasonNorm = normCarrierText(evReason);
  const evStatusNorm = normCarrierText(evStatus).replace(/[\s-]+/g, "_");
  const isAttemptEvent =
    evStatusNorm === "attempt_delivery" || evStatusNorm === "tentative_echouee";

  if ((isAttemptEvent || !evStatusNorm) && evReasonNorm) {
    if (/repond|injoignable|joignable|nrp/.test(evReasonNorm)) {
      return "ne_repond_pas";
    }
    if (/report|reprogramm/.test(evReasonNorm)) {
      return "reporte";
    }
    if (/refus|annul|echec|echou|retour/.test(evReasonNorm)) {
      return "refuse";
    }
    if (/tentative|absent|ferme|incomplet|introuvable|adresse|faux[\s_]+numero/.test(evReasonNorm)) {
      return evStatus || "attempt_delivery";
    }
    // Strict delivery token check only (never match "livreur" or "tentative de livraison")
    if (!isAttemptEvent && isCarrierStatusTextDelivered(evReason)) {
      return "livree";
    }
  }
  return evStatus || evReason;
}

const LATE_TRANSIT_STATUS_RE =
  /(?:^|[\s_-])(?:ne_repond_pas|reporte|en_livraison|sorti_en_livraison|dispatched_to_driver|au_bureau)(?:$|[\s_-])/;
const EARLY_STATUS_RE =
  /(?:^|[\s_-])(?:prete?_a_expedier|en_preparation|order_information|expedie|accepted_by_carrier|vers_hub|en_hub|vers_wilaya|attempt_delivery|suspendu|en_suivi)(?:$|[\s_-])/;

function isTerminalOrLateEcoStatus(raw?: string): boolean {
  if (!raw) return false;
  const slug = normCarrierText(raw).replace(/[\s-]+/g, "_");
  return (
    isCarrierStatusTextDelivered(raw) ||
    isCarrierStatusTextReturned(raw) ||
    LATE_TRANSIT_STATUS_RE.test(slug)
  );
}

function hasValidDeliveredDate(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  const norm = normCarrierText(trimmed);
  if (
    !trimmed ||
    norm === "0" ||
    norm === "false" ||
    norm === "non" ||
    norm === "no" ||
    norm === "null" ||
    norm === "undefined" ||
    norm === "-" ||
    /^0{4}[-/]0{2}[-/]0{2}/.test(trimmed)
  ) {
    return false;
  }
  return parseCarrierTimestamp(trimmed) !== null || /\d{4}[-/]\d{2}[-/]\d{2}/.test(trimmed);
}

export function buildEcoTrackingItem(trk: string, rawNode: RawEcoTrackingNode): EcomTrackingInfo {
  const info = rawNode.OrderInfo ?? rawNode.order ?? rawNode.parcel ?? rawNode;
  const events = collectEcoEvents(rawNode, info);
  const latestEvent = events.length > 0 ? events[events.length - 1] : undefined;

  let rawStatus = firstNonEmptyStr(
    info.status,
    info.global_status,
    info.raw_status,
    info.situation,
    info.etat,
    info.status_label,
    rawNode.status,
    rawNode.global_status,
    rawNode.raw_status,
    rawNode.situation,
    rawNode.etat,
    rawNode.status_label
  );

  const eventDerivedStatus = inferStatusFromEcoEvent(latestEvent);
  if (!rawStatus && eventDerivedStatus) {
    rawStatus = eventDerivedStatus;
  } else if (rawStatus && eventDerivedStatus) {
    const rawNormSlug = normCarrierText(rawStatus).replace(/[\s-]+/g, "_");
    if (EARLY_STATUS_RE.test(rawNormSlug) && isTerminalOrLateEcoStatus(eventDerivedStatus)) {
      rawStatus = eventDerivedStatus;
    }
  }

  const sit = formatEcoStatusLabel(rawStatus);
  const rawNorm = normCarrierText(rawStatus);
  const sitNorm = normCarrierText(sit);

  const isReturned =
    isCarrierStatusTextReturned(rawStatus) ||
    isCarrierStatusTextReturned(sit);

  const deliveredAtStr = firstNonEmptyStr(
    info.livred_at,
    info.delivered_at,
    rawNode.livred_at,
    rawNode.delivered_at
  );
  const hasDeliveredDate = hasValidDeliveredDate(deliveredAtStr);

  const isDelivered =
    !isReturned &&
    (hasDeliveredDate ||
      isCarrierStatusTextDelivered(rawStatus) ||
      isCarrierStatusTextDelivered(sit));

  const isExplicitNonEncaisse = rawNorm.includes("non_encaisse") || sitNorm.includes("non encaisse");
  const isCashCollected =
    isDelivered &&
    !isExplicitNonEncaisse &&
    (parseCarrierBoolean(info.encaisse) ||
      parseCarrierBoolean(info.encaisser) ||
      parseCarrierBoolean(rawNode.encaisse) ||
      parseCarrierBoolean(rawNode.encaisser) ||
      rawNorm.includes("encaisse") ||
      rawNorm.includes("paye") ||
      rawNorm.includes("recouvr") ||
      rawStatus === "delivered" ||
      rawStatus === "livre" ||
      rawStatus === "livree" ||
      rawStatus === "livred");

  const mappedHistory: EcomTrackingHistory[] = events.map(a => {
    const evLabel = a.status ? formatEcoStatusLabel(a.status) : "";
    const evStatusNorm = normCarrierText(a.status).replace(/[\s-]+/g, "_");
    const reasonText = firstNonEmptyStr(a.reason);
    const sitText =
      evStatusNorm === "attempt_delivery" && reasonText
        ? `Tentative — ${reasonText}`
        : firstNonEmptyStr(a.status_label, reasonText, a.raw_status, evLabel, a.situation, a.etat) || sit;
    return {
      date: resolveEcoEventDate(a),
      ville: firstNonEmptyStr(a.station, a.location, a.wilaya, a.commune, a.hub),
      situation: sitText,
      commentaire:
        firstNonEmptyStr(
          a.details,
          a.description,
          a.comment,
          a.commentaire,
          evStatusNorm !== "attempt_delivery" ? reasonText : ""
        ) || (a.driver ? `Livreur : ${a.driver}` : undefined),
    };
  });

  if (
    isDelivered &&
    hasDeliveredDate &&
    !mappedHistory.some(h => isCarrierStatusTextDelivered(h.situation) && parseCarrierTimestamp(h.date) !== null)
  ) {
    mappedHistory.push({
      date: deliveredAtStr,
      ville: firstNonEmptyStr(
        (info as RawEcoEvent).commune,
        (info as RawEcoEvent).wilaya,
        (rawNode as RawEcoEvent).commune
      ),
      situation: "Livré",
      commentaire: "Livraison confirmée (DHD/EcoTrack)",
    });
  }

  return {
    tracking: trk,
    date_creation: firstNonEmptyStr(info.date_creation, info.created_at, rawNode.date_creation, rawNode.created_at) || undefined,
    situation: sit,
    etat_logistique: rawStatus || sit,
    encaisser: isCashCollected,
    recouvert:
      isCashCollected &&
      !rawNorm.includes("non_paye") &&
      (parseCarrierBoolean(info.recouvrement) ||
        parseCarrierBoolean(rawNode.recouvrement) ||
        rawNorm.includes("encaisse_paye") ||
        rawNorm.includes("paye_et_archive") ||
        rawStatus === "paye"),
    historique: mappedHistory,
  };
}

function isPureEcoEventArray(rows: unknown[]): boolean {
  if (rows.length === 0) return false;
  const first = rows[0];
  if (!first || typeof first !== "object") return false;
  const obj = first as Record<string, unknown>;
  if (obj.tracking || obj.tracking_number || obj.code) return false;
  return Boolean(obj.date || obj.created_at || obj.status || obj.reason || obj.station || obj.location);
}

function extractEcoEntries(
  resp: unknown,
  expectedTrackings: string[]
): Array<[string, RawEcoTrackingNode]> {
  const entries: Array<[string, RawEcoTrackingNode]> = [];
  if (!resp || typeof resp !== "object") return entries;
  const root = resp as Record<string, unknown>;
  const rootData = root.data && typeof root.data === "object" && !Array.isArray(root.data)
    ? (root.data as Record<string, unknown>)
    : null;
  const inner =
    rootData && Array.isArray(rootData.data)
      ? rootData.data
      : rootData && Array.isArray(rootData.orders)
        ? rootData.orders
        : Array.isArray(root.orders)
          ? root.orders
          : root.data !== undefined
            ? root.data
            : resp;

  if (Array.isArray(inner)) {
    if (expectedTrackings.length === 1 && isPureEcoEventArray(inner)) {
      entries.push([
        expectedTrackings[0],
        {
          tracking: expectedTrackings[0],
          activity: inner as RawEcoEvent[],
        },
      ]);
      return entries;
    }
    for (const row of inner) {
      if (!row || typeof row !== "object") continue;
      const node = row as RawEcoTrackingNode;
      const trk = firstNonEmptyStr(
        node.tracking,
        node.tracking_number,
        node.code,
        node.OrderInfo?.tracking,
        node.order?.tracking
      );
      if (trk) entries.push([trk, node]);
    }
    return entries;
  }

  if (inner && typeof inner === "object") {
    const obj = inner as RawEcoTrackingNode & Record<string, unknown>;
    const directTrk = firstNonEmptyStr(
      obj.tracking,
      obj.tracking_number,
      obj.code,
      obj.OrderInfo?.tracking,
      obj.OrderInfo?.tracking_number,
      obj.order?.tracking,
      obj.parcel?.tracking
    );
    const hasTrackingPayload = Boolean(
      typeof obj.status === "string" ||
        obj.situation ||
        obj.etat ||
        obj.OrderInfo ||
        obj.order ||
        obj.parcel ||
        obj.activity ||
        obj.activities ||
        obj.history ||
        obj.historique ||
        obj.events
    );
    if (directTrk && hasTrackingPayload) {
      entries.push([directTrk, obj]);
      return entries;
    }
    if (expectedTrackings.length === 1 && hasTrackingPayload) {
      entries.push([expectedTrackings[0], obj]);
      return entries;
    }
    for (const [key, val] of Object.entries(obj)) {
      if (!val || typeof val !== "object" || Array.isArray(val) || key === "success" || key === "message") {
        continue;
      }
      const node = val as RawEcoTrackingNode;
      const trk = firstNonEmptyStr(
        node.tracking,
        node.tracking_number,
        node.OrderInfo?.tracking,
        !/^\d+$/.test(key) ? key : ""
      );
      if (trk) {
        entries.push([trk, node]);
      }
    }
  }
  return entries;
}

function mergeEcoTrackingItems(
  base: EcomTrackingInfo | undefined,
  detail: EcomTrackingInfo
): EcomTrackingInfo {
  if (!base) return detail;
  const baseHist = Array.isArray(base.historique) ? base.historique : [];
  const detailHist = Array.isArray(detail.historique) ? detail.historique : [];
  const pickedHist = detailHist.length >= baseHist.length ? detailHist : baseHist;

  const baseSit = base.situation || "";
  const detailSit = detail.situation || "";
  const detailHasConcreteSit = Boolean(detailSit && detailSit !== "En suivi" && detailSit !== "1");
  const baseHasConcreteSit = Boolean(baseSit && baseSit !== "En suivi" && baseSit !== "1");

  const useDetailSit =
    detailHasConcreteSit &&
    (!baseHasConcreteSit ||
      isCarrierTrackingDelivered(detail) ||
      isCarrierStatusTextReturned(detail.situation) ||
      normCarrierText(detail.etat_logistique) !== normCarrierText(base.etat_logistique));

  const detailContradictsDelivery =
    useDetailSit &&
    !isCarrierTrackingDelivered(detail) &&
    !isCarrierStatusTextDelivered(detail.situation) &&
    !isCarrierStatusTextDelivered(detail.etat_logistique);

  const encaisser = detailContradictsDelivery
    ? Boolean(detail.encaisser)
    : Boolean(detail.encaisser || base.encaisser);
  const recouvert = detailContradictsDelivery
    ? Boolean(detail.recouvert)
    : Boolean(detail.recouvert || base.recouvert);

  return {
    ...base,
    ...detail,
    tracking: base.tracking || detail.tracking,
    date_creation: detail.date_creation || base.date_creation,
    situation: useDetailSit ? detail.situation : base.situation || detail.situation,
    etat_logistique: useDetailSit
      ? detail.etat_logistique
      : base.etat_logistique || detail.etat_logistique,
    encaisser,
    recouvert,
    historique: pickedHist,
  };
}

export async function getEcoTrackTrackingBatch(
  trackings: string[],
  options?: { forceRefresh?: boolean }
): Promise<Record<string, EcomTrackingInfo>> {
  const unique = Array.from(new Set(trackings.map(t => t.trim()).filter(Boolean)));
  if (!unique.length) return {};
  const forceRefresh = Boolean(options?.forceRefresh);
  const flightKey = `${forceRefresh ? "1" : "0"}:${unique.slice().sort().join(",")}`;
  const existingFlight = ecoTrackingBatchInFlight.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = runEcoTrackTrackingBatch(unique, forceRefresh).finally(() => {
    ecoTrackingBatchInFlight.delete(flightKey);
  });
  ecoTrackingBatchInFlight.set(flightKey, task);
  return task;
}

async function runEcoTrackTrackingBatch(
  unique: string[],
  forceRefresh: boolean
): Promise<Record<string, EcomTrackingInfo>> {
  const result: Record<string, EcomTrackingInfo> = {};
  const now = Date.now();
  const creds = await credentials();
  if (!creds) return result;

  if (forceRefresh) {
    ecoStatusCache = null;
    ecoBackgroundCooldownUntil = 0;
  } else if (!isTestEnv() && Date.now() < ecoBackgroundCooldownUntil) {
    for (const trk of unique) {
      const cached = ecoTrackingCache.get(trk.toLowerCase());
      if (cached) result[trk] = cached.data;
    }
    return result;
  }

  const reqPriority: EcoPriority = forceRefresh ? "normal" : "background";

  const canonicalByLower = new Map<string, string>();
  for (const t of unique) {
    canonicalByLower.set(t.toLowerCase(), t);
  }

  const toFetch: string[] = [];
  for (const trk of unique) {
    const cached = forceRefresh ? undefined : ecoTrackingCache.get(trk.toLowerCase());
    const missingDeliveredDate =
      cached &&
      isCarrierTrackingDelivered(cached.data) &&
      !(cached.data.historique || []).some(
        h => isCarrierStatusTextDelivered(h.situation) && parseCarrierTimestamp(h.date) !== null
      );
    if (cached && now - cached.at < ECO_TRACKING_TTL && !missingDeliveredDate) {
      result[trk] = cached.data;
    } else {
      if (cached) result[trk] = cached.data;
      toFetch.push(trk);
    }
  }
  if (!toFetch.length) return result;

  const storeEntries = (pairs: Array<[string, RawEcoTrackingNode]>, mergeExisting: boolean) => {
    for (const [rawTrk, node] of pairs) {
      const lower = rawTrk.trim().toLowerCase();
      const targetKey = canonicalByLower.get(lower) || rawTrk.trim();
      if (!targetKey) continue;
      const incoming = buildEcoTrackingItem(targetKey, node);
      const existing = result[targetKey] ?? ecoTrackingCache.get(lower)?.data;
      const item = mergeExisting ? mergeEcoTrackingItems(existing, incoming) : incoming;
      ecoTrackingCache.set(lower, { at: Date.now(), data: item });
      if (canonicalByLower.has(lower)) {
        result[targetKey] = item;
      }
    }
  };

  // 1) Primary fast paginated fetch: /api/v1/get/orders?page=N
  let lastPageDetected = 0;
  let ordersApiErrored = false;
  const visitedPages = new Set<number>();
  const fetchOrdersPage = async (page: number) => {
    if (visitedPages.has(page) || ordersApiErrored) return false;
    visitedPages.add(page);
    try {
      const resp = await ecoRequest<{
        data?: unknown;
        last_page?: number;
        next_page_url?: string | null;
      }>("/api/v1/get/orders", {
        creds,
        priority: reqPriority,
        query: {
          api_token: creds.token,
          page,
        },
      });
      const pairs = extractEcoEntries(resp, []);
      if (pairs.length === 0) return false;
      storeEntries(pairs, false);
      const lp = Number(resp?.last_page || 0);
      if (lp > lastPageDetected) lastPageDetected = lp;
      if ((lp > 0 && page >= lp) || resp?.next_page_url === null) {
        return false;
      }
      return true;
    } catch {
      ordersApiErrored = true;
      return false;
    }
  };

  const maxFrontPages = forceRefresh ? 8 : 5;
  for (let page = 1; page <= maxFrontPages; page++) {
    if (toFetch.every(t => Boolean(result[t])) || ordersApiErrored) break;
    const hasMore = await fetchOrdersPage(page);
    if (!hasMore) break;
  }

  // If the account has > maxFrontPages and some requested trackings are still missing,
  // scan recent tail pages sequentially so DHD's per-minute quota is never blasted.
  if (!ordersApiErrored && lastPageDetected > maxFrontPages && toFetch.some(t => !result[t])) {
    const tailWindow = forceRefresh ? 8 : 4;
    const tailStop = Math.max(maxFrontPages + 1, lastPageDetected - tailWindow);
    for (let page = lastPageDetected; page >= tailStop; page--) {
      if (toFetch.every(t => Boolean(result[t])) || ordersApiErrored) break;
      await fetchOrdersPage(page);
    }

    if (!ordersApiErrored && tailStop > maxFrontPages + 1 && toFetch.some(t => !result[t])) {
      const midEnd = Math.min(tailStop - 1, forceRefresh ? 24 : 12);
      for (let page = maxFrontPages + 1; page <= midEnd; page++) {
        if (toFetch.every(t => Boolean(result[t])) || ordersApiErrored) break;
        const hasMore = await fetchOrdersPage(page);
        if (!hasMore) break;
      }
    }
  }

  // 2) Enrich missing trackings OR delivered parcels lacking a valid delivery scan timestamp via /api/v1/get/tracking/info
  // Never run per-parcel enrichment storms if /get/orders already hit 429/error.
  if (!ordersApiErrored) {
    const missingFromOrders = toFetch.filter(t => !result[t]);
    const cappedMissing = forceRefresh ? missingFromOrders : missingFromOrders.slice(0, 12);
    const emptyHistoryDelivered = toFetch.filter(t => {
      const item = result[t];
      if (!item) return false;
      const hist = Array.isArray(item.historique) ? item.historique : [];
      if (isCarrierTrackingDelivered(item)) {
        return !hist.some(h => isCarrierStatusTextDelivered(h.situation) && parseCarrierTimestamp(h.date) !== null);
      }
      return forceRefresh && hist.length === 0;
    });
    const cappedHistoryEnrich = forceRefresh
      ? emptyHistoryDelivered
      : emptyHistoryDelivered.slice(0, 15);
    const toEnrich = Array.from(new Set([...cappedMissing, ...cappedHistoryEnrich]));

    for (const trk of toEnrich) {
      if (!isTestEnv() && reqPriority === "background" && Date.now() < ecoBackgroundCooldownUntil) {
        break;
      }
      try {
        const resp = await ecoRequest<unknown>("/api/v1/get/tracking/info", {
          creds,
          priority: reqPriority,
          query: {
            api_token: creds.token,
            tracking: trk,
          },
        });
        storeEntries(extractEcoEntries(resp, [trk]), true);
      } catch (err) {
        if (err instanceof EcoTrackError && err.status === 429) {
          break;
        }
      }
    }
  }

  return result;
}

export async function recordEcoTrackWebhookStatus(payload: Record<string, unknown>): Promise<{
  ok: boolean;
  tracking?: string;
  orderId?: string;
  situation?: string;
  isDelivered?: boolean;
  occurredAt?: string;
}> {
  await loadState();
  const dataObj =
    payload.data && typeof payload.data === "object"
      ? (payload.data as Record<string, unknown>)
      : payload.order && typeof payload.order === "object"
        ? (payload.order as Record<string, unknown>)
        : payload;
  const tracking = String(
    dataObj.tracking ||
      dataObj.tracking_number ||
      dataObj.code ||
      payload.tracking ||
      payload.tracking_number ||
      ""
  ).trim();
  if (!tracking) return { ok: false };

  const rawStatus = String(
    dataObj.status ||
      dataObj.new_status ||
      dataObj.etat ||
      dataObj.situation ||
      payload.status ||
      payload.event ||
      ""
  ).trim();
  const item = buildEcoTrackingItem(tracking, {
    tracking,
    status: rawStatus || "en_livraison",
    status_label: String(dataObj.status_label || ""),
    activity: Array.isArray(dataObj.activity) ? (dataObj.activity as RawEcoTrackingNode["activity"]) : undefined,
  });
  ecoTrackingCache.set(tracking, { at: Date.now(), data: item });

  const matchedEntry = Object.entries(state.shipments).find(
    ([, sh]) => sh.tracking.trim().toLowerCase() === tracking.toLowerCase()
  );
  const isDelivered = isCarrierTrackingDelivered(item);

  return {
    ok: true,
    tracking,
    orderId: matchedEntry?.[0],
    situation: item.situation,
    isDelivered,
    occurredAt: item.date_creation,
  };
}
