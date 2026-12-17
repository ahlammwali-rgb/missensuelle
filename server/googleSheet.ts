import fs from "node:fs";
import path from "node:path";
import type { CheckoutOrder } from "../shared/checkout";
import { normalizeOrderLocation } from "../shared/shipping";
import { getDb } from "./db";
import { getCloudToken } from "./persistentStore";

export type GoogleSheetConfig = {
  url: string;
  webhookUrl?: string;
  autoSync?: boolean;
  lastSyncAt?: string;
  lastError?: string | null;
};

const DEFAULT_SHEET_URL =
  "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit?usp=sharing";

const SHEET_CONFIG_PATH = path.join(process.cwd(), ".data", "google-sheet-config.json");
let sheetConfigLoaded = false;

let sheetConfig: GoogleSheetConfig = {
  url: DEFAULT_SHEET_URL,
  webhookUrl: "",
  autoSync: true,
  lastSyncAt: undefined,
  lastError: null,
};

function loadSheetConfigOnce() {
  if (sheetConfigLoaded) return;
  sheetConfigLoaded = true;
  try {
    if (!fs.existsSync(SHEET_CONFIG_PATH)) return;
    const raw = fs.readFileSync(SHEET_CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<GoogleSheetConfig> | null;
    if (parsed && typeof parsed === "object") {
      sheetConfig = {
        ...sheetConfig,
        ...(typeof parsed.url === "string" && parsed.url.trim() ? { url: parsed.url.trim() } : {}),
        ...(typeof parsed.webhookUrl === "string" ? { webhookUrl: parsed.webhookUrl } : {}),
        ...(typeof parsed.autoSync === "boolean" ? { autoSync: parsed.autoSync } : {}),
        ...(typeof parsed.lastSyncAt === "string" ? { lastSyncAt: parsed.lastSyncAt } : {}),
        ...(parsed.lastError !== undefined ? { lastError: parsed.lastError } : {}),
      };
    }
  } catch {}
}

function persistSheetConfig() {
  try {
    const dir = path.dirname(SHEET_CONFIG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SHEET_CONFIG_PATH, JSON.stringify(sheetConfig, null, 2), "utf8");
  } catch {}
}

export function getStoredSheetConfig(): GoogleSheetConfig {
  loadSheetConfigOnce();
  return { ...sheetConfig };
}

export function setStoredSheetConfig(newConfig: Partial<GoogleSheetConfig>) {
  loadSheetConfigOnce();
  if (newConfig.url && newConfig.url !== sheetConfig.url) {
    sheetRowsCache = null;
  }
  sheetConfig = {
    ...sheetConfig,
    ...newConfig,
  };
  persistSheetConfig();
  return { ...sheetConfig };
}

export function extractSpreadsheetId(url: string): string | null {
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : null;
}

export function extractSpreadsheetGid(url: string): string {
  const match = url.match(/[?&#]gid=(\d+)/);
  return match ? match[1] : "0";
}

/** Parses standard CSV taking quotes and commas into account */
function parseCSV(text: string): string[][] {
  const lines: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        field += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      row.push(field.trim());
      field = "";
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      if (char === "\r" && nextChar === "\n") i++;
      row.push(field.trim());
      if (row.some(f => f.length > 0)) lines.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some(f => f.length > 0)) lines.push(row);
  }
  return lines;
}

function cleanPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("213") && digits.length >= 11) {
    return "0" + digits.slice(3);
  }
  if (digits.length === 9 && ["5", "6", "7"].includes(digits[0])) {
    return "0" + digits;
  }
  return digits;
}

const SHEET_CACHE_TTL_MS = 15 * 1000;
let sheetRowsCache: { url: string; at: number; rows: string[][] } | null = null;
const inFlightSheetFetches = new Map<string, Promise<string[][]>>();

function hashSheetRow(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(6, "0").slice(0, 6);
}

