import { createHash, randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, desc, eq, inArray } from "drizzle-orm";
import { products } from "../client/src/lib/store-data";
import {
  storeCheckoutSessions,
  storeOrderItems,
  storeOrders,
  storeProducts,
  type StoreProduct,
} from "../drizzle/schema";
import {
  adminCreateOrderSchema,
  checkoutPayloadSchema,
  discardDraftSchema,
  dispatchSettingsSchema,
  recordOrderInteractionSchema,
  recoveryStatusSchema,
  saveDraftSchema,
  submitOrderSchema,
  updateOrderDetailsSchema,
  type AbandonedCheckout,
  type AdminCreateOrderInput,
  type CheckoutOrder,
  type CheckoutPayload,
  type DiscardDraftInput,
  type OrderHistoryChange,
  type OrderHistoryEvent,
  type RecordOrderInteractionInput,
  type SaveDraftInput,
  type SubmitOrderInput,
  type SubmitOrderResult,
  type UpdateOrderDetailsInput,
  type UpdateOrderStatusWithMetaInput,
} from "../shared/checkout";
import {
  deduplicateAbandonedCheckouts,
  getAbandonedClientKey,
  normalizeClientPhoneKey,
} from "../shared/abandoned-dedup";
import { getDb } from "./db";
import { computeConfiguredShippingFee } from "./shippingRatesService";
import {
  deduplicateGoogleSheetImports,
  getStoredSheetConfig,
  importGoogleSheetToOrders,
  pushOrderToGoogleSheet,
} from "./googleSheet";
import { resolveOrderAttribution, sendMetaCapiPurchaseEvent } from "./metaCapi";
import { normalizeOrderLocation } from "../shared/shipping";
import {
  appendStaffActivityLog,
  clearSentVictoryTag,
  ensurePersistentStoreLoaded,
  findStaffMemberById,
  getDispatchSettings,
  schedulePersistentStoreSave,
  getNotificationPreferences,
  getServerCatalogProducts,
  getStoreBySlugOrId,
  hasActiveDeliveredHistory,
  hasSentVictoryTag,
  markSentVictoryTag,
  normalizeOrderDeliveryHistory,
  pickNextAvailableStaffMember,
  setServerCatalogProducts,
} from "./persistentStore";
import { DEFAULT_STORE_ID, getProductStoreIds } from "../shared/stores";
import { sendAdminPushNotification } from "./webPush";

const APPROVED_BASELINE_IDS = new Set(products.map(product => product.id));

function computeShippingFee(payload: CheckoutPayload) {
  return computeConfiguredShippingFee(payload);
}

function resolveOrderStoreMeta(
  explicitStoreIdOrSlug?: string | null,
  productIds?: string[],
): { storeId: string; storeName: string } {
  const fromPayload = explicitStoreIdOrSlug?.trim() ? getStoreBySlugOrId(explicitStoreIdOrSlug) : undefined;
  if (fromPayload) {
    return { storeId: fromPayload.id, storeName: fromPayload.name };
  }
  const firstPid = productIds?.find(Boolean);
  if (firstPid) {
    const prod = getCanonicalProduct(firstPid) as { storeId?: string; storeIds?: string[] } | undefined;
    if (prod) {
      const storeIds = getProductStoreIds(prod);
      const primary = getStoreBySlugOrId(storeIds[0]);
      if (primary) return { storeId: primary.id, storeName: primary.name };
    }
  }
  const def = getStoreBySlugOrId(DEFAULT_STORE_ID);
  return {
    storeId: def?.id ?? DEFAULT_STORE_ID,
    storeName: def?.name ?? "Miss Sensuelle",
  };
}
const canonicalProducts = new Map(products.map(product => [product.id, product]));
const canonicalSlugs = new Map(products.map(product => [product.slug, product]));
const TEN_MINUTES = 10 * 60 * 1000;

