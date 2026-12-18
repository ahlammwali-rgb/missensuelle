import type { OrderStatus } from "@/lib/store-data";

export const ADMIN_RESUME_STORAGE_KEY = "ms_admin_resume_state_v1";
export const ADMIN_ORDER_DRAFT_PREFIX = "ms_admin_order_draft_v1:";
export const ADMIN_RESUME_TTL_MS = 12 * 60 * 60 * 1000; // 12 heures

export type PersistedAdminSection =
  | "dashboard"
  | "metrics"
  | "abandoned"
  | "catalogue"
  | "stores"
  | "settings"
  | "ecom"
  | "sheet"
  | "transferred"
  | "returns"
  | "staff"
  | "finance"
  | "billing"
  | "archives";

export interface AdminResumeState {
  section: PersistedAdminSection;
  activeStoreFilter: string;
  activeStatus: "all" | OrderStatus;
  period: string;
  query: string;
  selectedOrderId: string | null;
  historyOrderId: string | null;
  postponeOrderId: string | null;
  cancelOrderId: string | null;
  visibleLimit: number;
  scrollY: number;
  updatedAt: number;
}

export interface OrderModalDraft {
  customer: string;
  phone: string;
  productId: string;
  productName: string;
  quantity: number;
  hasSecondProduct: boolean;
  secondProductId: string;
  secondProductName: string;
  secondQuantity: number;
  crossSellDiscount: number;
  total: number;
  delivery: "home" | "office";
  wilaya: string;
  commune: string;
  customCommuneMode: boolean;
  address: string;
  note: string;
  updatedAt: number;
}

const VALID_SECTIONS = new Set<string>([
  "dashboard",
  "abandoned",
  "catalogue",
  "stores",
  "settings",
  "ecom",
  "sheet",
  "transferred",
  "returns",
  "staff",
  "finance",
  "billing",
  "archives",
]);

function safeGetStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {}
  return null;
}

export function normalizeTelNumber(phone: string): string {
  return String(phone || "").replace(/[\s().-]/g, "").trim();
}

/**
 * Opens the native phone dialer without assigning `window.location.href`,
 * which avoids triggering a top-level SPA navigation or WebView reload on mobile/PWA.
 */
export function openTelDialer(phone: string): boolean {
  const clean = normalizeTelNumber(phone);
  if (!clean) return false;
  if (typeof document === "undefined") return false;

  try {
    const link = document.createElement("a");
    link.href = `tel:${clean}`;
    link.rel = "noopener noreferrer";
    link.style.position = "fixed";
    link.style.left = "-9999px";
    link.style.opacity = "0";
    link.setAttribute("aria-hidden", "true");
    document.body.appendChild(link);
    link.click();
    link.remove();
    return true;
  } catch {
    return false;
  }
}

export function loadAdminResumeState(
  now = Date.now(),
  storage: Pick<Storage, "getItem" | "removeItem"> | null = safeGetStorage()
): Partial<AdminResumeState> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ADMIN_RESUME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AdminResumeState> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
    if (!updatedAt || now - updatedAt > ADMIN_RESUME_TTL_MS) {
      storage.removeItem(ADMIN_RESUME_STORAGE_KEY);
      return null;
    }
    const section =
      typeof parsed.section === "string" && VALID_SECTIONS.has(parsed.section)
        ? (parsed.section as PersistedAdminSection)
        : undefined;
    return {
      ...(section ? { section } : {}),
      ...(typeof parsed.activeStoreFilter === "string" ? { activeStoreFilter: parsed.activeStoreFilter } : {}),
      ...(typeof parsed.activeStatus === "string" ? { activeStatus: parsed.activeStatus as "all" | OrderStatus } : {}),
      ...(typeof parsed.period === "string" ? { period: parsed.period } : {}),
      ...(typeof parsed.query === "string" ? { query: parsed.query } : {}),
      selectedOrderId: typeof parsed.selectedOrderId === "string" && parsed.selectedOrderId ? parsed.selectedOrderId : null,
      historyOrderId: typeof parsed.historyOrderId === "string" && parsed.historyOrderId ? parsed.historyOrderId : null,
      postponeOrderId: typeof parsed.postponeOrderId === "string" && parsed.postponeOrderId ? parsed.postponeOrderId : null,
      cancelOrderId: typeof parsed.cancelOrderId === "string" && parsed.cancelOrderId ? parsed.cancelOrderId : null,
      visibleLimit: typeof parsed.visibleLimit === "number" && parsed.visibleLimit > 0 ? parsed.visibleLimit : undefined,
      scrollY: typeof parsed.scrollY === "number" && parsed.scrollY >= 0 ? parsed.scrollY : 0,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function saveAdminResumeState(
  patch: Partial<AdminResumeState>,
  now = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = safeGetStorage()
): void {
  if (!storage) return;
  try {
    const current = loadAdminResumeState(now, storage) ?? {};
    const next: Partial<AdminResumeState> = {
      ...current,
      ...patch,
      updatedAt: now,
    };
    storage.setItem(ADMIN_RESUME_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

export function clearAdminResumeState(
  storage: Pick<Storage, "removeItem"> | null = safeGetStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(ADMIN_RESUME_STORAGE_KEY);
  } catch {}
}

export function loadOrderModalDraft(
  orderId: string,
  now = Date.now(),
  storage: Pick<Storage, "getItem" | "removeItem"> | null = safeGetStorage()
): OrderModalDraft | null {
  if (!storage || !orderId) return null;
  try {
    const key = `${ADMIN_ORDER_DRAFT_PREFIX}${orderId}`;
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OrderModalDraft> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
    if (!updatedAt || now - updatedAt > ADMIN_RESUME_TTL_MS) {
      storage.removeItem(key);
      return null;
    }
    return parsed as OrderModalDraft;
  } catch {
    return null;
  }
}

export function saveOrderModalDraft(
  orderId: string,
  draft: Omit<OrderModalDraft, "updatedAt">,
  now = Date.now(),
  storage: Pick<Storage, "setItem"> | null = safeGetStorage()
): void {
  if (!storage || !orderId) return;
  try {
    storage.setItem(
      `${ADMIN_ORDER_DRAFT_PREFIX}${orderId}`,
      JSON.stringify({ ...draft, updatedAt: now })
    );
  } catch {}
}

export function clearOrderModalDraft(
  orderId: string,
  storage: Pick<Storage, "removeItem"> | null = safeGetStorage()
): void {
  if (!storage || !orderId) return;
  try {
    storage.removeItem(`${ADMIN_ORDER_DRAFT_PREFIX}${orderId}`);
  } catch {}
}
