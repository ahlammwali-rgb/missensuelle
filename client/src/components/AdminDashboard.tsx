import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadAdminResumeState, saveAdminResumeState } from "@/lib/admin-resume";
import {
  AlarmClock,
  AlertTriangle,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  History,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  PhoneOff,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  Sparkles,
  TrendingUp,
  UserCheck,
  XCircle,
} from "lucide-react";
import { formatDZD, getCatalogProducts, type Order, type OrderStatus } from "@/lib/store-data";
import { formatOrderDate, getOrderStats, orderMatchesPeriod, parseOrderDate } from "@/lib/admin-orders";
import type { VisitAnalyticsData } from "@shared/siteVisits";
import { DEFAULT_STORE_ID, type StoreBrandConfig } from "@shared/stores";
import { VisitsAnalyticsChart } from "@/components/VisitsAnalyticsChart";
import {
  GcomeKpiBellIcon,
  GcomeKpiChartIcon,
  GcomeKpiCheckIcon,
  GcomeKpiWalletIcon,
  GcomeWhatsAppLogo,
} from "@/components/GcomeIcons";

type Props = {
  orders: Order[];
  allOrders?: Order[];
  filtered: Order[];
  activeStatus: "all" | OrderStatus;
  setActiveStatus: (value: "all" | OrderStatus) => void;
  query: string;
  setQuery: (value: string) => void;
  period: string;
  setPeriod: (value: string) => void;
  onSelect: (order: Order) => void;
  onCall: (phone: string) => void;
  onCallOrder?: (order: Order) => void;
  onWhatsAppOrder?: (order: Order) => void;
  onOpenHistory?: (order: Order) => void;
  onOpenPostponeModal?: (order: Order) => void;
  onOpenCancelModal?: (order: Order) => void;
  onSetNrpLevel?: (id: string, level: 1 | 2 | 3) => void;
  onExport: () => void;
  onCreateOrder?: () => void;
  onUpdateStatus?: (id: string, status: OrderStatus) => void;
  onSetCarrier?: (id: string, carrier: "ecom" | "ecotrack" | "zrexpress") => void;
  stores?: StoreBrandConfig[];
  activeStoreId?: string;
  setActiveStoreId?: (storeId: string) => void;
  heroBanner?: ReactNode;
  stockPanel: ReactNode;
  visitAnalytics?: VisitAnalyticsData;
  visitAnalyticsLoading?: boolean;
  visitAnalyticsFetching?: boolean;
  onRefreshVisits?: () => void;
};

const activeDashboardStatuses: OrderStatus[] = ["nouvelle", "confirmee", "reportee", "ne_repond_pas", "annulee"];

const labels: Record<OrderStatus, { label: string; icon: string }> = {
  nouvelle: { label: "Nouvelles", icon: "🟡" },
  confirmee: { label: "Confirmées", icon: "🟢" },
  transferee: { label: "Transférées", icon: "🟣" },
  reportee: { label: "Reportées", icon: "🔵" },
  ne_repond_pas: { label: "Sans réponse", icon: "🟠" },
  annulee: { label: "Annulées", icon: "🔴" },
};

const statusMeta: Record<OrderStatus, { label: string; badgeClass: string; cardClass: string }> = {
  nouvelle: {
    label: "Nouvelle commande",
    badgeClass: "badge-status-nouvelle",
    cardClass: "card-status-nouvelle",
  },
  confirmee: {
    label: "Confirmée",
    badgeClass: "badge-status-confirmee",
    cardClass: "card-status-confirmee",
  },
  transferee: {
    label: "Transférée E-com",
    badgeClass: "badge-status-transferee",
    cardClass: "card-status-transferee",
  },
  reportee: {
    label: "Reportée",
    badgeClass: "badge-status-reportee",
    cardClass: "card-status-reportee",
  },
  ne_repond_pas: {
    label: "Sans réponse",
    badgeClass: "badge-status-ne_repond_pas",
    cardClass: "card-status-ne_repond_pas",
  },
  annulee: {
    label: "Annulée",
    badgeClass: "badge-status-annulee",
    cardClass: "card-status-annulee",
  },
};

const PAGE_SIZE = 40;