type MemorySession = {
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
const memorySessions = new Map<string, MemorySession>();
const memoryOrders: CheckoutOrder[] = [];
let nextMemorySessionId = 1;
let nextMemoryOrderId = 1;
let ordersNeedDedup = true;

const getCounters = () => ({
  nextOrderId: nextMemoryOrderId,
  nextSessionId: nextMemorySessionId,
});
const setCounters = (nextOrderId: number, nextSessionId: number) => {
  nextMemoryOrderId = nextOrderId;
  nextMemorySessionId = nextSessionId;
};
export function autoDeduplicateOrders(orders: CheckoutOrder[]): { removed: number } {
  const toRemoveIds = new Set<string>();
  const phoneGroups = new Map<string, CheckoutOrder[]>();

  for (const o of orders) {
    const clean = (o.phone || "").replace(/[\s\-\.]/g, "").replace(/^(\+213|00213)/, "0");
    if (!clean || clean.length < 8) continue;
    const list = phoneGroups.get(clean) ?? [];
    list.push(o);
    phoneGroups.set(clean, list);
  }

  for (const [, list] of phoneGroups) {
    if (list.length <= 1) continue;
    // Sort oldest first
    list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    for (let i = 0; i < list.length; i++) {
      const primary = list[i];
      if (toRemoveIds.has(primary.id)) continue;

      for (let j = i + 1; j < list.length; j++) {
        const candidate = list[j];
        if (toRemoveIds.has(candidate.id)) continue;

        const diffMs = Math.abs(new Date(candidate.createdAt).getTime() - new Date(primary.createdAt).getTime());
        // Same product & submitted within 5 minutes (rapid duplicate click or repeated form submit)
        if (diffMs <= 5 * 60 * 1000 && candidate.productId === primary.productId) {
          // If candidate was marked with a status like "confirmee" or "ne_repond_pas", inherit it on primary
          if (primary.status === "nouvelle" && candidate.status !== "nouvelle") {
            primary.status = candidate.status;
          }
          if (!primary.note && candidate.note) {
            primary.note = candidate.note;
          }
          toRemoveIds.add(candidate.id);
        }
      }
    }
  }

  if (toRemoveIds.size > 0) {
    const before = orders.length;
    for (let i = orders.length - 1; i >= 0; i--) {
      if (toRemoveIds.has(orders[i].id)) {
        orders.splice(i, 1);
      }
    }
    return { removed: before - orders.length };
  }
  return { removed: 0 };
}

export function deleteMemoryOrder(id: number): boolean {
  const idx = memoryOrders.findIndex(o => o.dbId === id);
  if (idx !== -1) {
    memoryOrders.splice(idx, 1);
    saveStore();
    return true;
  }
  return false;
}

const loadStore = async () => {
  await ensurePersistentStoreLoaded(memoryOrders, memorySessions, getCounters, setCounters);
  let locationNormalized = false;
  let dbIdRepaired = false;
  let deliveryRepaired = false;
  const usedDbIds = new Set<number>();
  let maxDbId = memoryOrders.reduce(
    (max, o) => (typeof o.dbId === "number" && Number.isInteger(o.dbId) && o.dbId > max ? o.dbId : max),
    Math.max(0, nextMemoryOrderId - 1),
  );
  for (const o of memoryOrders) {
    if (normalizeOrderDeliveryHistory(o)) {
      deliveryRepaired = true;
    }
    if (!o.isDelivered && !o.deliveredNotified) {
      deliveredVictoryLockIds.delete(o.id);
    }
    if (typeof o.dbId !== "number" || !Number.isInteger(o.dbId) || o.dbId <= 0 || usedDbIds.has(o.dbId)) {
      maxDbId += 1;
      o.dbId = maxDbId;
      dbIdRepaired = true;
    }
    usedDbIds.add(o.dbId);
    if (o.size === "L" && (o.product.includes("EXTENTION") || o.id.startsWith("MS-GS-") || o.id.startsWith("MS-TT-"))) {
      o.size = "";
    }
    if (o.total === 7500 && (o.id.startsWith("MS-GS-") || o.id.startsWith("MS-TT-") || o.product.includes("EXTENTION"))) {
      o.total = 0;
    }
    const normLoc = normalizeOrderLocation(o.wilaya || "", o.commune || "", o.address || "");
    if (normLoc.wilayaId && (o.wilaya !== normLoc.wilaya || o.commune !== normLoc.commune)) {
      o.wilaya = normLoc.wilaya;
      o.commune = normLoc.commune;
      if (normLoc.address && normLoc.address !== o.address) {
        o.address = normLoc.address;
      }
      locationNormalized = true;
    }
  }
  if (maxDbId >= nextMemoryOrderId) {
    nextMemoryOrderId = maxDbId + 1;
  }
  const dedup = autoDeduplicateOrders(memoryOrders);
  const gsDedup = deduplicateGoogleSheetImports(memoryOrders);
  if (dedup.removed > 0 || gsDedup.removed > 0 || locationNormalized || dbIdRepaired || deliveryRepaired) {
    saveStore();
  }
};
export const ensureCheckoutStoreReady = loadStore;
export const triggerStoreSave = () =>
  schedulePersistentStoreSave(memoryOrders, memorySessions, getCounters);
const saveStore = triggerStoreSave;
void loadStore();

const STATUS_HUMAN_LABELS: Record<string, string> = {
  nouvelle: "Nouvelle",
  confirmee: "Confirmée",
  ne_repond_pas: "Ne répond pas",
  reportee: "Reportée",
  annulee: "Annulée",
  transferee: "Transférée E-com",
};

function ensureOrderSeedHistory(order: CheckoutOrder): OrderHistoryEvent[] {
  if (!Array.isArray(order.history)) {
    order.history = [];
  }
  if (!order.history.some(e => e.type === "created")) {
    order.history.push({
      id: `evt-seed-${order.dbId}`,
      at: order.createdAt || new Date().toISOString(),
      type: "created",
      actorId: "system",
      actorName: "Boutique en ligne",
      summary: `Commande créée (${order.product} — ${order.total.toLocaleString("fr-DZ")} DA)`,
    });
  }
  return order.history;
}

export function appendOrderHistory(
  order: CheckoutOrder,
  event: Omit<OrderHistoryEvent, "id" | "at"> & { at?: string },
  warning?: string
): OrderHistoryEvent {
  const history = ensureOrderSeedHistory(order);
  const full: OrderHistoryEvent = {
    ...event,
    id: `evt-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    at: event.at || new Date().toISOString(),
  };
  order.history = [full, ...history];
  appendStaffActivityLog({
    at: full.at,
    actorId: full.actorId,
    actorName: full.actorName,
    orderDbId: order.dbId,
    orderId: order.id,
    customer: order.customer,
    phone: order.phone,
    type: full.type,
    summary: full.summary,
    changes: full.changes,
    warning,
  });
  return full;
}

export type StatusUpdateMeta = {
  nrpLevel?: 1 | 2 | 3;
  postponedUntil?: string | null;
  postponedNote?: string;
  cancelReason?: string;
  actorId?: string;
  actorName?: string;
};

export function applyAutoDispatchIfEnabled(order: CheckoutOrder): boolean {
  if (!order || order.archived || order.assignedToId) return false;
  const settings = getDispatchSettings();
  if (!settings.autoDispatchEnabled) return false;
  const member = pickNextAvailableStaffMember();
  if (!member) return false;
  order.assignedToId = member.id;
  order.assignedToName = member.name;
  order.rouletteRound = order.rouletteRound ?? 1;
  appendOrderHistory(order, {
    type: "status_change",
    actorId: "system",
    actorName: "Auto-Dispatch",
    summary: `🎯 Auto-Dispatch assigné à ${member.name} (Tour 1)`,
  });
  return true;
}

export async function assignMemoryOrdersToStaff(params: {
  ids: number[];
  staffId: string | null;
  mode?: "specific" | "round_robin";
  actor?: { actorId: string; actorName: string };
}): Promise<{ updatedCount: number }> {
  await loadStore();
  const idSet = new Set(params.ids);
  let updatedCount = 0;
  const actorId = params.actor?.actorId || "owner";
  const actorName = params.actor?.actorName || "Admin (Patron)";

  for (const order of memoryOrders) {
    if (!idSet.has(order.dbId) || order.archived) continue;

    if (params.mode === "round_robin") {
      const nextMember = pickNextAvailableStaffMember();
      if (!nextMember) continue;
      order.assignedToId = nextMember.id;
      order.assignedToName = nextMember.name;
      order.rouletteRound = order.rouletteRound ?? 1;
      appendOrderHistory(order, {
        type: "status_change",
        actorId,
        actorName,
        summary: `🎯 Dispatch Round-Robin ➔ ${nextMember.name}`,
      });
      updatedCount++;
    } else if (params.staffId === null) {
      if (order.assignedToId) {
        const prev = order.assignedToName || order.assignedToId;
        order.assignedToId = undefined;
        order.assignedToName = undefined;
        appendOrderHistory(order, {
          type: "status_change",
          actorId,
          actorName,
          summary: `🔓 Assignation retirée (${prev})`,
        });
        updatedCount++;
      }
    } else {
      const target = findStaffMemberById(params.staffId);
      if (!target) throw new CheckoutValidationError("Confirmateur introuvable");
      order.assignedToId = target.id;
      order.assignedToName = target.name;
      order.rouletteRound = order.rouletteRound ?? 1;
      appendOrderHistory(order, {
        type: "status_change",
        actorId,
        actorName,
        summary: `🎯 Assignée manuellement à ${target.name}`,
      });
      updatedCount++;
    }
  }

  if (updatedCount > 0) saveStore();
  return { updatedCount };
}

export async function archiveMemoryOrders(params: {
  ids: number[];
  archived: boolean;
  restoreToStatus?: "nouvelle" | "annulee";
  actor?: { actorId: string; actorName: string };
}): Promise<{ updatedCount: number }> {
  await loadStore();
  const idSet = new Set(params.ids);
  const nowIso = new Date().toISOString();
  const actorId = params.actor?.actorId || "owner";
  const actorName = params.actor?.actorName || "Admin (Patron)";
  let updatedCount = 0;

  for (const order of memoryOrders) {
    if (!idSet.has(order.dbId)) continue;
    if (params.archived) {
      if (!order.archived) {
        order.archived = true;
        order.archivedAt = nowIso;
        order.archiveReason = order.archiveReason || "manual";
        appendOrderHistory(order, {
          type: "status_change",
          actorId,
          actorName,
          summary: "🗄️ Commande archivée",
        });
        updatedCount++;
      }
    } else if (order.archived) {
      order.archived = false;
      order.archivedAt = undefined;
      order.archiveReason = undefined;
      if (params.restoreToStatus === "nouvelle" || order.status === "annulee") {
        order.status = "nouvelle";
        order.nrpLevel = undefined;
        order.lastNrpAt = undefined;
        order.rouletteRound = 1;
        order.previousAssignees = [];
        order.cancelReason = undefined;
      }
      appendOrderHistory(order, {
        type: "status_change",
        actorId,
        actorName,
        summary: "♻️ Commande restaurée depuis les Archives",
      });
      updatedCount++;
    }
  }

  if (updatedCount > 0) saveStore();
  return { updatedCount };
}

export function updateMemoryOrderStatus(
  id: number,
  status: CheckoutOrder["status"],
  meta?: StatusUpdateMeta
) {
  const found = memoryOrders.find(order => order.dbId === id);
  if (found) {
    const prevStatus = found.status;
    const prevNrpLevel = found.nrpLevel;
    const nowIso = new Date().toISOString();
    const actorId = meta?.actorId || "owner";
    const actorName = meta?.actorName || "Admin (Patron)";
    const dispatchSettings = getDispatchSettings();

    // Pre-check NRP rapid delay before mutating order state
    let precomputedNrpLevel: 1 | 2 | 3 | undefined = found.nrpLevel;
    let precomputedMinutesSinceLastNrp: number | undefined;
    let precomputedRapidWarning = false;
    if (status === "ne_repond_pas") {
      if (meta?.nrpLevel) {
        precomputedNrpLevel = meta.nrpLevel;
      } else if (prevStatus === "ne_repond_pas") {
        precomputedNrpLevel = Math.min(3, (found.nrpLevel || 1) + 1) as 1 | 2 | 3;
      } else {
        precomputedNrpLevel = 1;
      }
      if (found.lastNrpAt && (prevStatus === "ne_repond_pas" || (precomputedNrpLevel && precomputedNrpLevel > 1))) {
        const diffMin = Math.round((Date.now() - new Date(found.lastNrpAt).getTime()) / 60000);
        precomputedMinutesSinceLastNrp = Math.max(0, diffMin);
        if (precomputedMinutesSinceLastNrp < 15) {
          precomputedRapidWarning = true;
        }
        if (
          dispatchSettings.blockRapidNrp &&
          dispatchSettings.minMinutesBetweenNrp > 0 &&
          precomputedMinutesSinceLastNrp < dispatchSettings.minMinutesBetweenNrp
        ) {
          const remaining = dispatchSettings.minMinutesBetweenNrp - precomputedMinutesSinceLastNrp;
          throw new CheckoutValidationError(
            `Patientez encore ${remaining} min avant de passer au NRP suivant (règle anti-NRP rapide : ${dispatchSettings.minMinutesBetweenNrp} min).`
          );
        }
      }
    }

    found.status = status;
    // Preserve assigned confirmateur unless unassigned and a real staff user acts
    if (actorId !== "owner" && actorId !== "system" && !found.assignedToId) {
      found.assignedToId = actorId;
      found.assignedToName = actorName;
    }

    // Anti-triche #1 : Changement de statut sans appel préalable enregistré
    const noPriorCallWarning =
      (status === "confirmee" || status === "ne_repond_pas" || status === "reportee" || status === "annulee") &&
      (found.callCount || 0) === 0;

    let rapidNrpWarning = precomputedRapidWarning;
    let minutesSinceLastNrp: number | undefined = precomputedMinutesSinceLastNrp;
    let nextNrpLevel: 1 | 2 | 3 | undefined = precomputedNrpLevel;
    let rouletteOutcome: "none" | "rotated_to_second" | "cancelled_archived" = "none";
    let rouletteTargetName = "";

    if (status === "ne_repond_pas") {
      found.nrpLevel = nextNrpLevel;
      found.lastNrpAt = nowIso;

      if (nextNrpLevel === 3 && dispatchSettings.rouletteEnabled) {
        const currentRound = found.rouletteRound ?? 1;
        if (currentRound === 1) {
          const seen = Array.from(
            new Set(
              [
                ...(found.previousAssignees ?? []),
                found.assignedToId,
                actorId !== "owner" && actorId !== "system" ? actorId : "",
              ].filter(Boolean) as string[]
            )
          );
          const nextStaff = pickNextAvailableStaffMember(seen);
          if (nextStaff) {
            found.previousAssignees = seen;
            found.assignedToId = nextStaff.id;
            found.assignedToName = nextStaff.name;
            found.rouletteRound = 2;
            found.status = "nouvelle";
            found.nrpLevel = undefined;
            found.lastNrpAt = undefined;
            found.rouletteMovedAt = nowIso;
            rouletteOutcome = "rotated_to_second";
            rouletteTargetName = nextStaff.name;
          }
        } else {
          // 2ème confirmateur atteint NRP 3 -> Annulation + Archivage automatique
          found.status = "annulee";
          found.cancelReason = "NRP 3 (2ème confirmateur · Roulette épuisée)";
          found.nrpLevel = 3;
          found.archived = true;
          found.archivedAt = nowIso;
          found.archiveReason = "nrp_roulette_2";
          rouletteOutcome = "cancelled_archived";
        }
      }
    }

    if (found.status === "reportee") {
      if (meta?.postponedUntil !== undefined) {
        found.postponedUntil = meta.postponedUntil || null;
      }
      if (meta?.postponedNote !== undefined) {
        found.postponedNote = meta.postponedNote;
      }
      found.postponedNotified = false;
    } else {
      found.postponedNotified = true;
    }

    if (found.status === "annulee" && meta?.cancelReason !== undefined && !found.cancelReason) {
      found.cancelReason = meta.cancelReason;
    }

    if (found.status === "confirmee" || (found.status === "transferee" && !found.confirmedById)) {
      found.confirmedById = actorId;
      found.confirmedByName = actorName;
      found.confirmedAt = found.confirmedAt || nowIso;
    }

    const fromLabel =
      prevStatus === "ne_repond_pas" && prevNrpLevel
        ? `NRP ${prevNrpLevel}`
        : STATUS_HUMAN_LABELS[prevStatus] || prevStatus;
    const toLabel =
      status === "ne_repond_pas" && nextNrpLevel
        ? `NRP ${nextNrpLevel}`
        : STATUS_HUMAN_LABELS[found.status] || found.status;

    let summary = `Statut : ${fromLabel} ➔ ${toLabel}`;
    if (rouletteOutcome === "rotated_to_second") {
      summary = `🎰 Roulette NRP 3 (Tour 1) ➔ Réassignée à ${rouletteTargetName} (Tour 2 · NRP 0/3)`;
    } else if (rouletteOutcome === "cancelled_archived") {
      summary = `🗄️ NRP 3 (2ème confirmateur · Tour 2) ➔ Annulée et archivée automatiquement`;
    }
    if (found.status === "reportee" && found.postponedUntil) {
      const formattedRemind = new Date(found.postponedUntil).toLocaleString("fr-DZ", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      summary += ` (⏰ Rappel prévu le ${formattedRemind})`;
    }
    if (found.status === "reportee" && found.postponedNote) {
      summary += ` — Note : "${found.postponedNote}"`;
    }
    if (found.status === "annulee" && found.cancelReason && rouletteOutcome !== "cancelled_archived") {
      summary += ` — Motif : "${found.cancelReason}"`;
    }

    const warnings: string[] = [];
    if (noPriorCallWarning) {
      warnings.push("Statut changé sans clic d'appel préalable");
    }
    if (rapidNrpWarning) {
      warnings.push(`NRP ${nextNrpLevel} passé seulement ${minutesSinceLastNrp ?? 0} min après le précédent (< 15 min)`);
    }

    appendOrderHistory(
      found,
      {
        type: found.status === "reportee" ? "postponed" : "status_change",
        actorId,
        actorName,
        summary,
        meta: {
          statusFrom: prevStatus,
          statusTo: found.status,
          nrpLevel: nextNrpLevel,
          postponedUntil: found.postponedUntil,
          postponedNote: found.postponedNote,
          cancelReason: found.cancelReason,
          noPriorCallWarning,
          rapidNrpWarning,
          minutesSinceLastNrp,
        },
      },
      warnings.length > 0 ? warnings.join(" | ") : undefined
    );

    saveStore();

    if (prevStatus !== status || (status === "ne_repond_pas" && prevNrpLevel !== nextNrpLevel)) {
      const statusKey = String(status);
      const prefs = getNotificationPreferences();

      if (statusKey === "ne_repond_pas" && prefs.notifyNeRepondPas) {
        void sendAdminPushNotification({
          title: `🚨 ALERTE COLIS : Ne répond pas (NRP ${nextNrpLevel || 1}) !`,
          body: `Colis #${found.id} (${found.customer} - ${found.phone}) marqué NRP ${nextNrpLevel || 1} par ${actorName}`,
          icon: "/icons/icon-192x192.png",
          badge: "/icons/icon-192x192.png",
          tag: `alert-${found.id}`,
          type: "urgent_alert",
          data: {
            url: `/admin?section=dashboard&orderId=${encodeURIComponent(found.id)}`,
            section: "dashboard",
            orderId: found.id,
            sound: "/sounds/alert-urgent.wav",
            type: "urgent_alert",
          },
        });
      } else if (statusKey === "annulee" && prefs.notifyAnnulee) {
        void sendAdminPushNotification({
          title: "🚨 ALERTE COLIS : Annulée !",
          body: `Colis #${found.id} (${found.customer} - ${found.phone}) annulé par ${actorName}${found.cancelReason ? ` (${found.cancelReason})` : ""}`,
          icon: "/icons/icon-192x192.png",
          badge: "/icons/icon-192x192.png",
          tag: `alert-${found.id}`,
          type: "urgent_alert",
          data: {
            url: `/admin?section=dashboard&orderId=${encodeURIComponent(found.id)}`,
            section: "dashboard",
            orderId: found.id,
            sound: "/sounds/alert-urgent.wav",
            type: "urgent_alert",
          },
        });
      } else if (statusKey === "reportee" && prefs.notifyReportee) {
        void sendAdminPushNotification({
          title: "⚠️ ALERTE COLIS : Reportée !",
          body: `Colis #${found.id} (${found.customer} - ${found.phone}) reporté par ${actorName}${found.postponedNote ? ` : ${found.postponedNote}` : ""}`,
          icon: "/icons/icon-192x192.png",
          badge: "/icons/icon-192x192.png",
          tag: `alert-${found.id}`,
          type: "urgent_alert",
          data: {
            url: `/admin?section=dashboard&orderId=${encodeURIComponent(found.id)}`,
            section: "dashboard",
            orderId: found.id,
            sound: "/sounds/alert-urgent.wav",
            type: "urgent_alert",
          },
        });
      } else if (
        (statusKey === "livre" || statusKey === "livree") &&
        prefs.notifyLivre &&
        !found.deliveredNotified &&
        !deliveredVictoryLockIds.has(found.id) &&
        !hasSentVictoryTag(`victory-${found.id}`)
      ) {
        found.deliveredNotified = true;
        deliveredVictoryLockIds.add(found.id);
        markSentVictoryTag(`victory-${found.id}`);
        saveStore();
        void sendAdminPushNotification({
          title: "🎉 COLIS LIVRÉ : Succès !",
          body: `Colis #${found.id} pour ${found.customer} (${found.total.toLocaleString("fr-DZ")} DZD) a été livré ! Encaissement validé.`,
          icon: "/icons/icon-192x192.png",
          badge: "/icons/icon-192x192.png",
          tag: `victory-${found.id}`,
          type: "victory",
          data: {
            url: `/admin?section=transferred&orderId=${encodeURIComponent(found.id)}`,
            section: "transferred",
            orderId: found.id,
            isDelivered: true,
            sound: "/sounds/victory-delivered.wav",
            type: "victory",
          },
        });
      }
    }
  }
  return found ? [found] : [];
}