export async function fetchSheetRows(sheetUrl?: string, force = false): Promise<string[][]> {
  loadSheetConfigOnce();
  const targetUrl = sheetUrl || sheetConfig.url;
  const id = extractSpreadsheetId(targetUrl);
  if (!id) throw new Error("Lien Google Sheet invalide (ID introuvable)");
  const gid = extractSpreadsheetGid(targetUrl);
  const baseCsvUrl = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
  const csvUrl = force ? `${baseCsvUrl}&_ts=${Date.now()}` : baseCsvUrl;

  if (!force && sheetRowsCache && sheetRowsCache.url === baseCsvUrl && Date.now() - sheetRowsCache.at < SHEET_CACHE_TTL_MS) {
    return sheetRowsCache.rows;
  }

  const existing = inFlightSheetFetches.get(baseCsvUrl);
  if (existing) return existing;

  const task = (async () => {
    const res = await fetch(csvUrl, {
      cache: "no-store",
      headers: {
        "User-Agent": "MissSensuelle-Sync/1.0",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        Pragma: "no-cache",
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      throw new Error(`Google Sheet inaccessible (${res.status}). Assurez-vous que le lien est partagé en "Tous les utilisateurs disposant du lien : Lecteur ou Éditeur".`);
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const text = await res.text();
    const trimmed = text.trimStart().toLowerCase();
    if (contentType.includes("text/html") || trimmed.startsWith("<!doctype") || trimmed.startsWith("<html")) {
      throw new Error("Google Sheet a renvoyé une page HTML au lieu du CSV. Vérifiez que le partage est bien public (Lecteur).");
    }
    const rows = parseCSV(text);
    sheetRowsCache = { url: baseCsvUrl, at: Date.now(), rows };
    return rows;
  })();

  inFlightSheetFetches.set(baseCsvUrl, task);
  try {
    return await task;
  } finally {
    inFlightSheetFetches.delete(baseCsvUrl);
  }
}

export async function importGoogleSheetToOrders(
  memoryOrders: CheckoutOrder[],
  saveStore: () => void,
  getNextOrderId: () => number,
  sheetUrl?: string,
  force = false
): Promise<{ added: number; totalRows: number; skipped: number }> {
  loadSheetConfigOnce();
  const targetUrl = sheetUrl || sheetConfig.url;
  let rows: string[][];
  try {
    rows = await fetchSheetRows(targetUrl, force);
    sheetConfig.lastError = null;
  } catch (err) {
    sheetConfig.lastError = err instanceof Error ? err.message : "Erreur Google Sheet";
    persistSheetConfig();
    throw err;
  }
  if (rows.length < 2) {
    sheetConfig.lastSyncAt = new Date().toISOString();
    persistSheetConfig();
    return { added: 0, totalRows: rows.length, skipped: 0 };
  }

  const header = rows[0].map(h => h.toLowerCase());
  const idxNom = header.findIndex(h => h.includes("nom") || h.includes("client"));
  const idxTel = header.findIndex(h => h.includes("numero") || h.includes("tel") || h.includes("phone"));
  const idxProd = header.findIndex(h => h.includes("produit") || h.includes("article"));
  const idxVar = header.findIndex(h => h.includes("variant") || h.includes("couleur") || h.includes("taille"));
  const idxQty = header.findIndex(h => h.includes("quntiter") || h.includes("quantite") || h.includes("qte"));
  const idxWil = header.findIndex(h => h.includes("wilaya"));
  const idxCom = header.findIndex(h => h.includes("comun") || h.includes("commune"));
  const idxPrix = header.findIndex(h => h.includes("prix") || h.includes("total"));
  const idxLeadExact = header.findIndex(h => h.includes("tiktok lead id") || h.includes("lead id"));
  const idxUtm = header.findIndex(h => h.includes("utm"));
  const idxLeadId = idxLeadExact >= 0 ? idxLeadExact : idxUtm;

  const existingOrderIds = new Set(memoryOrders.map(o => o.id));
  const nowMs = Date.now();
  const RECENT_DEDUP_MS = 48 * 60 * 60 * 1000;
  const recentPhoneProducts = new Set(
    memoryOrders
      .filter(o => {
        if (o.archived) return false;
        const ts = new Date(o.createdAt).getTime();
        return Number.isFinite(ts) && nowMs - ts <= RECENT_DEDUP_MS;
      })
      .map(o => `${cleanPhone(o.phone)}:${o.productId || ""}`)
  );

    // Clean up any previously imported orders that had size: "L" or default 7500 DA mistakenly set
  for (const o of memoryOrders) {
    if (o.size === "L" && (o.id.startsWith("MS-GS-") || o.id.startsWith("MS-TT-") || o.product.includes("EXTENTION"))) {
      o.size = "";
    }
    if (o.total === 7500 && (o.id.startsWith("MS-GS-") || o.id.startsWith("MS-TT-") || o.product.includes("EXTENTION"))) {
      o.total = 0;
    }
  }

  let added = 0;
  let skipped = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rawTel = idxTel >= 0 ? row[idxTel] : row[1] || "";
    const phone = cleanPhone(rawTel);

    if (!phone || phone.length < 8) {
      skipped++;
      continue;
    }

    const leadId = idxLeadId >= 0 ? row[idxLeadId] : "";
    const rowSignature = `${phone}|${(idxNom >= 0 ? row[idxNom] : row[0]) || ""}|${(idxProd >= 0 ? row[idxProd] : row[2]) || ""}|${(idxVar >= 0 ? row[idxVar] : row[3]) || ""}|${(idxWil >= 0 ? row[idxWil] : row[5]) || ""}|${(idxCom >= 0 ? row[idxCom] : row[6]) || ""}`;
    const orderId = leadId ? `MS-TT-${leadId.slice(-10)}` : `MS-GS-${hashSheetRow(rowSignature)}-${phone.slice(-4)}`;

    if (existingOrderIds.has(orderId)) {
      skipped++;
      continue;
    }

    const customer = (idxNom >= 0 ? row[idxNom] : row[0]) || "Cliente TikTok Lead";
    let product = (idxProd >= 0 ? row[idxProd] : row[2]) || "Abaya Royal Emerald";
    const variant = (idxVar >= 0 ? row[idxVar] : row[3]) || "";
    const qty = Math.max(1, parseInt(idxQty >= 0 ? row[idxQty] : "1", 10) || 1);
    const rawWilaya = (idxWil >= 0 ? row[idxWil] : row[5]) || "الجزائر";
    const rawCommune = (idxCom >= 0 ? row[idxCom] : row[6]) || "";
    const normLoc = normalizeOrderLocation(rawWilaya, rawCommune, "");
    const wilaya = normLoc.wilaya || "الجزائر";
    const commune = normLoc.commune || wilaya;
    const rawPriceStr = idxPrix >= 0 && row[idxPrix] ? row[idxPrix].replace(/\D/g, "") : "";
    const total = rawPriceStr ? (parseInt(rawPriceStr, 10) || 0) : 0;

    const prodLower = `${product} ${variant}`.toLowerCase();
    let productId = "p-007";
    if (prodLower.includes("petit") || prodLower.includes("mèche") || prodLower.includes("meche") || prodLower.includes("بيتي ميش") || prodLower.includes("p-012")) {
      productId = "p-012";
      if (!idxProd || !row[idxProd]) product = "Petit Mèche";
    } else if (prodLower.includes("extention") || prodLower.includes("extension") || prodLower.includes("إكستنشن") || prodLower.includes("شعر") || prodLower.includes("p-005")) {
      productId = "p-005";
      if (!idxProd || !row[idxProd]) product = "Extensions Cheveux Naturel";
    } else if (
      prodLower.includes("dahab") ||
      prodLower.includes("lentille") ||
      prodLower.includes("عدس") ||
      prodLower.includes("دهب") ||
      prodLower.includes("ذهب") ||
      prodLower.includes("solitaire") ||
      prodLower.includes("sabrin") ||
      prodLower.includes("p-015")
    ) {
      productId = "p-015";
      if (!idxProd || !row[idxProd]) product = "Lentilles Dahab Original";
    } else if (
      prodLower.includes("pyjama hiver") ||
      prodLower.includes("pyjama 3") ||
      prodLower.includes("fashion home") ||
      prodLower.includes("بيجامة شتوي") ||
      prodLower.includes("شتوي") ||
      prodLower.includes("3 قطع") ||
      prodLower.includes("p-014")
    ) {
      productId = "p-014";
      if (!idxProd || !row[idxProd]) product = "Pyjama Hiver 3 Pièces";
    } else if (prodLower.includes("doudoune") || prodLower.includes("دواقون") || prodLower.includes("جاكيت") || prodLower.includes("hiver") || prodLower.includes("p-008")) {
      productId = "p-008";
      if (!idxProd || !row[idxProd]) product = "Doudoune Hiver de Luxe";
    } else if (prodLower.includes("manteau") || prodLower.includes("blazer") || prodLower.includes("coat") || prodLower.includes("p-001")) {
      productId = "p-001";
      if (!idxProd || !row[idxProd]) product = "Manteau Icon";
    } else if (prodLower.includes("badil") || prodLower.includes("microblading") || prodLower.includes("حواجب") || prodLower.includes("بديل") || prodLower.includes("p-010")) {
      productId = "p-010";
      if (!idxProd || !row[idxProd]) product = "Badil Microblading";
    } else if (prodLower.includes("pyjama") || prodLower.includes("بيجام") || prodLower.includes("p-011")) {
      productId = "p-011";
      if (!idxProd || !row[idxProd]) product = "Pyjama Été Sensuelle";
    } else if (prodLower.includes("sport") || prodLower.includes("survet") || prodLower.includes("رياضي") || prodLower.includes("طقم") || prodLower.includes("bershka") || prodLower.includes("p-013")) {
      productId = "p-013";
      if (!idxProd || !row[idxProd]) product = "Ensemble Sport Chic";
    }

    const dedupKey = `${phone}:${productId}`;
    if (recentPhoneProducts.has(dedupKey)) {
      skipped++;
      continue;
    }

    const newOrder: CheckoutOrder = {
      dbId: getNextOrderId(),
      id: orderId,
      createdAt: new Date().toISOString(),
      customer: customer.trim(),
      phone,
      productId,
      product: `${product} × ${qty}`,
      quantity: qty,
      total,
      color: variant.trim(),
      size: "",
      delivery: "home",
      wilaya: wilaya.trim(),
      commune: commune.trim(),
      address: normLoc.address || "",
      note: leadId ? `Lead TikTok Ads #${leadId}` : "Importé depuis Google Sheet",
      status: "nouvelle",
    };

    memoryOrders.unshift(newOrder);
    existingOrderIds.add(orderId);
    recentPhoneProducts.add(dedupKey);
    added++;
  }

  if (added > 0) {
    saveStore();
  }

  sheetConfig.lastSyncAt = new Date().toISOString();
  sheetConfig.lastError = null;
  persistSheetConfig();
  return { added, totalRows: rows.length - 1, skipped };
}

/**
 * Removes duplicate Google Sheet orders (MS-GS-* / MS-TT-*) that were imported
 * when an older order with the same normalized phone already existed.
 */
export function deduplicateGoogleSheetImports(orders: CheckoutOrder[]): { removed: number } {
  const RECENT_DEDUP_MS = 48 * 60 * 60 * 1000;
  const oldestOrderByPhoneProduct = new Map<string, { ts: number; id: string }>();

  for (const o of orders) {
    if (o.archived) continue;
    const phone = cleanPhone(o.phone);
    if (!phone || phone.length < 8) continue;
    const ts = new Date(o.createdAt).getTime();
    if (!Number.isFinite(ts)) continue;
    const key = `${phone}:${o.productId || ""}`;
    const prev = oldestOrderByPhoneProduct.get(key);
    if (!prev || ts < prev.ts) {
      oldestOrderByPhoneProduct.set(key, { ts, id: o.id });
    }
  }

  let removed = 0;
  for (let i = orders.length - 1; i >= 0; i--) {
    const o = orders[i];
    if (!o.id.startsWith("MS-GS-") && !o.id.startsWith("MS-TT-")) continue;
    if (o.status !== "nouvelle" || o.archived) continue;
    const phone = cleanPhone(o.phone);
    if (!phone || phone.length < 8) continue;
    const ts = new Date(o.createdAt).getTime();
    if (!Number.isFinite(ts)) continue;
    const key = `${phone}:${o.productId || ""}`;
    const oldest = oldestOrderByPhoneProduct.get(key);
    if (oldest && oldest.id !== o.id && Math.abs(ts - oldest.ts) <= RECENT_DEDUP_MS) {
      orders.splice(i, 1);
      removed += 1;
    }
  }
  return { removed };
}

/** Optionally pushes newly placed store orders to the user's Google Sheet via Apps Script Webhook */
export async function pushOrderToGoogleSheet(order: CheckoutOrder): Promise<boolean> {
  const webhook = sheetConfig.webhookUrl?.trim();
  if (!webhook) return false;

  try {
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: order.id,
        date: order.createdAt,
        nom: order.customer,
        numero: order.phone,
        produit: order.product,
        variant: [order.color, order.size].filter(Boolean).join(" / "),
        quntiter: order.quantity,
        wilaya: order.wilaya,
        comun: order.commune,
        prix: order.total,
        statut: order.status,
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
