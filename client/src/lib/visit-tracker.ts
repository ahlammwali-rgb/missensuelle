import type { VisitSource } from "@shared/siteVisits";

const VISITOR_STORAGE_KEY = "ms_anon_visitor_id";
const HEARTBEAT_INTERVAL_MS = 45_000;
let lastTrackedSignature = "";
let lastTrackedAt = 0;
let activeVisitContext: {
  productId: string;
  productName: string;
  slug: string;
  path: string;
  source: VisitSource;
} | null = null;
let heartbeatTimer: number | null = null;
let lastHeartbeatSentAt = 0;

function getAnonVisitorId(): string {
  try {
    let existing = localStorage.getItem(VISITOR_STORAGE_KEY);
    if (!existing) {
      existing =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `v-${crypto.randomUUID().slice(0, 12)}`
          : `v-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(VISITOR_STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    return "";
  }
}

function detectTrafficSource(): VisitSource {
  if (typeof window === "undefined") return "direct";
  try {
    const params = new URLSearchParams(window.location.search);
    const utm = (params.get("utm_source") || "").toLowerCase();
    if (params.has("fbclid") || /facebook|fb|instagram|ig|meta/.test(utm)) return "facebook";
    if (params.has("ttclid") || /tiktok|tt/.test(utm)) return "tiktok";
    if (params.has("gclid") || /google/.test(utm)) return "google";
    const ref = (document.referrer || "").toLowerCase();
    if (/facebook\.com|fb\.com|l\.instagram\.com|instagram\.com/.test(ref)) return "facebook";
    if (/tiktok\.com/.test(ref)) return "tiktok";
    if (/google\./.test(ref)) return "google";
    if (ref && !ref.includes(window.location.host)) return "other";
    return "direct";
  } catch {
    return "direct";
  }
}

function postVisitPayload(payload: Record<string, unknown>) {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  try {
    void fetch("/api/analytics/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Silent fallback when running in restricted tests or offline
  }
}

function sendHeartbeatIfVisible() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (!activeVisitContext) return;
  if (document.visibilityState !== "visible") return;
  const currentPath = window.location?.pathname || activeVisitContext.path || "/";
  if (currentPath.startsWith("/admin")) return;

  const now = Date.now();
  if (now - lastHeartbeatSentAt < 25_000) return;
  lastHeartbeatSentAt = now;

  postVisitPayload({
    productId: activeVisitContext.productId,
    productName: activeVisitContext.productName,
    slug: activeVisitContext.slug,
    path: currentPath,
    source: activeVisitContext.source,
    visitorId: getAnonVisitorId(),
    heartbeat: true,
  });
}

function ensureHeartbeatActive() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (heartbeatTimer !== null) return;
  if (typeof window.setInterval === "function") {
    heartbeatTimer = window.setInterval(sendHeartbeatIfVisible, HEARTBEAT_INTERVAL_MS);
  }
  if (typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", sendHeartbeatIfVisible);
  }
}

export function trackSiteVisit(params: {
  productId: string;
  productName: string;
  slug?: string;
  path?: string;
}) {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const currentPath = params.path || window.location?.pathname || "/";
  if (currentPath.startsWith("/admin")) return;
  if (params.productName === "Vérification du pixel") return;

  const source = detectTrafficSource();
  activeVisitContext = {
    productId: params.productId,
    productName: params.productName,
    slug: params.slug || "",
    path: currentPath,
    source,
  };
  ensureHeartbeatActive();

  const signature = `${currentPath}|${params.productId}`;
  const now = Date.now();
  if (signature === lastTrackedSignature && now - lastTrackedAt < 4000) {
    return;
  }
  lastTrackedSignature = signature;
  lastTrackedAt = now;
  lastHeartbeatSentAt = now;

  postVisitPayload({
    productId: params.productId,
    productName: params.productName,
    slug: params.slug || "",
    path: currentPath,
    source,
    visitorId: getAnonVisitorId(),
    heartbeat: false,
  });
}