export async function setMemoryOrderCarrier(
  dbId: number,
  carrier: "ecom" | "ecotrack" | "zrexpress",
  actor?: { actorId: string; actorName: string }
) {
  await loadStore();
  const found = memoryOrders.find(order => order.dbId === dbId);
  if (!found) throw new CheckoutValidationError("Commande introuvable");
  if (found.carrier !== carrier) {
    const labelFor = (c?: string) =>
      c === "ecotrack" ? "DHD / EcoTrack" : c === "zrexpress" ? "ZR Express" : "E-com Delivery";
    const prevLabel = labelFor(found.carrier);
    const nextLabel = labelFor(carrier);
    found.carrier = carrier;
    appendOrderHistory(found, {
      type: "edit",
      actorId: actor?.actorId || "owner",
      actorName: actor?.actorName || "Admin",
      summary: `🚚 Transporteur lié : ${nextLabel}`,
      changes: [{ field: "carrier", label: "Société de livraison", before: prevLabel, after: nextLabel }],
    });
    saveStore();
  }
  return found;
}

export async function recordOrderInteraction(
  input: RecordOrderInteractionInput,
  fallbackActor?: { actorId: string; actorName: string }
) {
  const parsed = recordOrderInteractionSchema.parse(input);
  await loadStore();
  const found = memoryOrders.find(order => order.dbId === parsed.id);
  if (!found) throw new CheckoutValidationError("Commande introuvable");

  const actorId = parsed.actorId || fallbackActor?.actorId || "owner";
  const actorName = parsed.actorName || fallbackActor?.actorName || "Admin (Patron)";
  const nowIso = new Date().toISOString();

  found.assignedToId = actorId;
  found.assignedToName = actorName;

  if (parsed.type === "call") {
    found.callCount = (found.callCount || 0) + 1;
    found.lastCalledAt = nowIso;
    found.lastCalledBy = actorName;
    appendOrderHistory(found, {
      at: nowIso,
      type: "call",
      actorId,
      actorName,
      summary: `📞 Appel téléphonique #${found.callCount} vers ${found.phone}${parsed.note ? ` (${parsed.note})` : ""}`,
      meta: { callNumber: found.callCount },
    });
  } else {
    found.whatsappCount = (found.whatsappCount || 0) + 1;
    appendOrderHistory(found, {
      at: nowIso,
      type: "whatsapp",
      actorId,
      actorName,
      summary: `💬 Relance WhatsApp #${found.whatsappCount} envoyée au ${found.phone}`,
    });
  }

  saveStore();
  return found;
}

const deliveredVictoryLockIds = new Set<string>();