function KpiSparkline({
  color,
  gradId,
  points,
  backPoints,
}: {
  color: string;
  gradId: string;
  points: string;
  backPoints: string;
}) {
  return (
    <svg
      className="gcome-kpi-spark"
      viewBox="0 0 180 54"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${gradId}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.08" />
          <stop offset="60%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0.34" />
        </linearGradient>
        <linearGradient id={gradId} x1="0" y1="0.2" x2="1" y2="0.8">
          <stop offset="0%" stopColor={color} stopOpacity="0.18" />
          <stop offset="55%" stopColor={color} stopOpacity="0.42" />
          <stop offset="100%" stopColor={color} stopOpacity="0.62" />
        </linearGradient>
      </defs>
      <path d={`${backPoints} L 180 54 L 0 54 Z`} fill={`url(#${gradId}-bg)`} />
      <path d={`${points} L 180 54 L 0 54 Z`} fill={`url(#${gradId})`} />
      <path
        d={points}
        fill="none"
        stroke={color}
        strokeOpacity="0.55"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AdminDashboard({
  orders,
  allOrders,
  filtered,
  activeStatus,
  setActiveStatus,
  query,
  setQuery,
  period,
  setPeriod,
  onSelect,
  onCall,
  onCallOrder,
  onWhatsAppOrder,
  onOpenHistory,
  onOpenPostponeModal,
  onOpenCancelModal,
  onSetNrpLevel,
  onExport,
  onCreateOrder,
  onUpdateStatus,
  onSetCarrier,
  stores,
  activeStoreId,
  setActiveStoreId,
  heroBanner,
  stockPanel,
  visitAnalytics,
  visitAnalyticsLoading,
  visitAnalyticsFetching,
  onRefreshVisits,
}: Props) {
  const stats = useMemo(() => getOrderStats(orders), [orders]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nrpSubFilter, setNrpSubFilter] = useState<"all" | 1 | 2 | 3>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | "facebook" | "tiktok" | "sheet" | "other">("all");
  const [openNrpMenuOrderId, setOpenNrpMenuOrderId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(() =>
    Math.max(PAGE_SIZE, loadAdminResumeState()?.visibleLimit ?? PAGE_SIZE)
  );
  const didMountFilterResetRef = useRef(false);
  const [kpiSlideIndex, setKpiSlideIndex] = useState<0 | 1>(0);
  const kpiSliderRef = React.useRef<HTMLDivElement | null>(null);

  const goToKpiSlide = (idx: 0 | 1) => {
    setKpiSlideIndex(idx);
    const track = kpiSliderRef.current;
    if (track) {
      track.scrollTo({ left: idx * track.clientWidth, behavior: "smooth" });
    }
  };

  const handleKpiTrackScroll = () => {
    const track = kpiSliderRef.current;
    if (!track || track.clientWidth <= 0) return;
    const idx = Math.round(track.scrollLeft / track.clientWidth) >= 1 ? 1 : 0;
    if (idx !== kpiSlideIndex) setKpiSlideIndex(idx);
  };

  const detailedKpiStats = useMemo(() => {
    let cancelledAmount = 0;
    let postponedAmount = 0;
    let nrpAmount = 0;
    let nrp1 = 0;
    let nrp2 = 0;
    let nrp3 = 0;
    let duePostponed = 0;
    const nowMs = Date.now();
    for (const o of orders) {
      if (o.status === "annulee") cancelledAmount += Number(o.total) || 0;
      if (o.status === "reportee") {
        postponedAmount += Number(o.total) || 0;
        if (o.postponedUntil && new Date(o.postponedUntil).getTime() <= nowMs) duePostponed++;
      }
      if (o.status === "ne_repond_pas") {
        nrpAmount += Number(o.total) || 0;
        const lvl = o.nrpLevel ?? 1;
        if (lvl === 1) nrp1++;
        else if (lvl === 2) nrp2++;
        else if (lvl === 3) nrp3++;
      }
    }
    return { cancelledAmount, postponedAmount, nrpAmount, nrp1, nrp2, nrp3, duePostponed };
  }, [orders]);

  const productImageByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const prod of getCatalogProducts()) {
      if (!prod.image) continue;
      if (prod.id) map.set(prod.id.toLowerCase(), prod.image);
      if (prod.slug) map.set(prod.slug.toLowerCase(), prod.image);
      if (prod.name) map.set(prod.name.toLowerCase().trim(), prod.image);
      if (prod.arName) map.set(prod.arName.toLowerCase().trim(), prod.image);
    }
    return map;
  }, []);

  const resolveOrderImage = (order: Order): string | undefined => {
    if (order.productId && productImageByKey.has(order.productId.toLowerCase())) {
      return productImageByKey.get(order.productId.toLowerCase());
    }
    const cleanProd = (order.product || "").split("×")[0].split("(")[0].trim().toLowerCase();
    if (cleanProd && productImageByKey.has(cleanProd)) {
      return productImageByKey.get(cleanProd);
    }
    for (const [key, img] of productImageByKey.entries()) {
      if (cleanProd && (cleanProd.includes(key) || key.includes(cleanProd))) {
        return img;
      }
    }
    return undefined;
  };

  useEffect(() => {
    if (!didMountFilterResetRef.current) {
      didMountFilterResetRef.current = true;
      return;
    }
    setVisibleLimit(PAGE_SIZE);
  }, [activeStatus, query, period, nrpSubFilter, sourceFilter]);

  useEffect(() => {
    saveAdminResumeState({ visibleLimit });
  }, [visibleLimit]);

  const copyId = async (id: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(id);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1800);
      }
    } catch {}
  };

  const hasUndatedOrders = useMemo(
    () => orders.some(order => !parseOrderDate(order.createdAt)),
    [orders],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<OrderStatus, number> = {
      nouvelle: 0,
      confirmee: 0,
      transferee: 0,
      reportee: 0,
      ne_repond_pas: 0,
      annulee: 0,
    };
    for (const order of orders) {
      counts[order.status] = (counts[order.status] || 0) + 1;
    }
    return counts;
  }, [orders]);

  const resolveOrderSourceChannel = (order: Order): "facebook" | "tiktok" | "sheet" | "google" | "direct" => {
    if (
      order.id.startsWith("MS-GS-") ||
      order.id.startsWith("MS-TT-") ||
      (order.note || "").includes("Google Sheet") ||
      (order.note || "").includes("Lead TikTok Ads")
    ) {
      return "sheet";
    }
    return order.attribution?.channel || "direct";
  };

  const sourceCounts = useMemo(() => {
    const base = (allOrders ?? orders).filter(o => !o.archived && orderMatchesPeriod(o, period));
    let facebook = 0;
    let tiktok = 0;
    let sheet = 0;
    let other = 0;
    for (const order of base) {
      const ch = resolveOrderSourceChannel(order);
      if (ch === "facebook") facebook += 1;
      else if (ch === "tiktok") tiktok += 1;
      else if (ch === "sheet") sheet += 1;
      else other += 1;
    }
    return { all: base.length, facebook, tiktok, sheet, other };
  }, [allOrders, orders, period]);

  const displayedOrders = useMemo(() => {
    let list =
      activeStatus === "ne_repond_pas" && nrpSubFilter !== "all"
        ? filtered.filter(order => (order.nrpLevel ?? 1) === nrpSubFilter)
        : filtered;
    if (sourceFilter !== "all") {
      list = list.filter(order => {
        const ch = resolveOrderSourceChannel(order);
        if (sourceFilter === "facebook") return ch === "facebook";
        if (sourceFilter === "tiktok") return ch === "tiktok";
        if (sourceFilter === "sheet") return ch === "sheet";
        return ch !== "facebook" && ch !== "tiktok" && ch !== "sheet";
      });
    }
    return list;
  }, [filtered, activeStatus, nrpSubFilter, sourceFilter]);

  const visibleOrders = useMemo(
    () => displayedOrders.slice(0, visibleLimit),
    [displayedOrders, visibleLimit],
  );

  return (
    <div className="admin-app-dashboard">
      {/* ===== VISITES SITE & PRODUITS WAW (AVANT LES 4 BLOCS) ===== */}
      <VisitsAnalyticsChart
        data={visitAnalytics}
        isLoading={visitAnalyticsLoading}
        isRefreshing={visitAnalyticsFetching}
        onRefresh={onRefreshVisits}
        orders={allOrders ?? orders}
        catalog={getCatalogProducts()}
        onSelectProductFilter={productName => setQuery(productName)}
        onDateFilterChange={nextPeriod => setPeriod(nextPeriod)}
      />

      {/* ===== SLIDER KPI CARDS GCOME (2 × 4 BLOCS) ===== */}
      <div className="gcome-kpi-slider-wrap">
        <div className="gcome-kpi-slider-bar">
          <span className="gcome-kpi-slider-label">Statistiques</span>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <div className="gcome-kpi-slider-tabs" role="tablist" aria-label="Vues statistiques Dashboard">
              <button
                type="button"
                role="tab"
                aria-selected={kpiSlideIndex === 0}
                className={`gcome-kpi-slide-tab ${kpiSlideIndex === 0 ? "is-active" : ""}`}
                onClick={() => goToKpiSlide(0)}
              >
                Général
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kpiSlideIndex === 1}
                className={`gcome-kpi-slide-tab ${kpiSlideIndex === 1 ? "is-active" : ""}`}
                onClick={() => goToKpiSlide(1)}
              >
                Par Statut
              </button>
            </div>

            <div className="gcome-kpi-slider-nav">
              <button
                type="button"
                className="gcome-kpi-arrow"
                onClick={() => goToKpiSlide(0)}
                disabled={kpiSlideIndex === 0}
                aria-label="Voir les 4 blocs généraux"
              >
                <ChevronRight size={14} style={{ transform: "rotate(180deg)" }} />
              </button>
              <button
                type="button"
                className="gcome-kpi-arrow"
                onClick={() => goToKpiSlide(1)}
                disabled={kpiSlideIndex === 1}
                aria-label="Slider vers les 4 blocs Confirmées, Annulées, NRP, Reportées"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>

        <div
          ref={kpiSliderRef}
          className="gcome-kpi-slider-track"
          onScroll={handleKpiTrackScroll}
        >
          {/* SLIDE 1 : VUE GLOBALE (4 BLOCS ORIGINAUX) */}
          <div className="gcome-kpi-slide">
            <section className="app-kpi-grid">
              <div className="app-kpi-card kpi-gradient-purple">
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill"><GcomeKpiChartIcon /></span>
                  <span className="app-kpi-title">Total Commandes</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{stats.count}</strong>
                  <span className="app-kpi-sub">
                    {period === "Toutes les dates" ? "Période globale" : period}
                  </span>
                </div>
                <KpiSparkline
                  color="#8b5cf6"
                  gradId="spark-purple"
                  backPoints="M0 44 C 24 41, 44 45, 76 34 C 102 25, 118 32, 146 20 C 162 13, 172 11, 180 8"
                  points="M0 48 C 28 45, 52 38, 86 24 C 110 15, 130 28, 152 17 C 165 11, 173 6, 180 4"
                />
              </div>

              <div className="app-kpi-card kpi-gradient-orange">
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill pulse-orange"><GcomeKpiBellIcon /></span>
                  <span className="app-kpi-title">À traiter d'urgence</span>
                  {stats.pending > 0 && <span className="gcome-urgent-tri" aria-hidden="true"><AlertTriangle size={13} strokeWidth={2.5} /></span>}
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{stats.pending}</strong>
                  <span className="app-kpi-sub">
                    {stats.pending ? "Nouvelles en attente d'appel" : "Toutes traitées ! 🎉"}
                  </span>
                </div>
                <KpiSparkline
                  color="#f59e0b"
                  gradId="spark-orange"
                  backPoints="M0 46 C 24 42, 46 34, 72 38 C 96 42, 116 28, 144 26 C 162 25, 171 17, 180 12"
                  points="M0 50 C 26 46, 48 39, 76 43 C 100 46, 122 33, 148 24 C 162 19, 172 15, 180 11"
                />
              </div>

              <div className="app-kpi-card kpi-gradient-mint">
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill"><GcomeKpiCheckIcon /></span>
                  <span className="app-kpi-title">Taux Confirmation</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">
                    {stats.confirmationRate === null ? "—" : `${new Intl.NumberFormat("fr-DZ", { maximumFractionDigits: 1 }).format(stats.confirmationRate)} %`}
                  </strong>
                  <span className="app-kpi-sub">
                    {stats.count ? `${stats.confirmedCount} confirmée(s) sur ${stats.count}` : "0 commande"}
                  </span>
                </div>
                <KpiSparkline
                  color="#10b981"
                  gradId="spark-mint"
                  backPoints="M0 46 C 32 45, 56 41, 90 30 C 118 22, 138 25, 162 13 C 171 9, 176 7, 180 5"
                  points="M0 50 C 30 48, 52 46, 86 38 C 114 31, 134 26, 156 16 C 168 10, 174 7, 180 4"
                />
              </div>

              <div className="app-kpi-card kpi-gradient-blue">
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill"><GcomeKpiWalletIcon /></span>
                  <span className="app-kpi-title">Montant Confirmé</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{formatDZD(stats.confirmedAmount)}</strong>
                  <span className="app-kpi-sub">Prêt pour expédition COD</span>
                </div>
                <KpiSparkline
                  color="#3b82f6"
                  gradId="spark-blue"
                  backPoints="M0 45 C 24 41, 48 44, 78 36 C 106 28, 128 33, 152 21 C 166 15, 173 14, 180 11"
                  points="M0 49 C 28 45, 52 47, 82 39 C 110 32, 132 35, 156 24 C 168 18, 174 16, 180 12"
                />
              </div>
            </section>
          </div>

          {/* SLIDE 2 : 4 BLOCS STATUTS DÉTAILLÉS (CLIQUABLES POUR FILTRER) */}
          <div className="gcome-kpi-slide">
            <section className="app-kpi-grid">
              <button
                type="button"
                className={`app-kpi-card kpi-gradient-mint is-clickable ${activeStatus === "confirmee" ? "is-selected-filter" : ""}`}
                onClick={() => setActiveStatus("confirmee")}
              >
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill" style={{ background: "rgba(16,185,129,0.14)", color: "#059669" }}>
                    <CheckCircle2 size={17} />
                  </span>
                  <span className="app-kpi-title">Confirmées</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{statusCounts.confirmee}</strong>
                  <span className="app-kpi-sub">{formatDZD(stats.confirmedAmount)}</span>
                </div>
                <KpiSparkline
                  color="#10b981"
                  gradId="spark-slide-conf"
                  backPoints="M0 46 C 32 42, 60 36, 92 26 C 122 18, 148 19, 180 6"
                  points="M0 50 C 30 46, 58 41, 90 31 C 120 22, 145 14, 180 4"
                />
              </button>

              <button
                type="button"
                className={`app-kpi-card kpi-gradient-rose is-clickable ${activeStatus === "annulee" ? "is-selected-filter" : ""}`}
                onClick={() => setActiveStatus("annulee")}
              >
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill" style={{ background: "rgba(239,68,68,0.14)", color: "#dc2626" }}>
                    <XCircle size={17} />
                  </span>
                  <span className="app-kpi-title">Annulées</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{statusCounts.annulee}</strong>
                  <span className="app-kpi-sub">{formatDZD(detailedKpiStats.cancelledAmount)}</span>
                </div>
                <KpiSparkline
                  color="#ef4444"
                  gradId="spark-slide-cancel"
                  backPoints="M0 24 C 34 26, 62 34, 96 38 C 126 42, 154 44, 180 46"
                  points="M0 18 C 30 22, 58 30, 92 34 C 124 38, 150 42, 180 45"
                />
              </button>

              <button
                type="button"
                className={`app-kpi-card kpi-gradient-orange is-clickable ${activeStatus === "ne_repond_pas" ? "is-selected-filter" : ""}`}
                onClick={() => setActiveStatus("ne_repond_pas")}
              >
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill" style={{ background: "rgba(245,158,11,0.16)", color: "#d97706" }}>
                    <PhoneOff size={17} />
                  </span>
                  <span className="app-kpi-title">Ne Répond Pas</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{statusCounts.ne_repond_pas}</strong>
                  <span className="app-kpi-sub gcome-kpi-nrp-mini-row">
                    NRP1: {detailedKpiStats.nrp1} · NRP2: {detailedKpiStats.nrp2} · NRP3: {detailedKpiStats.nrp3}
                  </span>
                </div>
                <KpiSparkline
                  color="#f59e0b"
                  gradId="spark-slide-nrp"
                  backPoints="M0 40 C 30 32, 58 44, 92 28 C 122 18, 150 32, 180 18"
                  points="M0 44 C 28 38, 56 46, 88 31 C 118 22, 148 34, 180 20"
                />
              </button>

              <button
                type="button"
                className={`app-kpi-card kpi-gradient-purple is-clickable ${activeStatus === "reportee" ? "is-selected-filter" : ""}`}
                onClick={() => setActiveStatus("reportee")}
              >
                <div className="app-kpi-header">
                  <span className="app-kpi-icon-pill" style={{ background: "rgba(139,92,246,0.14)", color: "#7c3aed" }}>
                    <Clock size={17} />
                  </span>
                  <span className="app-kpi-title">Reportées</span>
                </div>
                <div className="app-kpi-body">
                  <strong className="app-kpi-num">{statusCounts.reportee}</strong>
                  <span className="app-kpi-sub">
                    {detailedKpiStats.duePostponed > 0
                      ? `🚨 ${detailedKpiStats.duePostponed} rappel(s) · ${formatDZD(detailedKpiStats.postponedAmount)}`
                      : formatDZD(detailedKpiStats.postponedAmount)}
                  </span>
                </div>
                <KpiSparkline
                  color="#8b5cf6"
                  gradId="spark-slide-rep"
                  backPoints="M0 42 C 28 36, 54 30, 88 36 C 120 42, 148 22, 180 16"
                  points="M0 46 C 30 39, 58 32, 92 38 C 124 44, 152 24, 180 18"
                />
              </button>
            </section>
          </div>
        </div>
      </div>

      {/* ===== MAIN GRID: ORDERS + SIDEBAR ===== */}
      <section className="app-main-grid">
        <div className="app-orders-container">
          {/* Header Bar */}
          <div className="app-panel-head">
            <div className="app-head-left">
              <span className="app-head-badge">Gestion Directe</span>
              <h2 className="app-head-title">
                Flux Commandes <span className="app-count-bubble">{displayedOrders.length}</span>
              </h2>
            </div>
            <div className="gcome-flux-actions">
              {onCreateOrder && (
                <button
                  type="button"
                  className="gcome-new-order-btn"
                  onClick={onCreateOrder}
                >
                  <Plus size={16} />
                  <span>Nouvelle commande</span>
                </button>
              )}
              <button
                type="button"
                className="app-export-btn"
                onClick={onExport}
                disabled={!displayedOrders.length}
              >
                <ExternalLink size={15} />
                <span>Exporter CSV</span>
              </button>
            </div>
          </div>

          {/* Search & Period Filter */}
          <div className="app-filter-bar">
            <div className="app-search-box">
              <Search size={18} className="app-search-icon" />
              <input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Rechercher par client, téléphone ou ID..."
                className="app-search-input"
              />
              {query && (
                <button
                  type="button"
                  className="app-clear-search"
                  onClick={() => setQuery("")}
                >
                  ✕
                </button>
              )}
            </div>

            <div className="app-period-select">
              <Calendar size={15} />
              <select value={period} onChange={event => setPeriod(event.target.value)}>
                <option>Toutes les dates</option>
                <option>Aujourd'hui</option>
                <option>Hier</option>
                <option>7 derniers jours</option>
                <option>14 derniers jours</option>
                <option>30 derniers jours</option>
                {period.startsWith("custom:") && (
                  <option value={period}>
                    Du {period.split(":")[1] || "..."} au {period.split(":")[2] || "..."}
                  </option>
                )}
              </select>
              <ChevronDown size={14} className="app-select-arrow" />
            </div>
          </div>

          {hasUndatedOrders && (
            <p className="admin-order-date-note">
              Les anciennes commandes sans date précise sont conservées sous « Toutes les dates ».
            </p>
          )}

          <div
            className="app-status-carousel"
            style={{ marginBottom: 8, paddingTop: 2 }}
            role="group"
            aria-label="Provenance publicitaire des commandes"
          >
            <button
              type="button"
              className={`app-status-tab ${sourceFilter === "all" ? "active" : ""}`}
              onClick={() => setSourceFilter("all")}
            >
              🌐 Toutes sources <span className="app-tab-count">{sourceCounts.all}</span>
            </button>
            <button
              type="button"
              className={`app-status-tab ${sourceFilter === "facebook" ? "active" : ""}`}
              style={
                sourceFilter === "facebook"
                  ? { borderColor: "#1877f2", background: "rgba(24, 119, 242, 0.14)", color: "#1877f2" }
                  : { borderColor: "rgba(24, 119, 242, 0.25)", color: "#1877f2" }
              }
              onClick={() => setSourceFilter("facebook")}
            >
              📘 Meta Ads <span className="app-tab-count">{sourceCounts.facebook}</span>
            </button>
            <button
              type="button"
              className={`app-status-tab ${sourceFilter === "tiktok" ? "active" : ""}`}
              style={
                sourceFilter === "tiktok"
                  ? { borderColor: "#db2777", background: "rgba(236, 72, 153, 0.14)", color: "#db2777" }
                  : { borderColor: "rgba(236, 72, 153, 0.25)", color: "#db2777" }
              }
              onClick={() => setSourceFilter("tiktok")}
            >
              🎵 TikTok Ads <span className="app-tab-count">{sourceCounts.tiktok}</span>
            </button>
            <button
              type="button"
              className={`app-status-tab ${sourceFilter === "sheet" ? "active" : ""}`}
              style={
                sourceFilter === "sheet"
                  ? { borderColor: "#059669", background: "rgba(16, 185, 129, 0.14)", color: "#059669" }
                  : { borderColor: "rgba(16, 185, 129, 0.25)", color: "#059669" }
              }
              onClick={() => setSourceFilter("sheet")}
            >
              📄 Sheet <span className="app-tab-count">{sourceCounts.sheet}</span>
            </button>
            <button
              type="button"
              className={`app-status-tab ${sourceFilter === "other" ? "active" : ""}`}
              onClick={() => setSourceFilter("other")}
            >
              🔗 Direct / Autre <span className="app-tab-count">{sourceCounts.other}</span>
            </button>
          </div>

          {stores && stores.length > 1 && setActiveStoreId && (
            <div
              className="app-status-carousel"
              style={{ marginBottom: 10, paddingTop: 2 }}
              role="group"
              aria-label="Filtrer par boutique"
            >
              <button
                type="button"
                className={`app-status-tab ${!activeStoreId || activeStoreId === "all" ? "active" : ""}`}
                onClick={() => setActiveStoreId("all")}
              >
                🏪 Toutes boutiques
              </button>
              {stores.map(st => {
                const count = allOrders?.filter(o => (o.storeId || DEFAULT_STORE_ID) === st.id).length ?? 0;
                const isSel = activeStoreId === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    className={`app-status-tab ${isSel ? "active" : ""}`}
                    style={
                      isSel
                        ? { borderColor: st.accentColor || "#6366f1", background: `${st.accentColor || "#6366f1"}18` }
                        : undefined
                    }
                    onClick={() => setActiveStoreId(st.id)}
                  >
                    <span
                      style={{
                        display: "inline-block",
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        background: st.accentColor || "#6366f1",
                        marginRight: 6,
                      }}
                    />
                    {st.name} <span>{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Status Tabs Carousel */}
          <div className="app-status-carousel" role="tablist">
            <button
              type="button"
              className={`app-status-tab ${activeStatus === "all" ? "active" : ""}`}
              onClick={() => setActiveStatus("all")}
            >
              <span>Toutes</span>
              <b className="app-tab-count">{orders.length}</b>
            </button>
            {activeDashboardStatuses.map(status => {
              const count = statusCounts[status] ?? 0;
              const meta = labels[status];
              return (
                <button
                  key={status}
                  type="button"
                  className={`app-status-tab tab-${status} ${activeStatus === status ? "active" : ""}`}
                  onClick={() => setActiveStatus(status)}
                >
                  <span className={`gcome-status-orb orb-${status}`} aria-hidden="true" />
                  <span>{meta.label}</span>
                  <b className="app-tab-count">{count}</b>
                </button>
              );
            })}
          </div>

          {/* Sub-filter NRP 1 / NRP 2 / NRP 3 when viewing Sans réponse */}
          {activeStatus === "ne_repond_pas" && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "8px",
                marginBottom: "14px",
                padding: "10px 12px",
                background: "rgba(245, 158, 11, 0.08)",
                border: "1px solid rgba(245, 158, 11, 0.25)",
                borderRadius: "14px",
                alignItems: "center",
              }}
            >
              <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "#92400e", marginRight: "4px" }}>
                Filtrer par tentative :
              </span>
              {([
                { key: "all" as const, label: "Tous les NRP", count: filtered.length },
                {
                  key: 1 as const,
                  label: "🟠 NRP 1 (1er appel)",
                  count: filtered.filter(o => (o.nrpLevel ?? 1) === 1).length,
                },
                {
                  key: 2 as const,
                  label: "🟠 NRP 2 (2e appel)",
                  count: filtered.filter(o => o.nrpLevel === 2).length,
                },
                {
                  key: 3 as const,
                  label: "🔴 NRP 3 (Dernière relance)",
                  count: filtered.filter(o => o.nrpLevel === 3).length,
                },
              ]).map(tab => (
                <button
                  key={String(tab.key)}
                  type="button"
                  onClick={() => setNrpSubFilter(tab.key)}
                  className={`gcome-nrp-subtab ${nrpSubFilter === tab.key ? "is-active" : ""}`}
                >
                  <span>{tab.label}</span>
                  <b>{tab.count}</b>
                </button>
              ))}
            </div>
          )}

          {/* Orders Stream Cards */}
          <div className="app-orders-stream">
            {visibleOrders.map(order => {
              const isNew = order.status === "nouvelle";
              const meta = statusMeta[order.status] ?? statusMeta.nouvelle;
              const statusLabel =
                order.status === "ne_repond_pas"
                  ? `Sans réponse · NRP ${order.nrpLevel ?? 1}/3`
                  : meta.label;
              const handlerName = order.confirmedByName || order.assignedToName;
              const isPostponeDue =
                order.status === "reportee" &&
                Boolean(order.postponedUntil) &&
                new Date(order.postponedUntil!).getTime() <= Date.now();

              return (
                <article
                  key={order.id}
                  className={`app-order-card ${meta.cardClass} ${isNew ? "is-new-card" : ""}`}
                >
                  {/* Top Bar: Dedicated Status Badge on Left + Date on Right */}
                  <div className="aoc-top">
                    <div className="aoc-status-badge-wrap" style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                      <span className={`aoc-status-pill ${meta.badgeClass}`}>
                        {isNew ? (
                          <span className="gcome-bolt-icon" aria-hidden="true">⚡</span>
                        ) : (
                          <span className="aoc-status-glow-dot" />
                        )}
                        <span className="aoc-status-text">{statusLabel}</span>
                      </span>
                      {order.rouletteRound === 2 && (
                        <span
                          className="gcome-roulette-badge"
                          title="Commande passée en 2ème chance via Roulette NRP 3. Un NRP 3 ici annulera et archivera la commande."
                        >
                          🎰 Roulette Tour 2
                        </span>
                      )}
                      {order.status === "transferee" && (
                        <span className="aoc-carrier-tag">E-com Delivery</span>
                      )}
                      {(() => {
                        const sid = order.storeId || DEFAULT_STORE_ID;
                        const matchedStore = stores?.find(s => s.id === sid);
                        const label = order.storeName || matchedStore?.name;
                        if (!label || ((stores?.length ?? 0) <= 1 && sid === DEFAULT_STORE_ID)) return null;
                        const accent = matchedStore?.accentColor || (sid === DEFAULT_STORE_ID ? "#ec4899" : "#6366f1");
                        return (
                          <span
                            className="gcome-meta-badge"
                            style={{
                              background: `${accent}1a`,
                              color: accent,
                              border: `1px solid ${accent}40`,
                            }}
                            title={`Boutique : ${label}`}
                          >
                            🏪 {label}
                          </span>
                        );
                      })()}
                      {order.isDelivered && (
                        <span className="gcome-meta-badge gcome-meta-badge--green">
                          📦 Livrée ✅
                        </span>
                      )}
                      {handlerName && (
                        <span
                          className="gcome-meta-badge gcome-meta-badge--indigo"
                          title="Confirmateur en charge de cette commande"
                        >
                          <UserCheck size={12} />
                          <span>Suivi par : {handlerName}</span>
                        </span>
                      )}
                      {(order.callCount ?? 0) > 0 && (
                        <span
                          className="gcome-meta-badge gcome-meta-badge--green"
                          title="Nombre d'appels effectués sur cette commande"
                        >
                          📞 {order.callCount} appel{(order.callCount ?? 0) > 1 ? "s" : ""}
                        </span>
                      )}
                    </div>

                    <span className="aoc-date">
                      <Calendar size={12} aria-hidden="true" />
                      <span>{formatOrderDate(order.createdAt)}</span>
                    </span>
                  </div>

                  {/* ID Row: Wrap-Safe, Break-All, Clean Copy */}
                  <div className="aoc-id-row gcome-id-bar">
                    <button
                      type="button"
                      className="aoc-id-btn"
                      onClick={() => copyId(order.id)}
                      title="Cliquer pour copier l'identifiant"
                    >
                      <span className="aoc-id-left">
                        <span className="aoc-id-hash">#</span>
                        <strong className="aoc-id">{order.id}</strong>
                      </span>
                      <span className="aoc-copy-hint">
                        {copiedId === order.id ? "Copié !" : <Copy size={13} />}
                      </span>
                    </button>
                  </div>

                  {/* Postponed Reminder Banner */}
                  {order.status === "reportee" && (
                    <div className={`gcome-postpone-banner ${isPostponeDue ? "is-due" : ""}`}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                        <AlarmClock size={15} />
                        {order.postponedUntil ? (
                          <>
                            {isPostponeDue ? "🚨 RAPPEL ÉCHU — À rappeler maintenant : " : "⏰ Rappel programmé : "}
                            <b>
                              {new Intl.DateTimeFormat("fr-DZ", {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                              }).format(new Date(order.postponedUntil))}
                            </b>
                          </>
                        ) : (
                          "⏰ Reportée (sans date ni heure précise)"
                        )}
                        {order.postponedNote ? ` — « ${order.postponedNote} »` : ""}
                      </span>
                      {onOpenPostponeModal && (
                        <button
                          type="button"
                          onClick={() => onOpenPostponeModal(order)}
                          className="gcome-postpone-edit-btn"
                        >
                          Modifier l'heure
                        </button>
                      )}
                    </div>
                  )}

                  {/* Cancellation Reason Banner */}
                  {order.status === "annulee" && order.cancelReason && (
                    <div className="gcome-cancel-banner">
                      ❌ Motif d'annulation : <b>{order.cancelReason}</b>
                    </div>
                  )}

                  {/* Customer Block (2-Column Split Grid matching Mockup) */}
                  <div className="aoc-customer-box gcome-customer-box">
                    <div className="gcome-cust-col">
                      <div className="aoc-avatar gcome-initials-avatar">
                        {(() => {
                          const raw = (order.customer || "CL").trim();
                          const words = raw.split(/\s+/).filter(Boolean);
                          if (words.length >= 2) {
                            return `${Array.from(words[0])[0] ?? ""}${Array.from(words[1])[0] ?? ""}`.toUpperCase();
                          }
                          return Array.from(raw).slice(0, 2).join("").toUpperCase();
                        })()}
                      </div>

                      <div className="aoc-customer-details">
                        <span className="gcome-cust-eyebrow">Client</span>
                        <h3 className="aoc-name">{order.customer || "Cliente"}</h3>

                        <div className="aoc-loc-row">
                          <MapPin size={12} className="aoc-pin-icon" />
                          <span className="aoc-wilaya">
                            <b>{order.wilaya || "Wilaya non spécifiée"}</b>
                            {order.commune ? ` — ${order.commune}` : ""}
                          </span>
                        </div>

                        {order.address && (
                          <div className="aoc-address-text">
                            <small>| Adresse : {order.address}</small>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="gcome-contact-col">
                      <button
                        type="button"
                        className="gcome-call-col-btn"
                        onClick={() => (onCallOrder ? onCallOrder(order) : onCall(order.phone))}
                        aria-label={`Appeler ${order.customer || order.phone}`}
                        title="Appeler la cliente (enregistré dans l'historique)"
                      >
                        <span className="gcome-call-ico">
                          <Phone size={15} />
                        </span>
                        <span className="gcome-call-meta">
                          <small className="gcome-deliv-label">
                            {order.delivery === "office" ? "Bureau / Stopdesk" : "À domicile"}
                          </small>
                          <strong className="aoc-call-num">{order.phone}</strong>
                        </span>
                      </button>

                      {onWhatsAppOrder && (
                        <button
                          type="button"
                          className="gcome-wa-pill"
                          onClick={() => onWhatsAppOrder(order)}
                          title="Envoyer un message WhatsApp pré-rempli à la cliente"
                        >
                          <GcomeWhatsAppLogo />
                          <span>WhatsApp</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Order Content / Variants */}
                  {(() => {
                    const isExt =
                      order.productId === "p-005" ||
                      order.product.toLowerCase().includes("extension");
                    const cleanExtVariants = isExt && order.color
                      ? order.color
                          .split("+")
                          .map(part =>
                            part
                              .replace(/^\s*\d+\s*(\([^)]*\))?\s*:\s*/u, "")
                              .replace(/^\s*\[Art\.\d+\]\s*/i, "")
                              .trim()
                          )
                          .filter(Boolean)
                          .slice(0, 2)
                          .join(" + ")
                      : "";
                    const displayTitle = isExt
                      ? "Extensions Cheveux Naturels"
                      : order.product;
                    const hideAutoExtNote =
                      isExt &&
                      Boolean(order.note) &&
                      (order.note!.includes("عرض قطعتين") || order.note!.includes("1 achetée + 2ème gratuite"));

                    const prodThumb = resolveOrderImage(order);

                    return (
                      <>
                        <div className="aoc-product-row gcome-product-row">
                          {prodThumb ? (
                            <img
                              src={prodThumb}
                              alt={displayTitle}
                              className="gcome-prod-thumb"
                              loading="lazy"
                            />
                          ) : (
                            <div className="aoc-prod-badge gcome-prod-thumb-fallback">
                              <Package size={22} />
                            </div>
                          )}
                          <div className="gcome-prod-content">
                            <div className="aoc-prod-name-wrap">
                              <strong className="aoc-prod-title">{displayTitle}</strong>
                              <div className="aoc-prod-meta-tags">
                                {isExt ? (
                                  <>
                                    {cleanExtVariants && (
                                      <span className="aoc-chip aoc-chip-color">
                                        <Package size={12} aria-hidden="true" />
                                        <b>{cleanExtVariants}</b>
                                      </span>
                                    )}
                                    <span className="aoc-chip aoc-chip-qty">
                                      <b>1 achetée + 2ème gratuite 🎁</b>
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="aoc-chip aoc-chip-qty">
                                      Qté : <b>{order.quantity}</b>
                                    </span>
                                    {order.color && (
                                      <span className="aoc-chip aoc-chip-color">
                                        <Package size={12} aria-hidden="true" />
                                        <b>{order.color}</b>
                                      </span>
                                    )}
                                      {order.size && order.size.trim() !== "" && (
                                        <span className="aoc-chip aoc-chip-size">
                                          <b>{order.size}</b>
                                        </span>
                                      )}
                                    </>
                                  )}
                                {(() => {
                                  const sourceChannel = resolveOrderSourceChannel(order);
                                  const sourceLabel =
                                    sourceChannel === "facebook"
                                      ? "Meta Ads"
                                      : sourceChannel === "tiktok"
                                        ? "TikTok Ads"
                                        : sourceChannel === "sheet"
                                          ? "Sheet"
                                          : sourceChannel === "google"
                                            ? "Google"
                                            : "Direct";
                                  return (
                                    <span
                                      className={`aoc-chip aoc-chip-attr is-${sourceChannel}`}
                                      title={
                                        order.attribution?.capiSent
                                          ? `Source ${sourceLabel} · Conversions API Meta envoyée (${order.attribution.capiPixels ?? 1} pixel)`
                                          : order.attribution?.capiError
                                            ? `Source ${sourceLabel} · Erreur CAPI: ${order.attribution.capiError}`
                                            : `Source : ${sourceLabel}`
                                      }
                                    >
                                      <b>{sourceLabel}</b>
                                      {order.attribution?.capiSent ? <span>· CAPI ✓</span> : null}
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Dedicated TOTAL À ENCAISSER Bar */}
                        <div className="gcome-total-bar">
                          <span className="gcome-total-label">
                            <span aria-hidden="true">💰</span>
                            <span>TOTAL À ENCAISSER</span>
                          </span>
                          <strong className="gcome-total-value">{formatDZD(order.total)}</strong>
                        </div>

                        {order.note && !hideAutoExtNote && (
                          <div className="aoc-note-banner">
                            <span className="aoc-note-label">📝 Note :</span>
                            <span className="aoc-note-content">{order.note}</span>
                          </div>
                        )}
                      </>
                    );
                  })()}

                  {/* Complete 1-Tap Confirmation Actions Bar matching Mockup */}
                  <div className="aoc-actions-bar">
                    {order.status !== "confirmee" ? (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-confirm gcome-confirm-full"
                        onClick={() => onUpdateStatus?.(order.id, "confirmee")}
                      >
                        <CheckCircle2 size={17} />
                        <span>Confirmer</span>
                        <ChevronRight size={17} className="gcome-cta-chev" />
                      </button>
                    ) : (
                      <div className="aoc-tag-confirmed gcome-confirm-full">
                        <CheckCircle2 size={16} />
                        <span>Commande confirmée</span>
                      </div>
                    )}

                    {/* Bouton unique « Pas de réponse » qui ouvre les options au clic */}
                    <button
                      type="button"
                      className={`aoc-btn aoc-btn-noanswer ${openNrpMenuOrderId === order.id ? "is-open" : ""}`}
                      onClick={() => {
                        if (onSetNrpLevel) {
                          setOpenNrpMenuOrderId(prev => (prev === order.id ? null : order.id));
                        } else {
                          onUpdateStatus?.(order.id, "ne_repond_pas");
                        }
                      }}
                      title="Marquer Pas de réponse et choisir le niveau de relance (NRP 1, 2, 3 ou WhatsApp)"
                    >
                      <XCircle size={14} />
                      <span>
                        Pas de réponse
                        {order.status === "ne_repond_pas" ? ` (NRP ${order.nrpLevel ?? 1})` : ""}
                      </span>
                      {onSetNrpLevel && <ChevronDown size={13} />}
                    </button>

                    <button
                      type="button"
                      className="aoc-btn aoc-btn-postpone"
                      onClick={() =>
                        onOpenPostponeModal
                          ? onOpenPostponeModal(order)
                          : onUpdateStatus?.(order.id, "reportee")
                      }
                      title="Reporter la confirmation (avec date/heure optionnelle)"
                    >
                      <Clock size={14} />
                      <span>{order.status === "reportee" ? "Reprogrammer" : "Reporter"}</span>
                    </button>

                    {order.status !== "annulee" ? (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-cancel"
                        onClick={() =>
                          onOpenCancelModal
                            ? onOpenCancelModal(order)
                            : onUpdateStatus?.(order.id, "annulee")
                        }
                        title="Annuler la commande"
                      >
                        <XCircle size={14} />
                        <span>Annuler</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-reopen"
                        onClick={() => onUpdateStatus?.(order.id, "nouvelle")}
                        title="Rétablir en nouvelle commande"
                      >
                        <RotateCcw size={14} />
                        <span>Rétablir</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="aoc-btn aoc-btn-edit"
                      onClick={() => onSelect(order)}
                      title="Modifier les détails de la commande"
                    >
                      <Edit3 size={14} />
                      <span>Modifier</span>
                    </button>

                    {onOpenHistory && (
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-history gcome-history-full"
                        onClick={() => onOpenHistory(order)}
                        title="Voir l'historique complet des appels, modifications et statuts"
                      >
                        <History size={14} />
                        <span>Historique ({order.historyCount ?? order.history?.length ?? 1})</span>
                      </button>
                    )}
                  </div>

                  {order.status === "confirmee" && onSetCarrier && (
                    <div className="gcome-carrier-bar">
                      <span className="gcome-carrier-label">
                        🚚 Société de livraison liée :
                      </span>
                      <button
                        type="button"
                        className={`aoc-btn gcome-carrier-pill ${(!order.carrier || order.carrier === "ecom") ? "is-ecom" : ""}`}
                        onClick={() => onSetCarrier(order.id, "ecom")}
                      >
                        🚚 E-com Delivery
                      </button>
                      <button
                        type="button"
                        className={`aoc-btn gcome-carrier-pill ${order.carrier === "ecotrack" ? "is-ecotrack" : ""}`}
                        onClick={() => onSetCarrier(order.id, "ecotrack")}
                      >
                        📦 DHD (EcoTrack)
                      </button>
                      <button
                        type="button"
                        className={`aoc-btn gcome-carrier-pill ${order.carrier === "zrexpress" ? "is-zrexpress" : ""}`}
                        onClick={() => onSetCarrier(order.id, "zrexpress")}
                      >
                        ⚡ ZR Express
                      </button>
                    </div>
                  )}

                  {/* Panneau d'options « Pas de réponse » affiché au clic sur le bouton */}
                  {onSetNrpLevel && openNrpMenuOrderId === order.id && (() => {
                    const currentLvl = order.status === "ne_repond_pas" ? (order.nrpLevel ?? 1) : 0;
                    const recommendedLvl = Math.min(3, currentLvl + 1) as 1 | 2 | 3;
                    return (
                      <div className="gcome-nrp-panel">
                        <div className="gcome-nrp-head">
                          <span className="gcome-nrp-head-title">
                            <PhoneOff size={14} />
                            Choisis le niveau « Pas de réponse » (NRP) :
                          </span>
                          <button
                            type="button"
                            onClick={() => setOpenNrpMenuOrderId(null)}
                            className="gcome-nrp-close"
                          >
                            ✕ Fermer
                          </button>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                          {([
                            { lvl: 1 as const, title: "NRP 1 — 1er appel", sub: "1ère tentative sans réponse" },
                            { lvl: 2 as const, title: "NRP 2 — 2e appel", sub: "2ème relance téléphonique" },
                            { lvl: 3 as const, title: "NRP 3 — 3e appel", sub: "Dernière relance avant annulation" },
                          ]).map(opt => {
                            const isCurrent = order.status === "ne_repond_pas" && (order.nrpLevel ?? 1) === opt.lvl;
                            const isRecommended = recommendedLvl === opt.lvl && !isCurrent;
                            return (
                              <button
                                key={opt.lvl}
                                type="button"
                                className={`gcome-nrp-opt ${isCurrent ? "is-current" : ""} ${isRecommended ? "is-rec" : ""} ${opt.lvl === 3 ? "is-lvl3" : ""}`}
                                onClick={() => {
                                  onSetNrpLevel(order.id, opt.lvl);
                                  setOpenNrpMenuOrderId(null);
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "4px" }}>
                                  <strong style={{ fontSize: "0.8rem", fontWeight: 900 }}>
                                    {opt.lvl === 3 ? "🔴" : "🟠"} {opt.title}
                                  </strong>
                                  {isRecommended && (
                                    <span className="gcome-nrp-next-tag">Suivant</span>
                                  )}
                                  {isCurrent && (
                                    <span style={{ fontSize: "0.65rem", fontWeight: 800 }}>✓ Actif</span>
                                  )}
                                </div>
                                <small style={{ fontSize: "0.7rem", opacity: isCurrent ? 0.9 : 0.78 }}>{opt.sub}</small>
                              </button>
                            );
                          })}

                          {onWhatsAppOrder && (
                            <button
                              type="button"
                              className="gcome-nrp-wa"
                              onClick={() => {
                                onSetNrpLevel(order.id, recommendedLvl);
                                onWhatsAppOrder({ ...order, status: "ne_repond_pas", nrpLevel: recommendedLvl });
                                setOpenNrpMenuOrderId(null);
                              }}
                            >
                              <strong style={{ fontSize: "0.8rem", fontWeight: 900, display: "flex", alignItems: "center", gap: "5px" }}>
                                <MessageCircle size={14} />
                                NRP {recommendedLvl} + Relance WhatsApp
                              </strong>
                              <small style={{ fontSize: "0.7rem" }}>
                                Marque NRP {recommendedLvl} et ouvre WhatsApp pré-rempli en 1 clic
                              </small>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </article>
              );
            })}

            {displayedOrders.length > visibleOrders.length && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                  flexWrap: "wrap",
                  padding: "14px 8px",
                }}
              >
                <button
                  type="button"
                  className="button button-light"
                  onClick={() => setVisibleLimit(prev => prev + PAGE_SIZE)}
                >
                  Afficher {Math.min(PAGE_SIZE, displayedOrders.length - visibleOrders.length)} commandes de plus ({displayedOrders.length - visibleOrders.length} restantes)
                </button>
                <button
                  type="button"
                  className="button button-light"
                  onClick={() => setVisibleLimit(displayedOrders.length)}
                >
                  Tout afficher ({displayedOrders.length})
                </button>
              </div>
            )}

            {!displayedOrders.length && (
              <div className="admin-empty-orders" role="status">
                <strong>{orders.length ? "Aucune commande pour ces filtres" : "Aucune commande enregistrée"}</strong>
                <p>
                  {orders.length
                    ? "Modifie la recherche, la période ou le statut."
                    : "Les commandes enregistrées apparaîtront ici. Aucune donnée de démonstration n'est affichée."}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Sidebar Stocks / Quick Links */}
        <div className="app-stock-sidebar">{stockPanel}</div>
      </section>

      {heroBanner && (
        <div className="gcome-mobile-hero-slot gcome-bottom-hero-slot">
          {heroBanner}
        </div>
      )}
    </div>
  );
}
