import React, { useMemo, useState } from "react";
import { BarChart3, CheckCircle2, PackageCheck, RotateCcw, TrendingUp, Truck } from "lucide-react";
import type { CheckoutOrder as Order } from "@shared/checkout";
import { orderMatchesPeriod } from "@/lib/admin-orders";
import { formatDZD, type Product } from "@/lib/store-data";
import { DEFAULT_STORE_ID, type StoreBrandConfig } from "@shared/stores";
import {
  computeOrderMetrics,
  isAbandonedTransferredOrder,
  PLATFORM_LABELS,
  resolveOrderPlatform,
  type MetricBucket,
  type OrderOriginVariant,
  type PlatformKey,
} from "@/lib/order-metrics";

const PERIOD_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "Aujourd'hui", label: "Aujourd'hui" },
  { value: "Hier", label: "Hier" },
  { value: "7 derniers jours", label: "7 jours" },
  { value: "14 derniers jours", label: "14 jours" },
  { value: "30 derniers jours", label: "30 jours" },
  { value: "Toutes les dates", label: "Tout" },
];

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 10) / 10}%`;
}

function rateToneStyle(rate: number | null): React.CSSProperties {
  if (rate === null) {
    return { background: "rgba(100,116,139,0.12)", color: "#64748b" };
  }
  if (rate >= 70) {
    return { background: "rgba(16,185,129,0.15)", color: "#059669" };
  }
  if (rate >= 50) {
    return { background: "rgba(245,158,11,0.16)", color: "#d97706" };
  }
  return { background: "rgba(239,68,68,0.14)", color: "#dc2626" };
}

function RateBadge({ rate }: { rate: number | null }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "3px 9px",
        borderRadius: 999,
        fontWeight: 800,
        fontSize: 12,
        ...rateToneStyle(rate),
      }}
    >
      {formatRate(rate)}
    </span>
  );
}

function MetricsTable({
  title,
  subtitle,
  rows,
  emptyText,
}: {
  title: string;
  subtitle: string;
  rows: MetricBucket[];
  emptyText: string;
}) {
  return (
    <div className="app-order-card" style={{ padding: 18 }}>
      <div style={{ marginBottom: 12 }}>
        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>{title}</h3>
        <small style={{ color: "var(--app-text-muted)", fontWeight: 600 }}>{subtitle}</small>
      </div>
      {rows.length === 0 ? (
        <p style={{ margin: 0, color: "var(--app-text-muted)", fontSize: 14 }}>{emptyText}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--app-border)", textAlign: "left" }}>
                <th style={{ padding: "8px 10px" }}>Segment</th>
                <th style={{ padding: "8px 10px" }}>Créées</th>
                <th style={{ padding: "8px 10px" }}>Confirmées</th>
                <th style={{ padding: "8px 10px" }}>% Confirm.</th>
                <th style={{ padding: "8px 10px" }}>Expédiées</th>
                <th style={{ padding: "8px 10px" }}>Livrées</th>
                <th style={{ padding: "8px 10px" }}>% Livraison</th>
                <th style={{ padding: "8px 10px" }}>Retours</th>
                <th style={{ padding: "8px 10px" }}>CA Livré</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.key} style={{ borderBottom: "1px solid rgba(148,163,184,0.14)" }}>
                  <td style={{ padding: "10px", fontWeight: 800 }}>{row.label}</td>
                  <td style={{ padding: "10px", fontWeight: 700 }}>{row.total}</td>
                  <td style={{ padding: "10px" }}>{row.confirmed}</td>
                  <td style={{ padding: "10px" }}>
                    <RateBadge rate={row.confirmationRate} />
                  </td>
                  <td style={{ padding: "10px" }}>{row.shipped}</td>
                  <td style={{ padding: "10px", fontWeight: 700 }}>{row.delivered}</td>
                  <td style={{ padding: "10px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <RateBadge rate={row.deliveryRate} />
                      {row.deliveredOfTotalRate !== null && (
                        <small style={{ color: "var(--app-text-muted)", fontSize: 11 }}>
                          ({formatRate(row.deliveredOfTotalRate)} / créées)
                        </small>
                      )}
                    </div>
                  </td>
                  <td style={{ padding: "10px" }}>{row.returned}</td>
                  <td style={{ padding: "10px", fontWeight: 800 }}>{formatDZD(row.deliveredRevenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function MetricsPanel({
  orders,
  shipments,
  catalog,
  stores,
}: {
  orders: Order[];
  shipments: Record<string, { tracking?: string; carrierStatus?: string } | undefined>;
  catalog: Product[];
  stores: StoreBrandConfig[];
}) {
  const [period, setPeriod] = useState<string>("7 derniers jours");
  const [storeFilter, setStoreFilter] = useState<string>("all");
  const [platformFilter, setPlatformFilter] = useState<"all" | PlatformKey>("all");
  const [originVariant, setOriginVariant] = useState<OrderOriginVariant>("all");

  const baseOrders = useMemo(() => {
    return orders.filter(o => {
      if (o.archived) return false;
      if (!orderMatchesPeriod(o, period)) return false;
      if (storeFilter !== "all" && (o.storeId || DEFAULT_STORE_ID) !== storeFilter) return false;
      if (platformFilter !== "all" && resolveOrderPlatform(o) !== platformFilter) return false;
      return true;
    });
  }, [orders, period, storeFilter, platformFilter]);

  const originCounts = useMemo(() => {
    let abandoned = 0;
    for (const o of baseOrders) {
      if (isAbandonedTransferredOrder(o)) abandoned += 1;
    }
    return {
      all: baseOrders.length,
      direct_real: baseOrders.length - abandoned,
      abandoned_transferred: abandoned,
    };
  }, [baseOrders]);

  const filteredOrders = useMemo(() => {
    if (originVariant === "all") return baseOrders;
    if (originVariant === "abandoned_transferred") {
      return baseOrders.filter(o => isAbandonedTransferredOrder(o));
    }
    return baseOrders.filter(o => !isAbandonedTransferredOrder(o));
  }, [baseOrders, originVariant]);

  const metrics = useMemo(
    () => computeOrderMetrics(filteredOrders, shipments, catalog),
    [filteredOrders, shipments, catalog],
  );

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Header & Filters */}
      <div className="app-order-card" style={{ padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 14,
                background: "linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#fff",
              }}
            >
              <BarChart3 size={22} />
            </div>
            <div>
              <span className="app-head-badge">Analyse Performance</span>
              <h2 style={{ margin: "3px 0 0", fontSize: 21, fontWeight: 800 }}>
                Métriques Confirmation &amp; Livraison
              </h2>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {stores.length > 1 && (
              <select
                value={storeFilter}
                onChange={e => setStoreFilter(e.target.value)}
                aria-label="Filtrer par boutique"
                style={{ height: 38, borderRadius: 10, padding: "0 10px", fontWeight: 700 }}
              >
                <option value="all">Toutes boutiques</option>
                {stores.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={platformFilter}
              onChange={e => setPlatformFilter(e.target.value as "all" | PlatformKey)}
              aria-label="Filtrer par plateforme"
              style={{ height: 38, borderRadius: 10, padding: "0 10px", fontWeight: 700 }}
            >
              <option value="all">Toutes plateformes</option>
              {(Object.keys(PLATFORM_LABELS) as PlatformKey[]).map(key => (
                <option key={key} value={key}>
                  {PLATFORM_LABELS[key]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="app-status-carousel" style={{ marginTop: 14, marginBottom: 0 }}>
          {PERIOD_OPTIONS.map(opt => (
            <button
              key={opt.value}
              type="button"
              className={`app-status-tab ${period === opt.value ? "active" : ""}`}
              onClick={() => setPeriod(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="app-status-carousel" style={{ marginTop: 10, marginBottom: 0 }} role="group" aria-label="Variante d'origine des commandes">
          <button
            type="button"
            className={`app-status-tab ${originVariant === "all" ? "active" : ""}`}
            onClick={() => setOriginVariant("all")}
          >
            🌐 Toutes <span className="app-tab-count">{originCounts.all}</span>
          </button>
          <button
            type="button"
            className={`app-status-tab ${originVariant === "direct_real" ? "active" : ""}`}
            style={
              originVariant === "direct_real"
                ? { borderColor: "#059669", background: "rgba(16, 185, 129, 0.14)", color: "#059669" }
                : { borderColor: "rgba(16, 185, 129, 0.25)", color: "#059669" }
            }
            onClick={() => setOriginVariant("direct_real")}
          >
            🛍️ Vraies commandes <span className="app-tab-count">{originCounts.direct_real}</span>
          </button>
          <button
            type="button"
            className={`app-status-tab ${originVariant === "abandoned_transferred" ? "active" : ""}`}
            style={
              originVariant === "abandoned_transferred"
                ? { borderColor: "#d97706", background: "rgba(245, 158, 11, 0.16)", color: "#d97706" }
                : { borderColor: "rgba(245, 158, 11, 0.28)", color: "#d97706" }
            }
            onClick={() => setOriginVariant("abandoned_transferred")}
          >
            🔄 Abandonnées transférées <span className="app-tab-count">{originCounts.abandoned_transferred}</span>
          </button>
        </div>
      </div>

      {/* Global KPI Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
          gap: 12,
        }}
      >
        <div className="app-order-card" style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--app-text-muted)", fontSize: 12, fontWeight: 700 }}>
            <TrendingUp size={15} /> Commandes créées
          </div>
          <div style={{ fontSize: 26, fontWeight: 900, marginTop: 6 }}>{metrics.summary.total}</div>
          <small style={{ color: "var(--app-text-muted)" }}>{metrics.summary.cancelled} annulée(s)</small>
        </div>

        <div className="app-order-card" style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--app-text-muted)", fontSize: 12, fontWeight: 700 }}>
            <CheckCircle2 size={15} color="#059669" /> Taux de confirmation
          </div>
          <div style={{ fontSize: 26, fontWeight: 900, marginTop: 6, color: "#059669" }}>
            {formatRate(metrics.summary.confirmationRate)}
          </div>
          <small style={{ color: "var(--app-text-muted)" }}>
            {metrics.summary.confirmed} / {metrics.summary.total} confirmées
          </small>
        </div>

        <div className="app-order-card" style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--app-text-muted)", fontSize: 12, fontWeight: 700 }}>
            <Truck size={15} color="#2563eb" /> Taux de livraison
          </div>
          <div style={{ fontSize: 26, fontWeight: 900, marginTop: 6, color: "#2563eb" }}>
            {formatRate(metrics.summary.deliveryRate)}
          </div>
          <small style={{ color: "var(--app-text-muted)" }}>
            {metrics.summary.delivered} / {metrics.summary.shipped} expédiées ({formatRate(metrics.summary.deliveredOfTotalRate)} / créées)
          </small>
        </div>

        <div className="app-order-card" style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--app-text-muted)", fontSize: 12, fontWeight: 700 }}>
            <RotateCcw size={15} color="#dc2626" /> Retours &amp; CA Livré
          </div>
          <div style={{ fontSize: 22, fontWeight: 900, marginTop: 6 }}>
            {formatDZD(metrics.summary.deliveredRevenue)}
          </div>
          <small style={{ color: "var(--app-text-muted)" }}>
            {metrics.summary.returned} retour(s) ({formatRate(metrics.summary.returnRate)})
          </small>
        </div>
      </div>

      <MetricsTable
        title="Comparatif : Vraies commandes vs Abandonnées transférées"
        subtitle="Vue globale détaillée des taux de confirmation et livraison selon l'origine"
        rows={metrics.byOrigin}
        emptyText="Aucune commande sur cette période."
      />

      <MetricsTable
        title="Performance par Plateforme (Source)"
        subtitle="Comparaison Meta Ads, TikTok Ads, Google Sheet et Direct"
        rows={metrics.byPlatform}
        emptyText="Aucune commande sur cette période."
      />

      <MetricsTable
        title="Performance par Produit"
        subtitle="Taux de confirmation, taux de livraison et chiffre d'affaires livré par produit"
        rows={metrics.byProduct}
        emptyText="Aucun produit commandé sur cette période."
      />

      <MetricsTable
        title="Matrice Plateforme × Produit"
        subtitle="Détail croisé de chaque produit selon la plateforme d'acquisition"
        rows={metrics.matrix}
        emptyText="Aucune donnée croisée sur cette période."
      />

      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--app-text-muted)", paddingInline: 4 }}>
        <PackageCheck size={14} />
        <span>
          % Confirmation = (Confirmées + Expédiées) / Créées · % Livraison = Livrées / Expédiées
        </span>
      </div>
    </section>
  );
}