function sanitizeDeliveredIso(rawIso?: string): string {
  const raw = String(rawIso || "").trim();
  if (raw) {
    const ms = Date.parse(raw);
    const maxFutureMs = Date.now() + 24 * 60 * 60 * 1000;
    if (Number.isFinite(ms) && ms > Date.UTC(2020, 0, 1) && ms <= maxFutureMs) {
      return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

export async function markOrderDelivered(
  id: number,
  isDelivered: boolean = true,
  actor?: { actorId: string; actorName: string },
  deliveredAtIso?: string
) {
  await loadStore();
  const found = memoryOrders.find(order => order.dbId === id);
  if (!found) throw new CheckoutValidationError("Commande introuvable");

  const wasDelivered = Boolean(found.isDelivered);
  found.isDelivered = isDelivered;
  if (isDelivered && !wasDelivered) {
    found.deliveredAt = sanitizeDeliveredIso(deliveredAtIso);
    const hasDeliveredHistory = hasActiveDeliveredHistory(found);
    const victoryTag = `victory-${found.id}`;
    const alreadyNotified =
      Boolean(found.deliveredNotified) ||
      deliveredVictoryLockIds.has(found.id) ||
      hasSentVictoryTag(victoryTag) ||
      hasDeliveredHistory;
    found.deliveredNotified = true;
    deliveredVictoryLockIds.add(found.id);
    markSentVictoryTag(victoryTag);
    if (!hasDeliveredHistory) {
      appendOrderHistory(found, {
        type: "delivered",
        actorId: actor?.actorId || "system",
        actorName: actor?.actorName || "Système / Livraison",
        summary: `🎉 Colis Livré et encaissé (${found.total.toLocaleString("fr-DZ")} DA)${found.confirmedByName ? ` — Commission validée pour ${found.confirmedByName}` : ""}`,
      });
    }
    const prefs = getNotificationPreferences();
    if (prefs.notifyLivre && !alreadyNotified) {
      const deepUrl = `/admin?section=transferred&orderId=${encodeURIComponent(found.id)}`;
      void sendAdminPushNotification({
        title: "🎉 COLIS LIVRÉ : Succès !",
        body: `Colis #${found.id} pour ${found.customer} (${found.total.toLocaleString("fr-DZ")} DZD) a été livré !`,
        icon: "/icons/icon-192x192.png",
        badge: "/icons/icon-192x192.png",
        tag: `victory-${found.id}`,
        type: "victory",
        data: {
          url: deepUrl,
          section: "transferred",
          orderId: found.id,
          sound: "/sounds/victory-delivered.wav",
          type: "victory",
        },
      });
    }
  } else if (isDelivered && wasDelivered && deliveredAtIso) {
    const cleanIso = sanitizeDeliveredIso(deliveredAtIso);
    const existingMs = found.deliveredAt ? Date.parse(found.deliveredAt) : NaN;
    const cleanMs = Date.parse(cleanIso);
    const isSystemCorrection = actor?.actorId === "system" || actor?.actorId === "webhook";
    if (
      !Number.isFinite(existingMs) ||
      (isSystemCorrection ? Math.abs(existingMs - cleanMs) > 60_000 : existingMs - cleanMs > 60_000)
    ) {
      found.deliveredAt = cleanIso;
    }
  } else if (!isDelivered) {
    found.deliveredAt = undefined;
    if (wasDelivered && actor) {
      const isSystemRevert =
        actor.actorId === "system" ||
        actor.actorId === "webhook" ||
        /correction/i.test(actor.actorName || "");
      found.deliveredNotified = false;
      deliveredVictoryLockIds.delete(found.id);
      clearSentVictoryTag(`victory-${found.id}`);
      appendOrderHistory(found, {
        type: "status_change",
        actorId: actor.actorId || "system",
        actorName: actor.actorName || "Sync Transporteur",
        summary: isSystemRevert
          ? "↩️ Correction auto : statut transporteur non livré"
          : "↩️ Statut Livré retiré manuellement",
        meta: {
          statusFrom: "livree",
          statusTo: found.status,
        },
      });
    }
  }
  saveStore();
  return found;
}

export async function restoreTransferredStatusFromCarrier(
  id: number,
  actor: { actorId: string; actorName: string }
) {
  await loadStore();
  const found = memoryOrders.find(order => order.dbId === id);
  if (!found || found.status === "transferee") return found ?? null;
  const prevLabel = STATUS_HUMAN_LABELS[found.status] || found.status;
  found.status = "transferee";
  appendOrderHistory(found, {
    type: "status_change",
    actorId: actor.actorId || "system",
    actorName: actor.actorName || "Sync Transporteur",
    summary: `Statut : ${prevLabel} ➔ Transférée E-com (Colis expédié/confirmé chez le transporteur)`,
  });
  saveStore();
  return found;
}

export function markMemoryOrderReturn(
  id: number,
  returnReceived: boolean = true,
  actor?: { actorId: string; actorName: string }
) {
  const found = memoryOrders.find(order => order.dbId === id);
  if (found) {
    found.returnReceived = returnReceived;
    found.returnReceivedAt = returnReceived ? new Date().toISOString() : undefined;
    appendOrderHistory(found, {
      type: "return",
      actorId: actor?.actorId || "owner",
      actorName: actor?.actorName || "Admin (Patron)",
      summary: returnReceived ? "↩️ Colis Retour reçu au dépôt" : "↩️ Marquage Retour annulé",
    });
    saveStore();
  }
  return found ? [found] : [];
}

export async function restoreClientBackupOrders(orders: Array<Partial<CheckoutOrder>>) {
  await loadStore();
  let added = 0;
  const existingIds = new Set(memoryOrders.map(o => o.id));
  for (const raw of orders) {
    if (!raw || !raw.id || raw.id === "MS-MW14EHHP-B39BD62352" || existingIds.has(raw.id)) continue;
    const dbId = nextMemoryOrderId++;
    memoryOrders.push({
      dbId,
      id: String(raw.id),
      createdAt: String(raw.createdAt || new Date().toISOString()),
      customer: String(raw.customer || "Cliente Miss Sensuelle"),
      phone: String(raw.phone || ""),
      productId: String(raw.productId || "p-007"),
      product: String(raw.product || "Abaya Royal Emerald × 1"),
      quantity: Number(raw.quantity || 1),
      total: Number(raw.total || 9600),
      color: String(raw.color || ""),
      size: String(raw.size || ""),
      delivery: raw.delivery === "office" ? "office" : "home",
      wilaya: String(raw.wilaya || ""),
      commune: String(raw.commune || ""),
      address: String(raw.address || ""),
      note: String(raw.note || ""),
      status: raw.status || "nouvelle",
    });
    existingIds.add(raw.id);
    added++;
  }
  if (added > 0) {
    ordersNeedDedup = true;
    memoryOrders.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    saveStore();
  }
  return { restored: added, total: memoryOrders.length };
}

export async function syncGoogleSheetOrders(sheetUrl?: string, force = false) {
  await loadStore();
  const prevIds = new Set(memoryOrders.map(o => o.id));
  const result = await importGoogleSheetToOrders(
    memoryOrders,
    saveStore,
    () => nextMemoryOrderId++,
    sheetUrl,
    force
  );
  if (result.added > 0) {
    let dispatchedAny = false;
    for (const o of memoryOrders) {
      if (!prevIds.has(o.id) && o.status === "nouvelle") {
        if (applyAutoDispatchIfEnabled(o)) dispatchedAny = true;
      }
    }
    if (dispatchedAny) saveStore();
    ordersNeedDedup = true;
  }
  return result;
}

let sheetAutoSyncTimer: NodeJS.Timeout | null = null;

export function startGoogleSheetAutoSync(intervalMs = 45000) {
  if (sheetAutoSyncTimer) return;
  console.log(`[GoogleSheet] Background auto-sync started (every ${intervalMs / 1000}s)`);
  const runTick = () => {
    if (getStoredSheetConfig().autoSync === false) return;
    syncGoogleSheetOrders(undefined, true)
      .then(res => {
        if (res.added > 0) {
          console.log(`[GoogleSheet] Auto-sync imported ${res.added} orders`);
        }
      })
      .catch(err => {
        console.warn("[GoogleSheet] Auto-sync error:", err instanceof Error ? err.message : err);
      });
  };
  setTimeout(runTick, 4000);
  sheetAutoSyncTimer = setInterval(runTick, intervalMs);
}

let postponedReminderTimer: NodeJS.Timeout | null = null;

export function startPostponedReminderScheduler(intervalMs = 25000) {
  if (postponedReminderTimer) return;
  postponedReminderTimer = setInterval(() => {
    try {
      const now = Date.now();
      let updatedAny = false;
      for (const order of memoryOrders) {
        if (
          order.status === "reportee" &&
          order.postponedUntil &&
          !order.postponedNotified
        ) {
          const targetMs = new Date(order.postponedUntil).getTime();
          if (Number.isFinite(targetMs) && targetMs <= now) {
            order.postponedNotified = true;
            updatedAny = true;
            void sendAdminPushNotification({
              title: "⏰ RAPPEL CLIENT À APPELER MAINTENANT !",
              body: `Commande #${order.id} — ${order.customer} (${order.phone})${order.postponedNote ? ` · Note : ${order.postponedNote}` : ""}`,
              icon: "/icons/icon-192x192.png",
              badge: "/icons/icon-192x192.png",
              tag: `reminder-${order.id}-${targetMs}`,
              type: "urgent_alert",
              data: {
                url: `/admin?section=dashboard&orderId=${encodeURIComponent(order.id)}`,
                section: "dashboard",
                sound: "/sounds/alert-urgent.wav",
                type: "urgent_alert",
                orderId: order.id,
              },
            });
          }
        }
      }
      if (updatedAny) {
        saveStore();
      }
    } catch {
      // Ignore background scheduler error
    }
  }, intervalMs);
}

startPostponedReminderScheduler();

export async function createAdminOrder(
  input: AdminCreateOrderInput,
  actor?: { actorId: string; actorName: string }
): Promise<CheckoutOrder> {
  const parsed = adminCreateOrderSchema.parse(input);
  await loadStore();

  const actorId = actor?.actorId || "owner";
  const actorName = actor?.actorName || "Admin (Patron)";
  const nowIso = new Date().toISOString();
  const number = orderNumber();
  const dbId = nextMemoryOrderId++;
  const normLoc = normalizeOrderLocation(parsed.wilaya, parsed.commune, parsed.address);
  const status = parsed.status || "confirmee";
  const resolvedStore = resolveOrderStoreMeta(parsed.storeId, parsed.productId ? [parsed.productId] : []);

  const createdOrder: CheckoutOrder = {
    dbId,
    id: number,
    createdAt: nowIso,
    customer: parsed.customer,
    phone: parsed.phone,
    productId: parsed.productId || "p-005",
    storeId: resolvedStore.storeId,
    storeName: parsed.storeName || resolvedStore.storeName,
    product: parsed.product,
    quantity: parsed.quantity,
    initialQuantity: parsed.quantity,
    total: parsed.total,
    color: parsed.color || "",
    size: parsed.size || "",
    delivery: parsed.delivery,
    wilaya: normLoc.wilaya,
    commune: normLoc.commune,
    address: normLoc.address,
    note: parsed.note || "",
    status,
    ...(actorId !== "owner"
      ? { assignedToId: actorId, assignedToName: actorName }
      : {}),
    ...(status === "confirmee"
      ? {
          confirmedById: actorId,
          confirmedByName: actorName,
          confirmedAt: nowIso,
        }
      : {}),
    history: [
      {
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        at: nowIso,
        type: "created",
        actorId,
        actorName,
        summary: `➕ Commande créée manuellement depuis l'administration par ${actorName} (${parsed.product} — ${parsed.total} DA)`,
      },
    ],
  };

  if (actorId === "owner" && createdOrder.status === "nouvelle" && !createdOrder.assignedToId) {
    applyAutoDispatchIfEnabled(createdOrder);
  }
  memoryOrders.unshift(createdOrder);
  ordersNeedDedup = true;

  appendStaffActivityLog({
    at: nowIso,
    actorId,
    actorName,
    orderDbId: dbId,
    orderId: number,
    customer: createdOrder.customer,
    phone: createdOrder.phone,
    type: "created",
    summary: `➕ Création manuelle de la commande #${number} (${createdOrder.product} — ${createdOrder.total} DA)`,
  });

  saveStore();
  void pushOrderToGoogleSheet(createdOrder).catch(() => {});
  return createdOrder;
}

export async function updateCheckoutOrderDetails(
  input: UpdateOrderDetailsInput,
  fallbackActor?: { actorId: string; actorName: string }
) {
  const parsed = updateOrderDetailsSchema.parse(input);
  const db = await getDb();
  if (!db) {
    await loadStore();
    const found =
      (parsed.orderId ? memoryOrders.find(order => order.id === parsed.orderId) : undefined) ??
      memoryOrders.find(order => order.dbId === parsed.id);
    if (!found) throw new CheckoutValidationError("Commande introuvable");

    const actorId = parsed.actorId || fallbackActor?.actorId || "owner";
    const actorName = parsed.actorName || fallbackActor?.actorName || "Admin (Patron)";

    if (found.initialQuantity === undefined) {
      found.initialQuantity = found.quantity || 1;
    }

    const changes: OrderHistoryChange[] = [];
    const checkDiff = (field: string, label: string, beforeVal: unknown, afterVal: unknown) => {
      const b = String(beforeVal ?? "").trim();
      const a = String(afterVal ?? "").trim();
      if (b !== a) {
        changes.push({ field, label, before: b || "—", after: a || "—" });
      }
    };

    checkDiff("customer", "Client(e)", found.customer, parsed.customer);
    checkDiff("phone", "Téléphone", found.phone, parsed.phone);
    checkDiff("product", "Produit", found.product, parsed.product);
    checkDiff("quantity", "Quantité", found.quantity, parsed.quantity);
    checkDiff("total", "Total (DA)", `${found.total} DA`, `${parsed.total} DA`);
    checkDiff("color", "Couleur", found.color, parsed.color);
    checkDiff("size", "Taille", found.size, parsed.size);
    checkDiff(
      "delivery",
      "Livraison",
      found.delivery === "office" ? "Stop Desk" : "À domicile",
      parsed.delivery === "office" ? "Stop Desk" : "À domicile"
    );
    checkDiff("wilaya", "Wilaya", found.wilaya, parsed.wilaya);
    checkDiff("commune", "Commune", found.commune, parsed.commune);
    checkDiff("address", "Adresse", found.address, parsed.address);
    checkDiff("note", "Note", found.note, parsed.note);

    const prevQty = found.quantity || 1;
    const isCrossSell = parsed.product.includes(" + ") && !found.product.includes(" + ");
    const isUpsellPack = isCrossSell || (parsed.quantity >= 2 && (found.initialQuantity || 1) === 1 && parsed.quantity > prevQty);

    found.customer = parsed.customer;
    found.phone = parsed.phone;
    if (parsed.productId) found.productId = parsed.productId;
    found.product = parsed.product;
    found.quantity = parsed.quantity;
    found.total = parsed.total;
    found.color = parsed.color;
    found.size = parsed.size;
    found.delivery = parsed.delivery;
    found.wilaya = parsed.wilaya;
    found.commune = parsed.commune;
    found.address = parsed.address;
    found.note = parsed.note;
    found.assignedToId = actorId;
    found.assignedToName = actorName;

    if (isUpsellPack || (parsed.quantity >= 2 && (found.initialQuantity || 1) === 1 && !found.upsellById)) {
      found.upsellById = actorId;
      found.upsellByName = actorName;
    }

    if (changes.length > 0) {
      const summaryParts = changes.map(c => `${c.label}: ${c.before} ➔ ${c.after}`);
      const summary = isCrossSell
        ? `🛍️ Cross-Sell (2ème produit ajouté) & modification (${summaryParts.join(" · ")})`
        : isUpsellPack
          ? `🔥 Upsell Pack Duo & modification (${summaryParts.join(" · ")})`
          : `✏️ Modification : ${summaryParts.join(" · ")}`;
      appendOrderHistory(found, {
        type: "edit",
        actorId,
        actorName,
        summary,
        changes,
        meta: { upsellPack: isUpsellPack },
      });
    }

    saveStore();
    return { ...found };
  }
  await db.transaction(async tx => {
    await tx.update(storeOrders).set({
      customerName: parsed.customer,
      phone: parsed.phone,
      wilaya: parsed.wilaya,
      commune: parsed.commune,
      address: parsed.address,
      note: parsed.note || null,
      total: parsed.total,
    }).where(eq(storeOrders.id, parsed.id));

    const existingItems = await tx.select().from(storeOrderItems).where(eq(storeOrderItems.orderId, parsed.id));
    if (existingItems.length > 0) {
      const unitPrice = Math.round(parsed.total / Math.max(1, parsed.quantity));
      await tx.update(storeOrderItems).set({
        productName: parsed.product.replace(/\s*×\s*\d+$/, ""),
        quantity: parsed.quantity,
        unitPrice,
      }).where(eq(storeOrderItems.id, existingItems[0].id));
    }

    const sessions = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.orderId, parsed.id));
    if (sessions[0]?.payload) {
      const oldPayload = checkoutPayloadSchema.safeParse(sessions[0].payload);
      if (oldPayload.success) {
        const nextPayload: CheckoutPayload = {
          ...oldPayload.data,
          customer: parsed.customer,
          phone: parsed.phone,
          wilaya: parsed.wilaya,
          commune: parsed.commune,
          address: parsed.address,
          note: parsed.note,
          delivery: parsed.delivery,
          items: oldPayload.data.items.map((item, idx) => idx === 0 ? {
            ...item,
            productId: parsed.productId || item.productId,
            quantity: parsed.quantity,
            color: parsed.color,
            size: parsed.size,
          } : item),
        };
        await tx.update(storeCheckoutSessions).set({ payload: nextPayload, updatedAt: new Date() })
          .where(eq(storeCheckoutSessions.id, sessions[0].id));
      }
    }
  });
  const all = await listCheckoutOrders();
  return all.find(o => o.dbId === parsed.id) ?? null;
}

export class CheckoutValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "CheckoutValidationError";
  }
}

