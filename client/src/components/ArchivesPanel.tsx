import React, { useMemo, useState } from "react";
import { Archive, Calendar, History, MapPin, Package, Phone, RotateCcw, Search, UserCheck } from "lucide-react";
import type { CheckoutOrder } from "@shared/checkout";
import { formatDZD } from "@/lib/store-data";
import { formatOrderDate } from "@/lib/admin-orders";

type Props = {
  orders: CheckoutOrder[];
  isOwner: boolean;
  onRestoreOrders: (dbIds: number[]) => Promise<void> | void;
  onOpenOrderHistory: (order: CheckoutOrder) => void;
  onOpenOrderEdit: (order: CheckoutOrder) => void;
  onCallOrder: (order: CheckoutOrder) => void;
};

type ArchiveFilter = "all" | "roulette" | "cancelled" | "manual";

function formatArchiveReasonLabel(order: CheckoutOrder): { text: string; tone: "roulette" | "cancel" | "manual" } {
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

export function ArchivesPanel({
  orders,
  isOwner,
  onRestoreOrders,
  onOpenOrderHistory,
  onOpenOrderEdit,
  onCallOrder,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ArchiveFilter>("all");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [isBusy, setIsBusy] = useState(false);

  const archivedOrders = useMemo(
    () =>
      orders
        .filter(o => Boolean(o.archived))
        .sort((a, b) => {
          const da = new Date(a.archivedAt || a.createdAt).getTime();
          const db = new Date(b.archivedAt || b.createdAt).getTime();
          return (Number.isFinite(db) ? db : 0) - (Number.isFinite(da) ? da : 0);
        }),
    [orders]
  );

  const counts = useMemo(() => {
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

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return archivedOrders.filter(o => {
      if (filter === "roulette" && o.archiveReason !== "nrp_roulette_2") return false;
      if (filter === "cancelled" && (o.archiveReason === "nrp_roulette_2" || o.status !== "annulee")) return false;
      if (filter === "manual" && (o.archiveReason === "nrp_roulette_2" || o.status === "annulee")) return false;
      if (!q) return true;
      return `${o.id} ${o.customer} ${o.phone} ${o.product} ${o.wilaya} ${o.commune} ${o.assignedToName || ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [archivedOrders, filter, query]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleDbIds = useMemo(() => filteredOrders.map(o => o.dbId).filter(id => id > 0), [filteredOrders]);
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

  const handleRestore = async (dbIds: number[]) => {
    if (!dbIds.length || isBusy) return;
    setIsBusy(true);
    try {
      await onRestoreOrders(dbIds);
      const removed = new Set(dbIds);
      setSelectedIds(prev => prev.filter(id => !removed.has(id)));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <section className="gcome-archives-shell">
      <div className="gcome-archives-head">
        <div>
          <span className="app-head-badge">Conservation &amp; Relance Tardive</span>
          <h2 className="app-head-title" style={{ marginTop: 4 }}>
            <Archive size={20} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
            Archives des Commandes <span className="app-count-bubble">{archivedOrders.length}</span>
          </h2>
          <p className="gcome-archives-sub">
            Les commandes annulées après le 2ème confirmateur (Roulette NRP 3) ou archivées manuellement sont isolées ici pour garder le Dashboard propre.
          </p>
        </div>

        <div className="gcome-archives-mini-stats">
          <div className="gcome-arch-stat">
            <span>🎰 Roulette NRP 3</span>
            <strong>{counts.roulette}</strong>
          </div>
          <div className="gcome-arch-stat">
            <span>❌ Annulées</span>
            <strong>{counts.cancelled}</strong>
          </div>
          <div className="gcome-arch-stat">
            <span>🗄️ Total</span>
            <strong>{counts.all}</strong>
          </div>
        </div>
      </div>

      <div className="app-filter-bar" style={{ marginBottom: 12 }}>
        <div className="app-search-box">
          <Search size={18} className="app-search-icon" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Rechercher dans les archives (nom, tél, ID, produit, wilaya)..."
            className="app-search-input"
          />
          {query && (
            <button type="button" className="app-clear-search" onClick={() => setQuery("")}>
              ✕
            </button>
          )}
        </div>
      </div>

      <div className="gcome-arch-filters">
        {([
          { key: "all" as const, label: "Toutes les archives", count: counts.all },
          { key: "roulette" as const, label: "🎰 Roulette NRP 3 (2ème tour)", count: counts.roulette },
          { key: "cancelled" as const, label: "❌ Autres annulées", count: counts.cancelled },
          { key: "manual" as const, label: "🗄️ Manuelles", count: counts.manual },
        ]).map(pill => (
          <button
            key={pill.key}
            type="button"
            className={`gcome-staff-chip ${filter === pill.key ? "is-active" : ""}`}
            onClick={() => setFilter(pill.key)}
          >
            <span>{pill.label}</span>
            <b>{pill.count}</b>
          </button>
        ))}
      </div>

      {isOwner && filteredOrders.length > 0 && (
        <div className="gcome-bulk-dispatch-bar" style={{ marginBottom: 14 }}>
          <label className="gcome-check-all-label">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectAllVisible}
            />
            <span>
              {allVisibleSelected
                ? `Tout désélectionner (${visibleDbIds.length})`
                : `Tout sélectionner (${visibleDbIds.length})`}
            </span>
          </label>

          {selectedIds.length > 0 && (
            <button
              type="button"
              className="button button-gradient"
              style={{ height: 36, padding: "0 14px", fontSize: 12.5, fontWeight: 800, borderRadius: 10 }}
              disabled={isBusy}
              onClick={() => void handleRestore(selectedIds)}
            >
              <RotateCcw size={14} />
              <span>
                {isBusy ? "Restauration..." : `Restaurer vers Actives (${selectedIds.length})`}
              </span>
            </button>
          )}
        </div>
      )}

      {filteredOrders.length === 0 ? (
        <div className="admin-empty-orders" role="status">
          <strong>{archivedOrders.length === 0 ? "Aucune commande archivée" : "Aucun résultat dans les archives"}</strong>
          <p>
            {archivedOrders.length === 0
              ? "Lorsqu'une commande atteint NRP 3 chez le 2ème confirmateur ou est archivée manuellement, elle apparaît ici."
              : "Modifiez le filtre ou la recherche."}
          </p>
        </div>
      ) : (
        <div className="app-orders-stream">
          {filteredOrders.map(order => {
            const reasonMeta = formatArchiveReasonLabel(order);
            const checked = selectedSet.has(order.dbId);
            return (
              <article key={order.id} className={`app-order-card gcome-archived-card ${checked ? "is-selected" : ""}`}>
                <div className="aoc-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {isOwner && order.dbId > 0 && (
                      <label className="gcome-order-checkbox-wrap" title="Sélectionner cette commande">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(order.dbId)}
                        />
                      </label>
                    )}
                    <span className={`gcome-archive-reason is-${reasonMeta.tone}`}>
                      {reasonMeta.text}
                    </span>
                    {order.rouletteRound === 2 && (
                      <span className="gcome-roulette-badge">
                        🎰 Cycle Roulette 2/2
                      </span>
                    )}
                    {order.assignedToName && (
                      <span className="gcome-meta-badge gcome-meta-badge--indigo">
                        <UserCheck size={12} />
                        <span>Dernier agent : {order.assignedToName}</span>
                      </span>
                    )}
                  </div>

                  <span className="aoc-date">
                    <Calendar size={12} aria-hidden="true" />
                    <span>Archivée : {formatOrderDate(order.archivedAt || order.createdAt)}</span>
                  </span>
                </div>

                <div className="gcome-arch-card-main">
                  <div>
                    <strong style={{ fontSize: "0.95rem" }}>
                      #{order.id} — {order.customer || "Cliente"}
                    </strong>
                    <div className="gcome-arch-meta-row">
                      <span><Phone size={12} /> {order.phone}</span>
                      <span><MapPin size={12} /> {order.wilaya}{order.commune ? ` · ${order.commune}` : ""}</span>
                      <span><Package size={12} /> {order.product} (Qté {order.quantity})</span>
                    </div>
                    {Array.isArray(order.previousAssignees) && order.previousAssignees.length > 0 && (
                      <div style={{ fontSize: "0.75rem", color: "#64748b", marginTop: 4 }}>
                        Historique confirmateurs : {order.previousAssignees.join(" ➔ ")}
                        {order.assignedToId ? ` ➔ ${order.assignedToName || order.assignedToId}` : ""}
                      </div>
                    )}
                  </div>

                  <div className="gcome-arch-price">
                    <strong>{formatDZD(order.total)}</strong>
                  </div>
                </div>

                <div className="aoc-actions-bar" style={{ marginTop: 10 }}>
                  {isOwner && order.dbId > 0 && (
                    <button
                      type="button"
                      className="aoc-btn aoc-btn-confirm"
                      disabled={isBusy}
                      onClick={() => void handleRestore([order.dbId])}
                    >
                      <RotateCcw size={14} />
                      <span>Restaurer vers Actives</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-reopen"
                    onClick={() => onCallOrder(order)}
                  >
                    <Phone size={14} />
                    <span>Appeler</span>
                  </button>

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-edit"
                    onClick={() => onOpenOrderEdit(order)}
                  >
                    <span>Détails</span>
                  </button>

                  <button
                    type="button"
                    className="aoc-btn aoc-btn-history"
                    onClick={() => onOpenOrderHistory(order)}
                  >
                    <History size={14} />
                    <span>Historique ({order.history?.length ?? 1})</span>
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
