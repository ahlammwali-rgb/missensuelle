import React, { useMemo, useState } from "react";
import {
  Archive,
  Calendar,
  History,
  MapPin,
  MessageCircle,
  Package,
  Pause,
  Pencil,
  Phone,
  Play,
  RotateCcw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Truck,
  UserCheck,
  Users,
} from "lucide-react";
import type { CheckoutOrder, DispatchSettings, StaffMember } from "@shared/checkout";
import { formatDZD, getCatalogProducts } from "@/lib/store-data";
import { formatOrderDate } from "@/lib/admin-orders";

type Props = {
  orders: CheckoutOrder[];
  isOwner: boolean;
  staffList?: StaffMember[];
  dispatchSettings?: DispatchSettings;
  onUpdateDispatchSettings?: (patch: Partial<DispatchSettings>) => Promise<void> | void;
  onToggleStaffAvailability?: (member: StaffMember) => Promise<void> | void;
  onAssignOrders?: (
    dbIds: number[],
    staffId: string | null,
    mode?: "specific" | "round_robin"
  ) => Promise<void> | void;
  onArchiveOrders: (dbIds: number[], archived: boolean) => Promise<void> | void;
  onSetCarrier?: (orderId: string, carrier: "ecom" | "ecotrack" | "zrexpress") => Promise<void> | void;
  onOpenOrderHistory: (order: CheckoutOrder) => void;
  onOpenOrderEdit: (order: CheckoutOrder) => void;
  onCallOrder: (order: CheckoutOrder) => void;
  onWhatsAppOrder?: (order: CheckoutOrder) => void;
};

type MainTab = "dispatch" | "roulette" | "archives";
type ArchiveSubFilter = "all" | "roulette" | "cancelled" | "manual";
type DispatchSubFilter = "all" | "unassigned" | "assigned" | string;

function formatArchiveReasonLabel(order: CheckoutOrder): {
  text: string;
  tone: "roulette" | "cancel" | "manual";
} {
  if (order.archiveReason === "nrp_roulette_2") {
    return { text: "🎰 Roulette NRP 3 · Épuisée (2ème confirmateur)", tone: "roulette" };
  }
  if (order.status === "annulee" || order.archiveReason === "cancelled_manual") {
    return {
      text: order.cancelReason ? `❌ Annulée : ${order.cancelReason}` : "❌ Commande annulée archivée",
      tone: "cancel",
    };
  }
  return { text: "🗄️ Archivée manuellement", tone: "manual" };
}

function getStatusPillText(order: CheckoutOrder): string {
  switch (order.status) {
    case "nouvelle":
      return "⚡ Nouvelle";
    case "confirmee":
      return "🟢 Confirmée";
    case "ne_repond_pas":
      return `🟠 NRP ${order.nrpLevel ?? 1}/3`;
    case "reportee":
      return "⏰ Reportée";
    case "annulee":
      return "❌ Annulée";
    case "transferee":
      return "🚚 Transférée";
    default:
      return order.status;
  }
}

