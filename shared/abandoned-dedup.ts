import type { AbandonedCheckout } from "./checkout";

/**
 * Normalizes an Algerian phone number to a canonical `0XXXXXXXXX` key
 * so `0551 23 45 67`, `+213551234567`, and `00213551234567` match identically.
 */
export function normalizeClientPhoneKey(phone: string | null | undefined): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  let normalized = digits;
  if (normalized.startsWith("00213") && normalized.length >= 13) {
    normalized = `0${normalized.slice(5)}`;
  } else if (normalized.startsWith("213") && normalized.length >= 11) {
    normalized = `0${normalized.slice(3)}`;
  }
  return normalized.length >= 8 ? normalized : "";
}

export function normalizeClientNameKey(name: string | null | undefined): string {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function getAbandonedClientKey(info: {
  phone?: string | null;
  customer?: string | null;
  wilaya?: string | null;
}): string {
  const phoneKey = normalizeClientPhoneKey(info.phone);
  if (phoneKey) return `phone:${phoneKey}`;
  const nameKey = normalizeClientNameKey(info.customer);
  const wilayaKey = normalizeClientNameKey(info.wilaya);
  if (nameKey) return `name:${nameKey}|wilaya:${wilayaKey}`;
  return "";
}

function pickNonEmpty(primary: string, fallback: string): string {
  return primary && primary.trim() ? primary : fallback;
}

function pickRecoveryStatus(
  primary: AbandonedCheckout["recoveryStatus"],
  secondary: AbandonedCheckout["recoveryStatus"]
): AbandonedCheckout["recoveryStatus"] {
  if (primary === "called" || secondary === "called") return "called";
  if (primary === "ignored" || secondary === "ignored") return "ignored";
  return primary;
}

/**
 * Deduplicates abandoned checkout rows using normalized client info (phone first,
 * then name+wilaya), keeping the most recent entry and merging any missing details
 * or recovery status from older duplicates.
 */
export function deduplicateAbandonedCheckouts<T extends AbandonedCheckout>(items: T[]): T[] {
  if (items.length <= 1) return items;

  const sorted = [...items].sort(
    (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
  );

  const byKey = new Map<string, T>();
  const result: T[] = [];

  for (const item of sorted) {
    const key = getAbandonedClientKey(item);
    if (!key) {
      result.push(item);
      continue;
    }

    const existing = byKey.get(key);
    if (!existing) {
      const copy = { ...item };
      byKey.set(key, copy);
      result.push(copy);
      continue;
    }

    existing.customer = pickNonEmpty(existing.customer, item.customer);
    existing.wilaya = pickNonEmpty(existing.wilaya, item.wilaya);
    existing.commune = pickNonEmpty(existing.commune, item.commune);
    existing.address = pickNonEmpty(existing.address, item.address);
    existing.note = pickNonEmpty(existing.note, item.note);
    existing.color = pickNonEmpty(existing.color, item.color);
    existing.size = pickNonEmpty(existing.size, item.size);
    existing.recoveryStatus = pickRecoveryStatus(existing.recoveryStatus, item.recoveryStatus);
    if (!existing.storeId && item.storeId) existing.storeId = item.storeId;
    if (!existing.storeName && item.storeName) existing.storeName = item.storeName;
    if ((!existing.attribution || existing.attribution.channel === "direct") && item.attribution && item.attribution.channel !== "direct") {
      existing.attribution = item.attribution;
    }
    if (existing.total <= 0 && item.total > 0) {
      existing.product = item.product;
      existing.quantity = item.quantity;
      existing.total = item.total;
    }
  }

  return result;
}