function validationMessage(error: unknown) {
  if (error && typeof error === "object" && "issues" in error) {
    const issue = (error as { issues?: Array<{ message?: string }> }).issues?.[0];
    if (issue?.message) return issue.message;
  }
  return "Données de commande invalides";
}

function parsePayload(input: unknown): CheckoutPayload {
  const result = checkoutPayloadSchema.safeParse(input);
  if (!result.success) throw new CheckoutValidationError(validationMessage(result.error));
  return result.data;
}

function normalizePhone(phone: string) {
  return phone.replace(/[ .()\-]/g, "");
}

const ABANDONED_REAL_ORDER_LOOKBACK_MS = 24 * 60 * 60 * 1000;

function mergeDraftPayloads(incoming: CheckoutPayload, existing?: CheckoutPayload | null): CheckoutPayload {
  if (!existing) return incoming;
  return {
    ...incoming,
    customer: incoming.customer?.trim() ? incoming.customer : existing.customer,
    wilaya: incoming.wilaya?.trim() ? incoming.wilaya : existing.wilaya,
    commune: incoming.commune?.trim() ? incoming.commune : existing.commune,
    address: incoming.address?.trim() ? incoming.address : existing.address,
    note: incoming.note?.trim() ? incoming.note : existing.note,
    storeId: incoming.storeId || existing.storeId,
    storeSlug: incoming.storeSlug || existing.storeSlug,
    items: incoming.items?.length ? incoming.items : existing.items,
  };
}

function findDuplicateMemoryDraftByClient(
  payload: CheckoutPayload,
  excludeSessionId?: number
): MemorySession | undefined {
  const clientKey = getAbandonedClientKey({
    phone: payload.phone,
    customer: payload.customer,
    wilaya: payload.wilaya,
  });
  if (!clientKey || !clientKey.startsWith("phone:")) return undefined;
  let newest: MemorySession | undefined;
  for (const session of memorySessions.values()) {
    if (session.state !== "draft" || !session.payload) continue;
    if (excludeSessionId && session.id === excludeSessionId) continue;
    if (getAbandonedClientKey(session.payload) === clientKey) {
      if (!newest || session.updatedAt.getTime() > newest.updatedAt.getTime()) {
        newest = session;
      }
    }
  }
  return newest;
}

function discardDuplicateMemoryDraftsForPhone(phone: string, excludeSessionId?: number): number {
  const phoneKey = normalizeClientPhoneKey(phone);
  if (!phoneKey) return 0;
  let removed = 0;
  const now = new Date();
  for (const session of memorySessions.values()) {
    if (session.state !== "draft" || !session.payload) continue;
    if (excludeSessionId && session.id === excludeSessionId) continue;
    if (normalizeClientPhoneKey(session.payload.phone) === phoneKey) {
      session.state = "discarded";
      session.updatedAt = now;
      removed += 1;
    }
  }
  return removed;
}

async function discardDuplicateDbDraftsForPhone(
  dbLike: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "update">,
  phone: string,
  excludeSessionId?: number
): Promise<number> {
  const phoneKey = normalizeClientPhoneKey(phone);
  if (!phoneKey) return 0;
  const drafts = await dbLike
    .select()
    .from(storeCheckoutSessions)
    .where(eq(storeCheckoutSessions.state, "draft"));
  const duplicateIds: number[] = [];
  for (const draft of drafts) {
    if (excludeSessionId && draft.id === excludeSessionId) continue;
    const parsed = draft.payload ? checkoutPayloadSchema.safeParse(draft.payload) : null;
    if (parsed?.success && normalizeClientPhoneKey(parsed.data.phone) === phoneKey) {
      duplicateIds.push(draft.id);
    }
  }
  if (duplicateIds.length === 0) return 0;
  await dbLike
    .update(storeCheckoutSessions)
    .set({ state: "discarded", updatedAt: new Date() })
    .where(inArray(storeCheckoutSessions.id, duplicateIds));
  return duplicateIds.length;
}

/** Shared payload validation used by both tRPC and the three HTTP handlers. */
export function validateFullCheckoutPayload(input: unknown): CheckoutPayload {
  const payload = parsePayload(input);
  const phone = normalizePhone(payload.phone);
  if (!payload.customer) throw new CheckoutValidationError("Le nom est obligatoire");
  if (!phone || !/^(?:\+213|0)[567]\d{8}$/.test(phone)) {
    throw new CheckoutValidationError("Numéro de téléphone algérien invalide");
  }
  if (!payload.wilaya) throw new CheckoutValidationError("La wilaya est obligatoire");
  if (!payload.commune) throw new CheckoutValidationError("La commune est obligatoire");
  for (const item of payload.items) {
    if ((payload.source === "abaya" || payload.source === "coat") && (!item.size || !item.color)) {
      throw new CheckoutValidationError("La taille et la couleur sont obligatoires");
    }
  }
  return { ...payload, phone };
}

function hasMeaningfulPartialInput(payload: CheckoutPayload) {
  return [payload.customer, payload.phone, payload.wilaya, payload.commune, payload.address, payload.note]
    .some(value => value.trim().length > 0)
    || payload.items.some(item => item.color.trim().length > 0 || item.size.trim().length > 0);
}