export function ArchivesPanel({
  orders,
  isOwner,
  staffList = [],
  dispatchSettings,
  onUpdateDispatchSettings,
  onToggleStaffAvailability,
  onAssignOrders,
  onArchiveOrders,
  onSetCarrier,
  onOpenOrderHistory,
  onOpenOrderEdit,
  onCallOrder,
  onWhatsAppOrder,
}: Props) {
  const archivedCountInitial = orders.filter(o => Boolean(o.archived)).length;
  const [mainTab, setMainTab] = useState<MainTab>(() =>
    archivedCountInitial > 0 ? "archives" : "dispatch"
  );
  const [query, setQuery] = useState("");
  const [archiveFilter, setArchiveFilter] = useState<ArchiveSubFilter>("all");
  const [dispatchFilter, setDispatchFilter] = useState<DispatchSubFilter>("all");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [manualStaffId, setManualStaffId] = useState<string>(staffList[0]?.id || "__round_robin__");
  const [manualCarrier, setManualCarrier] = useState<"" | "ecom" | "ecotrack" | "zrexpress">("");
  const [isBusy, setIsBusy] = useState(false);

  const settings: DispatchSettings = dispatchSettings ?? {
    autoDispatchEnabled: false,
    rouletteEnabled: false,
    blockRapidNrp: false,
    minMinutesBetweenNrp: 60,
  };

  const catalogProducts = useMemo(() => getCatalogProducts(), []);
  const productImageByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of catalogProducts) {
      if (!p.image) continue;
      if (p.id) map.set(p.id.toLowerCase(), p.image);
      if (p.slug) map.set(p.slug.toLowerCase(), p.image);
      if (p.name) map.set(p.name.toLowerCase().trim(), p.image);
      if (p.arName) map.set(p.arName.toLowerCase().trim(), p.image);
    }
    return map;
  }, [catalogProducts]);

  const resolveThumb = (order: CheckoutOrder): string | undefined => {
    if (order.productId && productImageByKey.has(order.productId.toLowerCase())) {
      return productImageByKey.get(order.productId.toLowerCase());
    }
    const clean = (order.product || "").split("×")[0].split("(")[0].trim().toLowerCase();
    if (clean && productImageByKey.has(clean)) return productImageByKey.get(clean);
    for (const [k, img] of productImageByKey.entries()) {
      if (clean && (clean.includes(k) || k.includes(clean))) return img;
    }
    return undefined;
  };

  const sortDescByTime = (a: CheckoutOrder, b: CheckoutOrder) => {
    const ta = new Date(a.archivedAt || a.rouletteMovedAt || a.createdAt).getTime();
    const tb = new Date(b.archivedAt || b.rouletteMovedAt || b.createdAt).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  };

  const dispatchableOrders = useMemo(
    () =>
      orders
        .filter(o => !o.archived && o.status !== "transferee")
        .sort(sortDescByTime),
    [orders]
  );

  const unassignedOrders = useMemo(
    () => dispatchableOrders.filter(o => !o.assignedToId),
    [dispatchableOrders]
  );

  const rouletteActiveOrders = useMemo(
    () => dispatchableOrders.filter(o => o.rouletteRound === 2),
    [dispatchableOrders]
  );

  const archivedOrders = useMemo(
    () => orders.filter(o => Boolean(o.archived)).sort(sortDescByTime),
    [orders]
  );

  const archiveCounts = useMemo(() => {
    let roulette = 0;
    let cancelled = 0;
    let manual = 0;
    for (const o of archivedOrders) {
      if (o.archiveReason === "nrp_roulette_2") roulette++;
      else if (o.status === "annulee") cancelled++;
      else manual++;
    }
    return { all: archivedOrders.length, roulette, cancelled, manual };
  }, [archivedOrders]);

  const activeAvailableStaff = useMemo(
    () => staffList.filter(s => s.active && s.availableForDispatch !== false),
    [staffList]
  );

  const displayedOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base =
      mainTab === "dispatch"
        ? dispatchableOrders.filter(o => {
            if (dispatchFilter === "unassigned") return !o.assignedToId;
            if (dispatchFilter === "assigned") return Boolean(o.assignedToId);
            if (dispatchFilter !== "all") return o.assignedToId === dispatchFilter;
            return true;
          })
        : mainTab === "roulette"
          ? rouletteActiveOrders
          : archivedOrders.filter(o => {
              if (archiveFilter === "roulette" && o.archiveReason !== "nrp_roulette_2") return false;
              if (archiveFilter === "cancelled" && (o.archiveReason === "nrp_roulette_2" || o.status !== "annulee"))
                return false;
              if (archiveFilter === "manual" && (o.archiveReason === "nrp_roulette_2" || o.status === "annulee"))
                return false;
              return true;
            });

    if (!q) return base;
    return base.filter(o =>
      `${o.id} ${o.customer} ${o.phone} ${o.product} ${o.wilaya} ${o.commune} ${o.assignedToName || ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [
    mainTab,
    dispatchableOrders,
    dispatchFilter,
    rouletteActiveOrders,
    archivedOrders,
    archiveFilter,
    query,
  ]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleDbIds = useMemo(
    () => displayedOrders.map(o => o.dbId).filter(id => id > 0),
    [displayedOrders]
  );
  const allVisibleSelected =
    visibleDbIds.length > 0 && visibleDbIds.every(id => selectedSet.has(id));

  const toggleSelect = (dbId: number) => {
    setSelectedIds(prev => (prev.includes(dbId) ? prev.filter(id => id !== dbId) : [...prev, dbId]));
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visible = new Set(visibleDbIds);
      setSelectedIds(prev => prev.filter(id => !visible.has(id)));
    } else {
      setSelectedIds(prev => Array.from(new Set([...prev, ...visibleDbIds])));
    }
  };

  const handleAutoDispatch = async (dbIds: number[], shouldRestore: boolean) => {
    if (!dbIds.length || isBusy || !onAssignOrders) return;
    setIsBusy(true);
    try {
      if (shouldRestore) {
        await onArchiveOrders(dbIds, false);
      }
      await onAssignOrders(dbIds, null, "round_robin");
      if (manualCarrier && onSetCarrier) {
        for (const o of orders) {
          if (dbIds.includes(o.dbId)) {
            await onSetCarrier(o.id, manualCarrier);
          }
        }
      }
      const removed = new Set(dbIds);
      setSelectedIds(prev => prev.filter(id => !removed.has(id)));
    } finally {
      setIsBusy(false);
    }
  };

  const handleManualDispatch = async (dbIds: number[], shouldRestore: boolean) => {
    if (!dbIds.length || isBusy) return;
    setIsBusy(true);
    try {
      if (shouldRestore) {
        await onArchiveOrders(dbIds, false);
      }
      if (onAssignOrders) {
        if (manualStaffId === "__round_robin__") {
          await onAssignOrders(dbIds, null, "round_robin");
        } else if (manualStaffId === "__unassign__") {
          await onAssignOrders(dbIds, null, "specific");
        } else if (manualStaffId) {
          await onAssignOrders(dbIds, manualStaffId, "specific");
        }
      }
      if (manualCarrier && onSetCarrier) {
        for (const o of orders) {
          if (dbIds.includes(o.dbId)) {
            await onSetCarrier(o.id, manualCarrier);
          }
        }
      }
      const removed = new Set(dbIds);
      setSelectedIds(prev => prev.filter(id => !removed.has(id)));
    } finally {
      setIsBusy(false);
    }
  };

  const handleArchiveAction = async (dbIds: number[], archived: boolean) => {
    if (!dbIds.length || isBusy) return;
    setIsBusy(true);
    try {
      await onArchiveOrders(dbIds, archived);
      const removed = new Set(dbIds);
      setSelectedIds(prev => prev.filter(id => !removed.has(id)));
    } finally {
      setIsBusy(false);
    }
  };

  const targetIdsForAuto =
    selectedIds.length > 0
      ? selectedIds
      : mainTab === "dispatch"
        ? unassignedOrders.map(o => o.dbId).filter(Boolean)
        : visibleDbIds;

  return (
    <section className="gcome-archives-shell">
      {/* ===== 3D HERO COMMAND CENTER ===== */}
      <div className="gcome-arch-hero">
        <div className="gcome-arch-hero-top">
          <div>
            <span className="gcome-arch-eyebrow">
              <Shuffle size={12} /> Dispatch Auto/Manuel &amp; Roulette NRP
            </span>
            <h2 className="gcome-arch-title">Centre Dispatch, Roulette &amp; Archives</h2>
            <p className="gcome-arch-desc">
              Pilotez la répartition automatique ou manuelle entre vos confirmateurs et livreurs (E-com / DHD), suivez le 2ème tour Roulette NRP 3 et restaurez vos commandes archivées.
            </p>
          </div>
        </div>

        {/* Visual Roulette Stepper */}
        <div className="gcome-roulette-stepper" aria-label="Fonctionnement Roulette NRP 3">
          <span className="gcome-step-pill">1️⃣ Confirmateur 1</span>
          <span className="gcome-step-arrow">➔</span>
          <span className="gcome-step-pill">📵 NRP 3</span>
          <span className="gcome-step-arrow">➔</span>
          <span className="gcome-step-pill is-roulette">🎰 Roulette ➔ Confirmateur 2</span>
          <span className="gcome-step-arrow">➔</span>
          <span className="gcome-step-pill">🗄️ NRP 3 = Annulée &amp; Archivée</span>
        </div>

        {/* 4 Interactive KPI Tiles */}
        <div className="gcome-arch-kpi-grid">
          <button
            type="button"
            className={`gcome-arch-kpi-btn ${mainTab === "dispatch" && dispatchFilter === "unassigned" ? "is-active" : ""}`}
            onClick={() => {
              setMainTab("dispatch");
              setDispatchFilter("unassigned");
              setSelectedIds([]);
            }}
          >
            <span>⚡ Non assignées</span>
            <strong>{unassignedOrders.length}</strong>
            <small>Prêtes à dispatcher</small>
          </button>

          <button
            type="button"
            className={`gcome-arch-kpi-btn ${mainTab === "roulette" ? "is-active" : ""}`}
            onClick={() => {
              setMainTab("roulette");
              setSelectedIds([]);
            }}
          >
            <span>🎰 Roulette Tour 2</span>
            <strong>{rouletteActiveOrders.length}</strong>
            <small>2ème chance en cours</small>
          </button>

          <button
            type="button"
            className={`gcome-arch-kpi-btn ${mainTab === "archives" ? "is-active" : ""}`}
            onClick={() => {
              setMainTab("archives");
              setSelectedIds([]);
            }}
          >
            <span>🗄️ Archivées</span>
            <strong>{archivedOrders.length}</strong>
            <small>{archiveCounts.roulette} via Roulette NRP</small>
          </button>

          <button
            type="button"
            className={`gcome-arch-kpi-btn ${mainTab === "dispatch" && dispatchFilter === "all" ? "is-active" : ""}`}
            onClick={() => {
              setMainTab("dispatch");
              setDispatchFilter("all");
              setSelectedIds([]);
            }}
          >
            <span>👥 Équipe Dispo</span>
            <strong>
              {activeAvailableStaff.length} / {staffList.length}
            </strong>
            <small>Actifs en rotation</small>
          </button>
        </div>
      </div>

      {/* ===== AUTOMATION SWITCHES RIGHT INSIDE ARCHIVES & ROULETTE (PATRON) ===== */}
      {isOwner && onUpdateDispatchSettings && (
        <section className="gcome-automation-card" aria-label="Réglages Dispatch Auto et Roulette NRP">
          <div className="gcome-automation-head">
            <div>
              <span className="eyebrow" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <SlidersHorizontal size={13} /> Réglages Dispatch Auto &amp; Roulette
              </span>
              <h3 style={{ margin: "4px 0 2px", fontSize: 15.5, fontWeight: 900 }}>
                Activer / Désactiver l&apos;automatisation
              </h3>
              <p style={{ margin: 0, fontSize: 12, color: "#64748b" }}>
                Utilisez ces interrupteurs pour activer le Dispatch Auto ou la Roulette NRP 3 lorsque plusieurs confirmateurs travaillent simultanément.
              </p>
            </div>
          </div>

          <div className="gcome-automation-grid">
            <div className={`gcome-toggle-card ${settings.autoDispatchEnabled ? "is-on" : ""}`}>
              <div className="gcome-toggle-row">
                <div>
                  <strong style={{ fontSize: 13.5, display: "block" }}>⚡ Dispatch Auto (Round-Robin)</strong>
                  <span style={{ fontSize: 11.5, color: "#64748b" }}>
                    {settings.autoDispatchEnabled
                      ? "Actif : nouvelles commandes distribuées automatiquement"
                      : "Désactivé : assignation manuelle ou en attente"}
                  </span>
                </div>
                <button
                  type="button"
                  className={`gcome-switch-btn ${settings.autoDispatchEnabled ? "is-on" : ""}`}
                  onClick={() =>
                    void onUpdateDispatchSettings({
                      autoDispatchEnabled: !settings.autoDispatchEnabled,
                    })
                  }
                >
                  {settings.autoDispatchEnabled ? "ACTIF ✓" : "DÉSACTIVÉ"}
                </button>
              </div>
            </div>

            <div className={`gcome-toggle-card ${settings.rouletteEnabled ? "is-on" : ""}`}>
              <div className="gcome-toggle-row">
                <div>
                  <strong style={{ fontSize: 13.5, display: "block" }}>🎰 Roulette NRP 3 (2ème chance)</strong>
                  <span style={{ fontSize: 11.5, color: "#64748b" }}>
                    {settings.rouletteEnabled
                      ? "Actif : NRP 3 ➔ Agent 2 ➔ NRP 3 ➔ Archive"
                      : "Désactivé : NRP 3 reste sur le même agent"}
                  </span>
                </div>
                <button
                  type="button"
                  className={`gcome-switch-btn ${settings.rouletteEnabled ? "is-on" : ""}`}
                  onClick={() =>
                    void onUpdateDispatchSettings({
                      rouletteEnabled: !settings.rouletteEnabled,
                    })
                  }
                >
                  {settings.rouletteEnabled ? "ACTIF ✓" : "DÉSACTIVÉ"}
                </button>
              </div>
            </div>

            <div className={`gcome-toggle-card ${settings.blockRapidNrp ? "is-on" : ""}`}>
              <div className="gcome-toggle-row">
                <div>
                  <strong style={{ fontSize: 13.5, display: "block" }}>🛡️ Délai minimum anti-NRP rapide</strong>
                  <span style={{ fontSize: 11.5, color: "#64748b" }}>
                    Minimum {settings.minMinutesBetweenNrp ?? 60} min entre deux appels NRP
                  </span>
                </div>
                <button
                  type="button"
                  className={`gcome-switch-btn ${settings.blockRapidNrp ? "is-on" : ""}`}
                  onClick={() =>
                    void onUpdateDispatchSettings({
                      blockRapidNrp: !settings.blockRapidNrp,
                    })
                  }
                >
                  {settings.blockRapidNrp ? "ACTIF ✓" : "DÉSACTIVÉ"}
                </button>
              </div>
              {settings.blockRapidNrp && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {[15, 30, 60, 120].map(mins => (
                    <button
                      key={mins}
                      type="button"
                      className={`sp-dispo-btn ${settings.minMinutesBetweenNrp === mins ? "is-online" : ""}`}
                      onClick={() => void onUpdateDispatchSettings({ minMinutesBetweenNrp: mins })}
                    >
                      {mins} min
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {staffList.length > 0 && (
            <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11.5, fontWeight: 800, color: "#64748b" }}>
                Disponibilité équipe (cliquer pour basculer) :
              </span>
              {staffList.map(member => {
                const online = member.active && member.availableForDispatch !== false;
                return (
                  <button
                    key={member.id}
                    type="button"
                    className={`sp-dispo-btn ${online ? "is-online" : ""}`}
                    disabled={!member.active || !onToggleStaffAvailability}
                    onClick={() => onToggleStaffAvailability && void onToggleStaffAvailability(member)}
                    title={
                      !member.active
                        ? "Compte suspendu"
                        : online
                          ? "Disponible pour Auto-Dispatch et Roulette (cliquer pour mettre en pause)"
                          : "En pause (cliquer pour réactiver)"
                    }
                  >
                    {online ? <Play size={10} /> : <Pause size={10} />}
                    <span>{member.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ===== SEGMENTED 3 MAIN TABS ===== */}
      <div className="gcome-arch-main-tabs" role="tablist" aria-label="Vues Dispatch, Roulette et Archives">
        <button
          type="button"
          role="tab"
          aria-selected={mainTab === "dispatch"}
          className={`gcome-arch-tab-btn ${mainTab === "dispatch" ? "is-active" : ""}`}
          onClick={() => {
            setMainTab("dispatch");
            setSelectedIds([]);
          }}
        >
          <Sparkles size={15} />
          <span>Dispatch Actives</span>
          <b>{dispatchableOrders.length}</b>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mainTab === "roulette"}
          className={`gcome-arch-tab-btn ${mainTab === "roulette" ? "is-active" : ""}`}
          onClick={() => {
            setMainTab("roulette");
            setSelectedIds([]);
          }}
        >
          <Shuffle size={15} />
          <span>Roulette Tour 2</span>
          <b>{rouletteActiveOrders.length}</b>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mainTab === "archives"}
          className={`gcome-arch-tab-btn ${mainTab === "archives" ? "is-active" : ""}`}
          onClick={() => {
            setMainTab("archives");
            setSelectedIds([]);
          }}
        >
          <Archive size={15} />
          <span>Archives</span>
          <b>{archivedOrders.length}</b>
        </button>
      </div>

      {/* ===== SEARCH + SUB-FILTERS ===== */}
      <div className="app-filter-bar" style={{ marginBottom: 4 }}>
        <div className="app-search-box">
          <Search size={18} className="app-search-icon" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Rechercher par client, téléphone, ID, produit, wilaya ou agent..."
            className="app-search-input"
          />
          {query && (
            <button type="button" className="app-clear-search" onClick={() => setQuery("")}>
              ✕
            </button>
          )}
        </div>
      </div>

      {mainTab === "dispatch" && (
        <div className="gcome-arch-filters">
          <button
            type="button"
            className={`gcome-staff-chip ${dispatchFilter === "all" ? "is-active" : ""}`}
            onClick={() => setDispatchFilter("all")}
          >
            <Users size={12} />
            <span>Toutes actives</span>
            <b>{dispatchableOrders.length}</b>
          </button>
          <button
            type="button"
            className={`gcome-staff-chip ${dispatchFilter === "unassigned" ? "is-active" : ""}`}
            onClick={() => setDispatchFilter("unassigned")}
          >
            <span>⚡ Non assignées</span>
            <b>{unassignedOrders.length}</b>
          </button>
          <button
            type="button"
            className={`gcome-staff-chip ${dispatchFilter === "assigned" ? "is-active" : ""}`}
            onClick={() => setDispatchFilter("assigned")}
          >
            <span>✅ Assignées</span>
            <b>{dispatchableOrders.length - unassignedOrders.length}</b>
          </button>
          {staffList.map(m => (
            <button
              key={m.id}
              type="button"
              className={`gcome-staff-chip ${dispatchFilter === m.id ? "is-active" : ""}`}
              onClick={() => setDispatchFilter(m.id)}
            >
              <span className="gcome-staff-dot" style={{ background: m.avatarColor || "#8b5cf6" }} />
              <span>{m.name}</span>
              <b>{dispatchableOrders.filter(o => o.assignedToId === m.id).length}</b>
            </button>
          ))}
        </div>
      )}

      {mainTab === "archives" && (
        <div className="gcome-arch-filters">
          {([
            { key: "all" as const, label: "Toutes les archives", count: archiveCounts.all },
            { key: "roulette" as const, label: "🎰 Roulette NRP 3 (2ème tour)", count: archiveCounts.roulette },
            { key: "cancelled" as const, label: "❌ Autres annulées", count: archiveCounts.cancelled },
            { key: "manual" as const, label: "🗄️ Manuelles", count: archiveCounts.manual },
          ]).map(pill => (
            <button
              key={pill.key}
              type="button"
              className={`gcome-staff-chip ${archiveFilter === pill.key ? "is-active" : ""}`}
              onClick={() => setArchiveFilter(pill.key)}
            >
              <span>{pill.label}</span>
              <b>{pill.count}</b>
            </button>
          ))}
        </div>
      )}

      {/* ===== DISPATCH AUTO & DISPATCH MANUEL COMMAND BAR (PATRON) ===== */}
      {isOwner && displayedOrders.length > 0 && (
        <div className="gcome-arch-dispatch-panel">
          <div className="gcome-arch-dispatch-top">
            <label className="gcome-check-all-label">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
              />
              <span>
                {selectedIds.length > 0
                  ? `${selectedIds.length} commande(s) sélectionnée(s)`
                  : `Tout sélectionner (${visibleDbIds.length})`}
              </span>
            </label>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {onAssignOrders && (
                <button
                  type="button"
                  className="gcome-arch-quick-auto-btn"
                  disabled={isBusy || targetIdsForAuto.length === 0 || activeAvailableStaff.length === 0}
                  onClick={() => void handleAutoDispatch(targetIdsForAuto, mainTab === "archives")}
                  title={
                    activeAvailableStaff.length === 0
                      ? "Aucun confirmateur actif disponible pour le Round-Robin"
                      : "Répartir automatiquement entre les confirmateurs disponibles"
                  }
                >
                  <Sparkles size={14} />
                  <span>
                    {mainTab === "archives"
                      ? `Restaurer + Dispatch Auto (${targetIdsForAuto.length})`
                      : selectedIds.length > 0
                        ? `Dispatch Auto (${selectedIds.length})`
                        : `Auto-Dispatcher (${unassignedOrders.length} non assignées)`}
                  </span>
                </button>
              )}

              {mainTab === "archives" && selectedIds.length > 0 && (
                <button
                  type="button"
                  className="button button-gradient"
                  style={{ height: 36, padding: "0 14px", fontSize: 12.5, fontWeight: 800, borderRadius: 12 }}
                  disabled={isBusy}
                  onClick={() => void handleArchiveAction(selectedIds, false)}
                >
                  <RotateCcw size={14} />
                  <span>Restaurer ({selectedIds.length})</span>
                </button>
              )}

              {mainTab !== "archives" && selectedIds.length > 0 && (
                <button
                  type="button"
                  className="button button-light"
                  style={{ height: 36, padding: "0 12px", fontSize: 12.5, fontWeight: 800, borderRadius: 12 }}
                  disabled={isBusy}
                  onClick={() => void handleArchiveAction(selectedIds, true)}
                >
                  <Archive size={14} />
                  <span>Archiver ({selectedIds.length})</span>
                </button>
              )}
            </div>
          </div>

          <div className="gcome-arch-manual-bar">
            <span style={{ fontSize: 12, fontWeight: 800, color: "#64748b" }}>
              🎯 Dispatch Manuel :
            </span>
            <select
              className="gcome-dispatch-select"
              value={manualStaffId}
              onChange={e => setManualStaffId(e.target.value)}
              aria-label="Choisir le confirmateur cible"
            >
              <option value="__round_robin__">✨ Auto Round-Robin (Confirmateurs Dispos)</option>
              {staffList.map(m => (
                <option key={m.id} value={m.id}>
                  👤 {m.name}
                  {!m.active ? " (Suspendu)" : m.availableForDispatch === false ? " (Pause)" : ""}
                </option>
              ))}
              <option value="__unassign__">— Retirer assignation agent —</option>
            </select>

            {onSetCarrier && (
              <select
                className="gcome-dispatch-select"
                value={manualCarrier}
                onChange={e => setManualCarrier(e.target.value as "" | "ecom" | "ecotrack" | "zrexpress")}
                aria-label="Choisir la société de livraison"
              >
                <option value="">🚚 Livreur : Ne pas modifier</option>
                <option value="ecom">🚚 E-com Delivery</option>
                <option value="ecotrack">📦 DHD (EcoTrack)</option>
                <option value="zrexpress">⚡ ZR Express</option>
              </select>
            )}

            <button
              type="button"
              className="button button-gradient"
              style={{ height: 36, padding: "0 14px", fontSize: 12.5, fontWeight: 800, borderRadius: 10 }}
              disabled={isBusy || (selectedIds.length === 0 && visibleDbIds.length === 0)}
              onClick={() =>
                void handleManualDispatch(
                  selectedIds.length > 0 ? selectedIds : visibleDbIds,
                  mainTab === "archives"
                )
              }
            >
              <span>
                {selectedIds.length > 0
                  ? `${mainTab === "archives" ? "Restaurer & " : ""}Dispatcher la sélection (${selectedIds.length})`
                  : `${mainTab === "archives" ? "Restaurer & " : ""}Dispatcher tout (${visibleDbIds.length})`}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* ===== ORDERS LIST ===== */}
      {displayedOrders.length === 0 ? (
        <div className="admin-empty-orders" role="status">
          <strong>
            {mainTab === "dispatch"
              ? "Aucune commande active à afficher pour ce filtre"
              : mainTab === "roulette"
                ? "Aucune commande en Roulette Tour 2 actuellement"
                : "Aucune commande archivée"}
          </strong>
          <p>
            {mainTab === "dispatch"
              ? "Toutes les commandes filtrées sont déjà traitées ou changez d'onglet ci-dessus."
              : mainTab === "roulette"
                ? "Lorsqu'un confirmateur marque NRP 3 (avec Roulette activée), la commande apparaît ici en 2ème chance."
                : "Les commandes annulées après le 2ème confirmateur ou archivées manuellement apparaissent ici."}
          </p>
        </div>
      ) : (
        <div className="app-orders-stream">
          {displayedOrders.map(order => {
            const checked = selectedSet.has(order.dbId);
            const reasonMeta = formatArchiveReasonLabel(order);
            const prodThumb = resolveThumb(order);
            const cardToneClass =
              mainTab === "archives"
                ? "is-archived-tone"
                : order.rouletteRound === 2
                  ? "is-roulette-tone"
                  : !order.assignedToId
                    ? "is-unassigned-tone"
                    : "";

            return (
              <article
                key={order.id}
                className={`app-order-card gcome-arch-order-card ${cardToneClass} ${checked ? "is-selected" : ""}`}
              >
                <div className="aoc-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    {isOwner && order.dbId > 0 && (
                      <label className="gcome-order-checkbox-wrap" title="Sélectionner">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(order.dbId)}
                        />
                      </label>
                    )}

                    {mainTab === "archives" ? (
                      <span className={`gcome-archive-reason is-${reasonMeta.tone}`}>
                        {reasonMeta.text}
                      </span>
                    ) : (
                      <span className="gcome-meta-badge gcome-meta-badge--indigo">
                        {getStatusPillText(order)}
                      </span>
                    )}

                    {order.rouletteRound === 2 && (
                      <span className="gcome-roulette-badge">🎰 Roulette Cycle 2/2</span>
                    )}

                    {!order.assignedToId && mainTab !== "archives" && (
                      <span className="gcome-archive-reason is-cancel">⚡ Non assignée</span>
                    )}
                  </div>

                  <span className="aoc-date">
                    <Calendar size={12} aria-hidden="true" />
                    <span>{formatOrderDate(order.archivedAt || order.createdAt)}</span>
                  </span>
                </div>

                {/* Product + Customer Summary Row */}
                <div className="gcome-arch-prod-row">
                  {prodThumb ? (
                    <img
                      src={prodThumb}
                      alt={order.product}
                      className="gcome-arch-prod-thumb"
                      loading="lazy"
                    />
                  ) : (
                    <div className="gcome-arch-prod-thumb" style={{ display: "grid", placeItems: "center", background: "rgba(139,92,246,0.1)" }}>
                      <Package size={20} color="#8b5cf6" />
                    </div>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: "0.95rem" }}>
                        #{order.id} — {order.customer || "Cliente"}
                      </strong>
                      <div className="gcome-arch-price">
                        <strong>{formatDZD(order.total)}</strong>
                      </div>
                    </div>
                    <div className="gcome-arch-meta-row">
                      <span><Phone size={12} /> {order.phone}</span>
                      <span><MapPin size={12} /> {order.wilaya}{order.commune ? ` · ${order.commune}` : ""}</span>
                      <span>
                        <Package size={12} /> {order.product} (Qté {order.quantity}
                        {order.color ? ` · ${order.color}` : ""}
                        {order.size ? ` · ${order.size}` : ""})
                      </span>
                    </div>
                    {Array.isArray(order.previousAssignees) && order.previousAssignees.length > 0 && (
                      <div style={{ fontSize: "0.75rem", color: "#64748b", marginTop: 4 }}>
                        Historique rotation : {order.previousAssignees.join(" ➔ ")}
                        {order.assignedToId ? ` ➔ ${order.assignedToName || order.assignedToId}` : ""}
                      </div>
                    )}
                  </div>
                </div>

                {/* Inline Dispatch Agent & Carrier (Livreur) Controls */}
                <div className="gcome-arch-inline-dispatch-row">
                  {isOwner && staffList.length > 0 && onAssignOrders && order.dbId > 0 ? (
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 800 }}>
                      <span>👤 Agent :</span>
                      <select
                        className="gcome-inline-assign-select"
                        value={order.assignedToId || ""}
                        aria-label={`Assigner ${order.id} à un agent`}
                        onChange={e => {
                          const nextId = e.target.value || null;
                          void onAssignOrders([order.dbId], nextId, "specific");
                        }}
                      >
                        <option value="">Non assignée</option>
                        {staffList.map(m => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    order.assignedToName && (
                      <span className="gcome-meta-badge gcome-meta-badge--indigo">
                        <UserCheck size={12} />
                        <span>{order.assignedToName}</span>
                      </span>
                    )
                  )}

                  {onSetCarrier && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800 }}>
                        <Truck size={12} style={{ verticalAlign: "text-bottom", marginRight: 3 }} />
                        Livreur :
                      </span>
                      <button
                        type="button"
                        className={`gcome-carrier-mini-pill ${(!order.carrier || order.carrier === "ecom") ? "is-ecom-active" : ""}`}
                        onClick={() => void onSetCarrier(order.id, "ecom")}
                      >
                        🚚 E-com
                      </button>
                      <button
                        type="button"
                        className={`gcome-carrier-mini-pill ${order.carrier === "ecotrack" ? "is-eco-active" : ""}`}
                        onClick={() => void onSetCarrier(order.id, "ecotrack")}
                      >
                        📦 DHD
                      </button>
                      <button
                        type="button"
                        className={`gcome-carrier-mini-pill ${order.carrier === "zrexpress" ? "is-zr-active" : ""}`}
                        onClick={() => void onSetCarrier(order.id, "zrexpress")}
                      >
                        ⚡ ZR
                      </button>
                    </div>
                  )}
                </div>

                {/* Action Buttons Bar */}
                <div className="aoc-actions-bar" style={{ marginTop: 10 }}>
                  {isOwner && order.dbId > 0 && (
                    order.archived ? (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-confirm"
                        disabled={isBusy}
                        onClick={() => void handleArchiveAction([order.dbId], false)}
                      >
                        <RotateCcw size={14} />
                        <span>Restaurer vers Actives</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-cancel"
                        disabled={isBusy}
                        onClick={() => void handleArchiveAction([order.dbId], true)}
                      >
                        <Archive size={14} />
                        <span>Archiver</span>
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-reopen"
                    onClick={() => onCallOrder(order)}
                  >
                    <Phone size={14} />
                    <span>Appeler</span>
                  </button>

                  {onWhatsAppOrder && (
                    <button
                      type="button"
                      className="aoc-btn aoc-btn-reopen"
                      onClick={() => onWhatsAppOrder(order)}
                    >
                      <MessageCircle size={14} />
                      <span>WhatsApp</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-edit"
                    onClick={() => onOpenOrderEdit(order)}
                  >
                    <Pencil size={13} />
                    <span>Détails</span>
                  </button>

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-history"
                    onClick={() => onOpenOrderHistory(order)}
                  >
                    <History size={14} />
                    <span>Hist. ({order.history?.length ?? 1})</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