function tokenHash(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function requireDatabase() {
  return getDb().then(db => {
    if (!db) throw new Error("Database is not available");
    return db;
  });
}

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Transaction = Database extends { transaction: (fn: infer F) => unknown }
  ? F extends (tx: infer T) => unknown ? T : never
  : never;

function getCanonicalProduct(productId: string) {
  const customList = getServerCatalogProducts() as Array<(typeof products)[number]>;
  if (Array.isArray(customList) && customList.length > 0) {
    const foundCustom = customList.find(
      p => p && (p.id === productId || p.slug === productId)
    );
    if (foundCustom) {
      return {
        ...foundCustom,
        price: Number(foundCustom.price) || 0,
        packPrice: foundCustom.packPrice ? Number(foundCustom.packPrice) : undefined,
        stock: Number(foundCustom.stock) || 10,
      };
    }
  }
  const builtIn = canonicalProducts.get(productId) ?? canonicalSlugs.get(productId);
  if (builtIn) return builtIn;
  if (productId && productId.startsWith("p-")) {
    return {
      id: productId,
      slug: productId,
      name: `Produit (${productId})`,
      category: "mode" as const,
      categoryLabel: "Mode femme",
      price: 4500,
      description: "",
      details: [],
      colors: [],
      image: "",
      accent: "#ec4899",
      stock: 20,
    };
  }
  return undefined;
}

async function ensureApprovedBaseline(tx: Transaction, productId: string) {
  const canonical = getCanonicalProduct(productId);
  if (!canonical || !APPROVED_BASELINE_IDS.has(canonical.id)) return;
  const existing = await tx.select().from(storeProducts).where(eq(storeProducts.slug, canonical.slug)).limit(1);
  if (existing.length > 0) return;
  await tx.insert(storeProducts).values({
    slug: canonical.slug,
    name: canonical.name,
    category: canonical.category,
    categoryLabel: canonical.categoryLabel,
    description: canonical.description,
    image: canonical.image,
    price: canonical.price,
    oldPrice: canonical.oldPrice ?? null,
    stock: canonical.stock,
    isActive: 1,
  });
}

async function resolveProducts(tx: Transaction, payload: CheckoutPayload) {
  const resolved: Array<{ item: CheckoutPayload["items"][number]; product: StoreProduct }> = [];
  for (const item of payload.items) {
    const canonical = getCanonicalProduct(item.productId);
    if (canonical && APPROVED_BASELINE_IDS.has(canonical.id)) await ensureApprovedBaseline(tx, canonical.id);
    const slug = canonical?.slug ?? item.productId;
    const rows = await tx.select().from(storeProducts).where(and(eq(storeProducts.slug, slug), eq(storeProducts.isActive, 1))).limit(1);
    const product = rows[0];
    if (!product) throw new CheckoutValidationError("Produit indisponible ou inconnu");
    resolved.push({ item, product });
  }
  return resolved;
}

function orderNumber() {
  return `MS-${Date.now().toString(36).toUpperCase()}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

function sessionOrderResult(order: { id: number; orderNumber: string; total: number }): SubmitOrderResult {
  return { orderId: order.id, orderNumber: order.orderNumber, total: order.total, created: false };
}

export async function saveCheckoutDraft(input: SaveDraftInput): Promise<{ sessionId: number; accepted: boolean }> {
  const parsed = saveDraftSchema.safeParse(input);
  if (!parsed.success) throw new CheckoutValidationError(validationMessage(parsed.error));
  const { token, revision, consent, payload } = parsed.data;
  if (!consent) throw new CheckoutValidationError("Le consentement est obligatoire");
  if (!hasMeaningfulPartialInput(payload)) return { sessionId: 0, accepted: false };
  const hash = tokenHash(token);
  const db = await getDb();
  if (!db) {
    await loadStore();
    const current = memorySessions.get(hash);
    const now = new Date();
    if (current) {
      // A draft purged for lacking a phone number comes back to life as soon as the visitor keeps typing.
      if (current.state === "purged" && revision > current.revision) {
        current.state = "draft";
        current.consentedAt = null;
      }
      if (current.state !== "draft" || revision <= current.revision) return { sessionId: current.id, accepted: false };
      current.payload = mergeDraftPayloads(payload, current.payload);
      current.revision = revision;
      current.consentedAt = current.consentedAt ?? now;
      current.updatedAt = now;
      discardDuplicateMemoryDraftsForPhone(current.payload.phone, current.id);
      saveStore();
      return { sessionId: current.id, accepted: true };
    }
    const existingByClient = findDuplicateMemoryDraftByClient(payload);
    if (existingByClient) {
      const merged = mergeDraftPayloads(payload, existingByClient.payload);
      memorySessions.delete(existingByClient.tokenHash);
      existingByClient.tokenHash = hash;
      existingByClient.payload = merged;
      existingByClient.revision = revision;
      existingByClient.consentedAt = existingByClient.consentedAt ?? now;
      existingByClient.updatedAt = now;
      memorySessions.set(hash, existingByClient);
      discardDuplicateMemoryDraftsForPhone(merged.phone, existingByClient.id);
      saveStore();
      return { sessionId: existingByClient.id, accepted: true };
    }
    const created: MemorySession = {
      id: nextMemorySessionId++,
      tokenHash: hash,
      state: "draft",
      payload,
      revision,
      orderId: null,
      recoveryStatus: "new",
      consentedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    memorySessions.set(hash, created);
    saveStore();
    return { sessionId: created.id, accepted: true };
  }
  return db.transaction(async tx => {
    const locked = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.tokenHash, hash)).for("update");
    const current = locked[0];
    if (current) {
      if (current.state !== "draft" || revision <= current.revision) return { sessionId: current.id, accepted: false };
      const existingParsed = current.payload ? checkoutPayloadSchema.safeParse(current.payload) : null;
      const merged = mergeDraftPayloads(payload, existingParsed?.success ? existingParsed.data : null);
      await tx.update(storeCheckoutSessions).set({
        payload: merged,
        revision,
        consentedAt: current.consentedAt ?? new Date(),
        updatedAt: new Date(),
      }).where(eq(storeCheckoutSessions.id, current.id));
      await discardDuplicateDbDraftsForPhone(tx, merged.phone, current.id);
      return { sessionId: current.id, accepted: true };
    }
    const clientPhoneKey = normalizeClientPhoneKey(payload.phone);
    if (clientPhoneKey) {
      const allDrafts = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.state, "draft")).orderBy(desc(storeCheckoutSessions.updatedAt));
      const matchedDraft = allDrafts.find(row => {
        const p = row.payload ? checkoutPayloadSchema.safeParse(row.payload) : null;
        return p?.success && normalizeClientPhoneKey(p.data.phone) === clientPhoneKey;
      });
      if (matchedDraft) {
        const matchedParsed = checkoutPayloadSchema.safeParse(matchedDraft.payload);
        const merged = mergeDraftPayloads(payload, matchedParsed.success ? matchedParsed.data : null);
        await tx.update(storeCheckoutSessions).set({
          tokenHash: hash,
          payload: merged,
          revision,
          consentedAt: matchedDraft.consentedAt ?? new Date(),
          updatedAt: new Date(),
        }).where(eq(storeCheckoutSessions.id, matchedDraft.id));
        await discardDuplicateDbDraftsForPhone(tx, merged.phone, matchedDraft.id);
        return { sessionId: matchedDraft.id, accepted: true };
      }
    }
    const result = await tx.insert(storeCheckoutSessions).values({
      tokenHash: hash,
      state: "draft",
      payload,
      revision,
      consentedAt: new Date(),
    });
    return { sessionId: Number(result[0].insertId), accepted: true };
  });
}

function computeLineTotal(slugOrId: string, unitPrice: number, quantity: number) {
  const customProd = getCanonicalProduct(slugOrId);
  if (customProd?.packPrice && customProd.packPrice > 0 && quantity >= 2) {
    const pairs = Math.floor(quantity / 2);
    const singles = quantity % 2;
    return pairs * customProd.packPrice + singles * unitPrice;
  }
  if ((slugOrId === "p-008" || slugOrId === "doudoune-hiver-luxe") && quantity === 2) {
    return 12900;
  }
  if ((slugOrId === "p-005" || slugOrId === "extensions-silk-wave" || slugOrId === "extensions-cheveux") && quantity === 2) {
    return 4700;
  }
  return unitPrice * quantity;
}

function extractClientIpFromReq(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  const raw = typeof xff === "string" ? xff.split(",")[0]?.trim() : Array.isArray(xff) ? xff[0]?.trim() : "";
  return raw || req.ip || req.socket.remoteAddress || "";
}

const recentMetaCapiByPhoneProduct = new Map<string, number>();
const META_CAPI_PHONE_PRODUCT_DEDUP_MS = 15 * 60 * 1000;

function dispatchOrderMetaCapiPurchase(params: {
  orderNumber: string;
  totalDzd: number;
  productIds: string[];
  numItems: number;
  phone: string;
  customer: string;
  wilaya: string;
  commune: string;
  attribution: ReturnType<typeof resolveOrderAttribution>;
  sourceUrl?: string;
  clientIp?: string;
  userAgent?: string;
  targetOrder?: CheckoutOrder;
}) {
  const cleanPhone = params.phone.replace(/[\s\-\.]/g, "").replace(/^(\+213|00213)/, "0");
  const primaryProd = params.productIds[0] || "store-product";
  const dedupKey = `${cleanPhone}:${primaryProd}`;
  const nowMs = Date.now();
  const prevSentAt = recentMetaCapiByPhoneProduct.get(dedupKey);
  if (cleanPhone && prevSentAt && nowMs - prevSentAt < META_CAPI_PHONE_PRODUCT_DEDUP_MS) {
    return;
  }
  if (cleanPhone) {
    recentMetaCapiByPhoneProduct.set(dedupKey, nowMs);
  }
  void sendMetaCapiPurchaseEvent({
    orderNumber: params.orderNumber,
    totalDzd: params.totalDzd,
    productIds: params.productIds,
    numItems: params.numItems,
    phone: params.phone,
    customer: params.customer,
    wilaya: params.wilaya,
    commune: params.commune,
    attribution: params.attribution,
    sourceUrl: params.sourceUrl,
    clientIp: params.clientIp,
    userAgent: params.userAgent,
  })
    .then(res => {
      if (!params.targetOrder || res.attempted === 0) return;
      const errMsg = res.results.find(r => !r.ok)?.error;
      params.targetOrder.attribution = {
        ...params.attribution,
        capiSent: res.sentCount > 0,
        capiPixels: res.sentCount,
        ...(errMsg && res.sentCount === 0 ? { capiError: errMsg } : {}),
      };
      saveStore();
    })
    .catch(() => {
      // Non-blocking telemetry
    });
}

export type CheckoutRequestContext = {
  clientIp?: string;
  userAgent?: string;
  referer?: string;
};

export async function submitCheckoutOrder(
  input: SubmitOrderInput,
  reqContext?: CheckoutRequestContext
): Promise<SubmitOrderResult> {
  const parsed = submitOrderSchema.safeParse(input);
  if (!parsed.success) throw new CheckoutValidationError(validationMessage(parsed.error));
  const rawTracking = parsed.data.payload.tracking;
  const payload = validateFullCheckoutPayload(parsed.data.payload);
  const hash = tokenHash(parsed.data.token);
  const attribution = resolveOrderAttribution(rawTracking, reqContext?.referer);
  const db = await getDb();
  if (!db) {
    await loadStore();
    const current = memorySessions.get(hash);
    if (current?.state === "discarded") throw new CheckoutValidationError("Cette session a été annulée");
    if (current?.state === "submitted" && current.orderId) {
      const existing = memoryOrders.find(o => o.dbId === current.orderId);
      if (existing) return sessionOrderResult({ id: existing.dbId, orderNumber: existing.id, total: existing.total });
    }
    // Deduplication guard: block rapid duplicate submissions for the same customer/phone within 5 minutes
    const cleanPhone = payload.phone.replace(/[\s\-\.]/g, "").replace(/^(\+213|00213)/, "0");
    const recentCutoff = Date.now() - 5 * 60 * 1000;
    const targetProductId = payload.items[0]?.productId;
    const existingRecent = memoryOrders.find(o => {
      const orderTime = new Date(o.createdAt).getTime();
      if (orderTime < recentCutoff) return false;
      const oPhone = o.phone.replace(/[\s\-\.]/g, "").replace(/^(\+213|00213)/, "0");
      return oPhone === cleanPhone && (!targetProductId || o.productId === targetProductId);
    });
    if (existingRecent) {
      return sessionOrderResult({ id: existingRecent.dbId, orderNumber: existingRecent.id, total: existingRecent.total });
    }
    const resolved = payload.items.map(item => {
      const product = getCanonicalProduct(item.productId);
      if (!product) throw new CheckoutValidationError("Produit indisponible ou inconnu");
      return { item, product };
    });
    const shippingFee = await computeShippingFee(payload);
    const total = shippingFee + resolved.reduce((sum, row) => sum + computeLineTotal(row.product.id, row.product.price, row.item.quantity), 0);
    const number = orderNumber();
    const orderId = nextMemoryOrderId++;
    const now = new Date();
    const normLoc = normalizeOrderLocation(payload.wilaya, payload.commune, payload.address);
    const totalQuantity = resolved.reduce((sum, { item }) => sum + item.quantity, 0);
    const resolvedStore = resolveOrderStoreMeta(
      payload.storeId || payload.storeSlug,
      resolved.map(row => row.product.id),
    );
    const createdOrder: CheckoutOrder = {
      dbId: orderId,
      id: number,
      createdAt: now.toISOString(),
      customer: payload.customer,
      phone: payload.phone,
      productId: resolved[0]?.product.id ?? payload.items[0]?.productId ?? "p-007",
      storeId: resolvedStore.storeId,
      storeName: resolvedStore.storeName,
      product: resolved.map(({ item, product }) => `${product.name} × ${item.quantity}`).join(", "),
      quantity: totalQuantity,
      total,
      color: payload.items.map(item => item.color).filter(Boolean).join(", "),
      size: payload.items.map(item => item.size).filter(Boolean).join(", "),
      delivery: payload.delivery,
      wilaya: normLoc.wilaya,
      commune: normLoc.commune,
      address: normLoc.address,
      note: payload.note ?? "",
      status: "nouvelle",
      attribution: { ...attribution, eventId: attribution.eventId || `purchase_${number}` },
    };
    memoryOrders.unshift(createdOrder);
    applyAutoDispatchIfEnabled(createdOrder);
    ordersNeedDedup = true;
    discardDuplicateMemoryDraftsForPhone(payload.phone, current?.id);
    if (current) {
      current.state = "submitted";
      current.payload = payload;
      current.orderId = orderId;
      current.updatedAt = now;
    } else {
      memorySessions.set(hash, {
        id: nextMemorySessionId++,
        tokenHash: hash,
        state: "submitted",
        payload,
        revision: 0,
        orderId,
        recoveryStatus: "new",
        consentedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    saveStore();
    dispatchOrderMetaCapiPurchase({
      orderNumber: number,
      totalDzd: total,
      productIds: resolved.map(({ item }) => item.productId),
      numItems: totalQuantity,
      phone: payload.phone,
      customer: payload.customer,
      wilaya: normLoc.wilaya,
      commune: normLoc.commune,
      attribution: createdOrder.attribution!,
      sourceUrl: rawTracking?.sourceUrl || reqContext?.referer,
      clientIp: reqContext?.clientIp,
      userAgent: reqContext?.userAgent,
      targetOrder: createdOrder,
    });
    if (getNotificationPreferences().notifyNewOrder) {
      void sendAdminPushNotification({
        title: "🛍️ Nouvelle Commande Reçue ! 💰",
        body: `${payload.customer} (${payload.phone}) · ${total.toLocaleString("fr-DZ")} DZD · ${payload.wilaya}`,
        icon: "/icons/icon-192x192.png",
        badge: "/icons/icon-192x192.png",
        tag: `order-${number}`,
        type: "new_order",
        data: { url: `/admin?section=dashboard&orderId=${encodeURIComponent(number)}`, section: "dashboard", orderId: number, sound: "/sounds/shopify-chaching.mp3", type: "new_order" },
      });
    }
    return { orderId, orderNumber: number, total, created: true };
  }
  return db.transaction(async tx => {
    const locked = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.tokenHash, hash)).for("update");
    const current = locked[0];
    if (current?.state === "discarded") throw new CheckoutValidationError("Cette session a été annulée");
    if (current?.state === "submitted" && current.orderId) {
      const existing = await tx.select({ id: storeOrders.id, orderNumber: storeOrders.orderNumber, total: storeOrders.total })
        .from(storeOrders).where(eq(storeOrders.id, current.orderId)).limit(1);
      if (existing[0]) return sessionOrderResult(existing[0]);
    }

    const resolved = await resolveProducts(tx, payload);
    const shippingFee = await computeShippingFee(payload);
    const total = shippingFee + resolved.reduce((sum, row) => sum + computeLineTotal(row.product.slug, row.product.price, row.item.quantity), 0);
    const number = orderNumber();
    const orderInsert = await tx.insert(storeOrders).values({
      orderNumber: number,
      customerName: payload.customer,
      phone: payload.phone,
      wilaya: payload.wilaya,
      commune: payload.commune,
      address: payload.address,
      note: payload.note || null,
      total,
      status: "nouvelle",
    });
    const orderId = Number(orderInsert[0].insertId);
    await tx.insert(storeOrderItems).values(resolved.map(({ item, product }) => ({
      orderId,
      productId: product.id,
      productName: product.name,
      unitPrice: product.price,
      quantity: item.quantity,
    })));

    if (current) {
      await tx.update(storeCheckoutSessions).set({
        state: "submitted",
        payload,
        orderId,
        updatedAt: new Date(),
      }).where(eq(storeCheckoutSessions.id, current.id));
    } else {
      await tx.insert(storeCheckoutSessions).values({
        tokenHash: hash,
        state: "submitted",
        payload,
        revision: 0,
        orderId,
        consentedAt: new Date(),
      });
    }
    await discardDuplicateDbDraftsForPhone(tx, payload.phone, current?.id);
    if (getNotificationPreferences().notifyNewOrder) {
      void sendAdminPushNotification({
        title: "🛍️ Nouvelle Commande Reçue ! 💰",
        body: `${payload.customer} (${payload.phone}) · ${total.toLocaleString("fr-DZ")} DZD · ${payload.wilaya}`,
        icon: "/icons/icon-192x192.png",
        badge: "/icons/icon-192x192.png",
        tag: `order-${number}`,
        type: "new_order",
        data: { url: `/admin?section=dashboard&orderId=${encodeURIComponent(number)}`, section: "dashboard", orderId: number, sound: "/sounds/shopify-chaching.mp3", type: "new_order" },
      });
    }
    dispatchOrderMetaCapiPurchase({
      orderNumber: number,
      totalDzd: total,
      productIds: resolved.map(({ item }) => item.productId),
      numItems: resolved.reduce((sum, { item }) => sum + item.quantity, 0),
      phone: payload.phone,
      customer: payload.customer,
      wilaya: payload.wilaya,
      commune: payload.commune,
      attribution: { ...attribution, eventId: attribution.eventId || `purchase_${number}` },
      sourceUrl: rawTracking?.sourceUrl || reqContext?.referer,
      clientIp: reqContext?.clientIp,
      userAgent: reqContext?.userAgent,
    });
    return { orderId, orderNumber: number, total, created: true };
  });
}

export async function discardCheckoutDraft(input: DiscardDraftInput): Promise<{ discarded: boolean }> {
  const parsed = discardDraftSchema.safeParse(input);
  if (!parsed.success) throw new CheckoutValidationError(validationMessage(parsed.error));
  const hash = tokenHash(parsed.data.token);
  const db = await getDb();
  if (!db) {
    await loadStore();
    const current = memorySessions.get(hash);
    if (!current || current.state !== "draft" || parsed.data.revision < current.revision) return { discarded: false };
    current.state = "discarded";
    current.payload = null;
    current.consentedAt = null;
    current.updatedAt = new Date();
    saveStore();
    return { discarded: true };
  }
  return db.transaction(async tx => {
    const locked = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.tokenHash, hash)).for("update");
    const current = locked[0];
    if (!current || current.state !== "draft" || parsed.data.revision < current.revision) return { discarded: false };
    await tx.update(storeCheckoutSessions).set({ state: "discarded", payload: null, consentedAt: null, updatedAt: new Date() })
      .where(eq(storeCheckoutSessions.id, current.id));
    return { discarded: true };
  });
}

function iso(value: Date) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function listCheckoutOrders(): Promise<CheckoutOrder[]> {
  const db = await getDb();
  if (!db) {
    await loadStore();
    if (ordersNeedDedup) {
      const dedup = autoDeduplicateOrders(memoryOrders);
      if (dedup.removed > 0) saveStore();
      ordersNeedDedup = false;
    }
    const trackingByOrderId = new Map<number, CheckoutPayload["tracking"]>();
    for (const s of memorySessions.values()) {
      if (s.orderId && s.payload?.tracking) {
        trackingByOrderId.set(s.orderId, s.payload.tracking);
      }
    }
    return memoryOrders.map(o => {
      if (o.attribution && o.attribution.channel !== "direct") return o;
      const trk = trackingByOrderId.get(o.dbId);
      if (!trk) return o;
      const resolved = resolveOrderAttribution(trk);
      if (resolved.channel === "direct" && o.attribution) return o;
      return { ...o, attribution: { ...(o.attribution ?? {}), ...resolved } };
    });
  }
  const orders = await db.select().from(storeOrders).orderBy(desc(storeOrders.createdAt));
  if (!orders.length) return [];
  const orderIds = orders.map(order => order.id);
  const items = await db.select().from(storeOrderItems).where(inArray(storeOrderItems.orderId, orderIds));
  const sessions = await db.select().from(storeCheckoutSessions).where(inArray(storeCheckoutSessions.orderId, orderIds));
  const byOrder = new Map<number, typeof items>();
  for (const item of items) byOrder.set(item.orderId, [...(byOrder.get(item.orderId) ?? []), item]);
  const sessionByOrder = new Map<number, CheckoutPayload>();
  for (const s of sessions) {
    if (s.orderId && s.payload) {
      const parsed = checkoutPayloadSchema.safeParse(s.payload);
      if (parsed.success) sessionByOrder.set(s.orderId, parsed.data);
    }
  }
  const memByOrderId = new Map(memoryOrders.map(m => [m.id, m]));
  return orders.map(order => {
    const orderItems = byOrder.get(order.id) ?? [];
    const payload = sessionByOrder.get(order.id);
    const mem = memByOrderId.get(order.orderNumber);
    return {
      dbId: order.id,
      id: order.orderNumber,
      createdAt: iso(order.createdAt),
      customer: order.customerName,
      phone: order.phone,
      productId: payload?.items[0]?.productId ?? "p-007",
      product: orderItems.map(item => `${item.productName} × ${item.quantity}`).join(", "),
      quantity: orderItems.reduce((sum, item) => sum + item.quantity, 0),
      total: order.total,
      color: payload?.items.map(i => i.color).filter(Boolean).join(", ") ?? "",
      size: payload?.items.map(i => i.size).filter(Boolean).join(", ") ?? "",
      delivery: payload?.delivery ?? "home",
      wilaya: order.wilaya,
      commune: order.commune,
      address: order.address,
      note: order.note ?? "",
      status: order.status,
      isDelivered: mem?.isDelivered,
      deliveredAt: mem?.deliveredAt,
      deliveredNotified: mem?.deliveredNotified,
      carrier: mem?.carrier,
      history: mem?.history,
      attribution: (() => {
        const sessionAttr = payload?.tracking ? resolveOrderAttribution(payload.tracking) : undefined;
        if (mem?.attribution && mem.attribution.channel !== "direct") return mem.attribution;
        if (sessionAttr && sessionAttr.channel !== "direct") return sessionAttr;
        return mem?.attribution ?? sessionAttr;
      })(),
    };
  });
}

const hasPhone = (phone: string | undefined | null) => /\d/.test(phone ?? "");
let lastAutoPurgeAt = 0;

/** Drafts that never received a phone number are useless for recovery: purge them (and hide fresh ones). */
export async function purgeAbandonedWithoutPhone(maxAgeMs = TEN_MINUTES) {
  const db = await getDb();
  const now = Date.now();
  if (!db) {
    await loadStore();
    let purged = 0;
    for (const session of memorySessions.values()) {
      if (session.state !== "draft" || (session.payload && hasPhone(session.payload.phone))) continue;
      if (now - session.updatedAt.getTime() < maxAgeMs) continue;
      session.state = "purged";
      session.payload = null;
      session.consentedAt = null;
      purged++;
    }
    if (purged) saveStore();
    return { purged };
  }
  const drafts = await db.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.state, "draft"));
  let purged = 0;
  for (const session of drafts) {
    const parsed = session.payload ? checkoutPayloadSchema.safeParse(session.payload) : null;
    if (parsed?.success && hasPhone(parsed.data.phone)) continue;
    if (now - new Date(session.updatedAt).getTime() < maxAgeMs) continue;
    await db.update(storeCheckoutSessions).set({ state: "discarded", payload: null, consentedAt: null, updatedAt: new Date() })
      .where(eq(storeCheckoutSessions.id, session.id));
    purged++;
  }
  return { purged };
}

/** Turn an abandoned draft into a real order (lenient: missing optional fields stay empty). */
export async function convertAbandonedToOrder(id: number): Promise<{ orderNumber: string; total: number }> {
  const db = await getDb();
  if (!db) {
    await loadStore();
    const session = Array.from(memorySessions.values()).find(s => s.id === id && s.state === "draft" && s.payload);
    if (!session || !session.payload) throw new CheckoutValidationError("Brouillon introuvable ou déjà transféré");
    const payload = session.payload;
    if (!hasPhone(payload.phone)) throw new CheckoutValidationError("Impossible : aucun numéro de téléphone");
    const shippingFee = await computeShippingFee(payload);
    const rows = payload.items.map(item => ({ item, product: getCanonicalProduct(item.productId) }));
    const total = shippingFee + rows.reduce((sum, { item, product }) => sum + (product ? computeLineTotal(product.id, product.price, item.quantity) : 0), 0);
    const number = orderNumber();
    const orderId = nextMemoryOrderId++;
    const now = new Date();
    const resolvedStore = resolveOrderStoreMeta(
      payload.storeId || payload.storeSlug,
      payload.items.map(i => i.productId),
    );
    const convertedOrder: CheckoutOrder = {
      dbId: orderId,
      id: number,
      createdAt: now.toISOString(),
      customer: payload.customer || "Cliente",
      phone: normalizePhone(payload.phone),
      productId: rows[0]?.product?.id ?? payload.items[0]?.productId ?? "p-007",
      storeId: resolvedStore.storeId,
      storeName: resolvedStore.storeName,
      product: rows.map(({ item, product }) => `${product?.name ?? item.productId} × ${item.quantity}`).join(", "),
      quantity: rows.reduce((sum, { item }) => sum + item.quantity, 0),
      total,
      color: payload.items.map(item => item.color).filter(Boolean).join(", "),
      size: payload.items.map(item => item.size).filter(Boolean).join(", "),
      delivery: payload.delivery,
      wilaya: payload.wilaya,
      commune: payload.commune,
      address: payload.address,
      note: [payload.note, "(transférée depuis commande abandonnée)"].filter(Boolean).join(" "),
      status: "nouvelle",
      attribution: resolveOrderAttribution(payload.tracking),
    };
    applyAutoDispatchIfEnabled(convertedOrder);
    memoryOrders.unshift(convertedOrder);
    ordersNeedDedup = true;
    session.state = "submitted";
    session.orderId = orderId;
    session.updatedAt = now;
    discardDuplicateMemoryDraftsForPhone(payload.phone, session.id);
    saveStore();
    return { orderNumber: number, total };
  }
  return db.transaction(async tx => {
    const locked = await tx.select().from(storeCheckoutSessions).where(eq(storeCheckoutSessions.id, id)).for("update");
    const session = locked[0];
    const parsed = session?.state === "draft" && session.payload ? checkoutPayloadSchema.safeParse(session.payload) : null;
    if (!session || !parsed?.success) throw new CheckoutValidationError("Brouillon introuvable ou déjà transféré");
    const payload = parsed.data;
    if (!hasPhone(payload.phone)) throw new CheckoutValidationError("Impossible : aucun numéro de téléphone");
    const resolved = await resolveProducts(tx, payload);
    const shippingFee = await computeShippingFee(payload);
    const total = shippingFee + resolved.reduce((sum, row) => sum + computeLineTotal(row.product.slug, row.product.price, row.item.quantity), 0);
    const number = orderNumber();
    const orderInsert = await tx.insert(storeOrders).values({
      orderNumber: number,
      customerName: payload.customer || "Cliente",
      phone: normalizePhone(payload.phone),
      wilaya: payload.wilaya,
      commune: payload.commune,
      address: payload.address,
      note: [payload.note, "(transférée depuis commande abandonnée)"].filter(Boolean).join(" "),
      total,
      status: "nouvelle",
    });
    const orderId = Number(orderInsert[0].insertId);
    await tx.insert(storeOrderItems).values(resolved.map(({ item, product }) => ({
      orderId,
      productId: product.id,
      productName: product.name,
      unitPrice: product.price,
      quantity: item.quantity,
    })));
    await tx.update(storeCheckoutSessions).set({ state: "submitted", orderId, updatedAt: new Date() })
      .where(eq(storeCheckoutSessions.id, session.id));
    await discardDuplicateDbDraftsForPhone(tx, payload.phone, session.id);
    return { orderNumber: number, total };
  });
}

export async function listAbandonedCheckouts(): Promise<AbandonedCheckout[]> {
  if (Date.now() - lastAutoPurgeAt >= 60_000) {
    lastAutoPurgeAt = Date.now();
    await purgeAbandonedWithoutPhone().catch(() => undefined);
  }
  const db = await getDb();
  if (!db) {
    await loadStore();
    const now = Date.now();
    const recentOrderByPhone = new Map<string, number>();
    for (const order of memoryOrders) {
      if (order.status === "annulee" || order.archived) continue;
      const phoneKey = normalizeClientPhoneKey(order.phone);
      if (!phoneKey) continue;
      const ts = new Date(order.createdAt).getTime();
      if (!Number.isFinite(ts) || now - ts > ABANDONED_REAL_ORDER_LOOKBACK_MS) continue;
      const prev = recentOrderByPhone.get(phoneKey) ?? 0;
      if (ts > prev) recentOrderByPhone.set(phoneKey, ts);
    }

    const mapped = Array.from(memorySessions.values())
      .filter(session => {
        if (session.state !== "draft" || !session.payload || !hasPhone(session.payload.phone)) return false;
        const phoneKey = normalizeClientPhoneKey(session.payload.phone);
        const orderTs = phoneKey ? recentOrderByPhone.get(phoneKey) : undefined;
        if (orderTs && orderTs >= session.createdAt.getTime() - 15 * 60 * 1000) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map(session => {
        const payload = session.payload!;
        const rows = payload.items.map(item => ({ item, product: getCanonicalProduct(item.productId) }));
        const resolvedStore = resolveOrderStoreMeta(
          payload.storeId || payload.storeSlug,
          payload.items.map(i => i.productId),
        );
        return {
          id: session.id,
          createdAt: iso(session.createdAt),
          updatedAt: iso(session.updatedAt),
          customer: payload.customer,
          phone: payload.phone,
          storeId: resolvedStore.storeId,
          storeName: resolvedStore.storeName,
          product: rows.map(row => row.product?.name ?? row.item.productId).join(", "),
          quantity: rows.reduce((sum, row) => sum + row.item.quantity, 0),
          total: rows.reduce(
            (sum, row) =>
              sum +
              (row.product
                ? computeLineTotal(row.product.id, row.product.price, row.item.quantity)
                : 0),
            0
          ),
          wilaya: payload.wilaya,
          commune: payload.commune,
          address: payload.address,
          note: payload.note,
          color: payload.items.map(item => item.color).filter(Boolean).join(", "),
          size: payload.items.map(item => item.size).filter(Boolean).join(", "),
          delivery: payload.delivery,
          activity: now - session.updatedAt.getTime() >= TEN_MINUTES ? "abandoned" : "in_progress",
          recoveryStatus: session.recoveryStatus,
          attribution: resolveOrderAttribution(payload.tracking),
        } satisfies AbandonedCheckout;
      });
    return deduplicateAbandonedCheckouts(mapped);
  }
  const sessions = await db.select().from(storeCheckoutSessions)
    .where(eq(storeCheckoutSessions.state, "draft")).orderBy(desc(storeCheckoutSessions.updatedAt));
  if (!sessions.length) return [];
  const [catalog, recentOrders] = await Promise.all([
    db.select().from(storeProducts).where(eq(storeProducts.isActive, 1)),
    db.select({ phone: storeOrders.phone, status: storeOrders.status, createdAt: storeOrders.createdAt })
      .from(storeOrders)
      .orderBy(desc(storeOrders.createdAt))
      .limit(500),
  ]);
  const bySlug = new Map(catalog.map(product => [product.slug, product]));
  const now = Date.now();
  const recentOrderByPhone = new Map<string, number>();
  for (const order of recentOrders) {
    if (order.status === "annulee") continue;
    const phoneKey = normalizeClientPhoneKey(order.phone);
    if (!phoneKey) continue;
    const ts = new Date(order.createdAt).getTime();
    if (!Number.isFinite(ts) || now - ts > ABANDONED_REAL_ORDER_LOOKBACK_MS) continue;
    const prev = recentOrderByPhone.get(phoneKey) ?? 0;
    if (ts > prev) recentOrderByPhone.set(phoneKey, ts);
  }
  const mapped = sessions.flatMap(session => {
    const parsed = session.payload ? checkoutPayloadSchema.safeParse(session.payload) : null;
    if (!parsed?.success || !hasPhone(parsed.data.phone)) return [];
    const payload = parsed.data;
    const phoneKey = normalizeClientPhoneKey(payload.phone);
    const orderTs = phoneKey ? recentOrderByPhone.get(phoneKey) : undefined;
    if (orderTs && orderTs >= new Date(session.createdAt).getTime() - 15 * 60 * 1000) return [];
    const rows = payload.items.map(item => {
      const canonical = getCanonicalProduct(item.productId);
      const product = bySlug.get(canonical?.slug ?? item.productId);
      return { item, product };
    });
    const product = rows.map(row => row.product?.name ?? row.item.productId).join(", ");
    const quantity = rows.reduce((sum, row) => sum + row.item.quantity, 0);
    const total = rows.reduce(
      (sum, row) =>
        sum +
        (row.product
          ? computeLineTotal(row.product.slug, row.product.price, row.item.quantity)
          : 0),
      0
    );
    return [{
      id: session.id,
      createdAt: iso(session.createdAt),
      updatedAt: iso(session.updatedAt),
      customer: payload.customer,
      phone: payload.phone,
      product,
      quantity,
      total,
      wilaya: payload.wilaya,
      commune: payload.commune,
      address: payload.address,
      note: payload.note,
      color: payload.items.map(item => item.color).filter(Boolean).join(", "),
      size: payload.items.map(item => item.size).filter(Boolean).join(", "),
      delivery: payload.delivery,
      activity: now - new Date(session.updatedAt).getTime() >= TEN_MINUTES ? "abandoned" : "in_progress",
      recoveryStatus: session.recoveryStatus,
      attribution: resolveOrderAttribution(payload.tracking),
    } satisfies AbandonedCheckout];
  });
  return deduplicateAbandonedCheckouts(mapped);
}

export async function updateAbandonedCheckout(id: number, recoveryStatus: AbandonedCheckout["recoveryStatus"]) {
  const parsed = recoveryStatusSchema.safeParse(recoveryStatus);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) throw new CheckoutValidationError("Statut d'abandon invalide");
  const db = await getDb();
  if (!db) {
    await loadStore();
    for (const session of memorySessions.values()) {
      if (session.id === id && session.state === "draft") {
        session.recoveryStatus = parsed.data;
        session.updatedAt = new Date();
      }
    }
    saveStore();
    return { updated: true };
  }
  await db.update(storeCheckoutSessions).set({ recoveryStatus: parsed.data, updatedAt: new Date() })
    .where(and(eq(storeCheckoutSessions.id, id), eq(storeCheckoutSessions.state, "draft")));
  return { updated: true };
}

export async function deleteAbandonedCheckout(id: number) {
  if (!Number.isInteger(id) || id <= 0) throw new CheckoutValidationError("ID d'abandon invalide");
  const db = await getDb();
  if (!db) {
    await loadStore();
    for (const [hash, session] of memorySessions.entries()) {
      if (session.id === id) {
        session.state = "discarded";
        memorySessions.delete(hash);
      }
    }
    saveStore();
    return { deleted: true };
  }
  await db.update(storeCheckoutSessions).set({ state: "discarded", updatedAt: new Date() })
    .where(and(eq(storeCheckoutSessions.id, id), eq(storeCheckoutSessions.state, "draft")));
  return { deleted: true };
}

export async function deleteAllAbandonedCheckouts() {
  const db = await getDb();
  if (!db) {
    await loadStore();
    let count = 0;
    for (const [hash, session] of memorySessions.entries()) {
      if (session.state === "draft") {
        session.state = "discarded";
        memorySessions.delete(hash);
        count++;
      }
    }
    saveStore();
    return { deleted: count };
  }
  await db.update(storeCheckoutSessions).set({ state: "discarded", updatedAt: new Date() })
    .where(eq(storeCheckoutSessions.state, "draft"));
  return { deleted: true };
}

function requestIp(req: Request) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function crossSiteRequest(req: Request) {
  const value = req.get("Sec-Fetch-Site");
  return !!value && !["same-origin", "same-site", "none"].includes(value.toLowerCase());
}

function httpError(error: unknown) {
  if (error instanceof CheckoutValidationError) return { status: error.status, message: error.message };
  return { status: 500, message: "Une erreur serveur est survenue" };
}

/** Register only the three public, consent-aware checkout endpoints. */
export function registerCheckoutHttpRoutes(app: Express) {
  const buckets = new Map<string, { start: number; count: number }>();
  const limited = (req: Request) => {
    const key = requestIp(req);
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || now - bucket.start >= 60_000) {
      buckets.set(key, { start: now, count: 1 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > 60;
  };
  const route = (handler: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    if (crossSiteRequest(req)) return res.status(403).json({ error: "Requête cross-site refusée" });
    if (limited(req)) return res.status(429).json({ error: "Trop de requêtes, réessayez plus tard" });
    try {
      return res.json(await handler(req));
    } catch (error) {
      const result = httpError(error);
      return res.status(result.status).json({ error: result.message });
    }
  };
  app.post("/api/checkout/draft", route(req => {
    const parsed = saveDraftSchema.parse(req.body);
    return saveCheckoutDraft(parsed);
  }));
  app.post("/api/checkout/order", route(req => {
    const parsed = submitOrderSchema.parse(req.body);
    return submitCheckoutOrder(parsed, {
      clientIp: extractClientIpFromReq(req),
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
      referer: typeof req.headers.referer === "string" ? req.headers.referer : undefined,
    });
  }));
  app.post("/api/checkout/discard", route(req => {
    const parsed = discardDraftSchema.parse(req.body);
    return discardCheckoutDraft(parsed);
  }));
  app.get("/api/checkout/catalog", route(async () => {
    await loadStore();
    return { products: getServerCatalogProducts() };
  }));
  app.post("/api/checkout/catalog", route(async req => {
    await loadStore();
    const list = Array.isArray(req.body?.products) ? req.body.products : [];
    setServerCatalogProducts(list);
    saveStore();
    return { ok: true, count: getServerCatalogProducts().length };
  }));
}
