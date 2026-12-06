import { CheckCircle2, Sparkles, Truck, Zap, Package } from "lucide-react";
import type { ShippingRateSource } from "@shared/stores";
import { trpc } from "@/lib/trpc";

const CARRIER_OPTIONS: Array<{
  id: ShippingRateSource;
  label: string;
  subtitle: string;
  accent: string;
  badge: string;
}> = [
  {
    id: "auto",
    label: "Automatique",
    subtitle: "Priorité E-com → DHD → ZR Express",
    accent: "#7c3aed",
    badge: "Auto",
  },
  {
    id: "ecom",
    label: "E-com Delivery",
    subtitle: "Tarifs wilayas E-com Delivery",
    accent: "#db2777",
    badge: "E-com",
  },
  {
    id: "ecotrack",
    label: "DHD / EcoTrack",
    subtitle: "Tarifs wilayas EcoTrack / DHD",
    accent: "#0284c7",
    badge: "DHD",
  },
  {
    id: "zrexpress",
    label: "ZR Express",
    subtitle: "Tarifs wilayas ZR Express",
    accent: "#059669",
    badge: "ZR",
  },
];

const CARRIER_NAME_MAP: Record<string, string> = {
  ecom: "E-com Delivery",
  ecotrack: "DHD / EcoTrack",
  zrexpress: "ZR Express",
};

export function ShippingTariffSourceCard({
  notify,
}: {
  notify: (message: string, type?: "normal" | "urgent" | "victory" | "order") => void;
}) {
  const utils = trpc.useUtils();
  const configQuery = trpc.admin.getShippingRateConfig.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  const setSourceMutation = trpc.admin.setShippingRateSource.useMutation({
    onSuccess: async res => {
      await Promise.all([
        utils.admin.getShippingRateConfig.invalidate(),
        utils.store.shippingRates.invalidate(),
      ]);
      const chosen =
        res.source === "auto"
          ? `Automatique (${res.resolvedCarrier ? CARRIER_NAME_MAP[res.resolvedCarrier] : "aucune connectée"})`
          : CARRIER_NAME_MAP[res.source] || res.source;
      notify(
        res.activeCount > 0
          ? `✅ Tarifs livraison mis à jour : ${chosen} (${res.activeCount} wilayas actives sur les pages produits)`
          : `⚠️ Source enregistrée sur ${chosen}. Connectez la société pour charger ses tarifs.`,
        res.activeCount > 0 ? "victory" : "normal",
      );
    },
    onError: error => {
      notify(error instanceof Error ? error.message : "Impossible de changer la source des tarifs", "urgent");
    },
  });

  const data = configQuery.data;
  const activeSource = data?.source ?? "auto";
  const resolvedLabel = data?.resolvedCarrier ? CARRIER_NAME_MAP[data.resolvedCarrier] : "Aucune active";

  const countFor = (id: ShippingRateSource) => {
    if (!data?.available) return null;
    if (id === "auto") return data.activeCount;
    return data.available[id].count;
  };

  const isConnectedFor = (id: ShippingRateSource) => {
    if (!data?.available) return false;
    if (id === "auto") return data.activeCount > 0;
    return data.available[id].configured || data.available[id].count > 0;
  };

  return (
    <div
      className="ecom-delivery-card"
      style={{
        border: "1.5px solid rgba(124, 58, 237, 0.22)",
        background: "linear-gradient(135deg, rgba(124, 58, 237, 0.04), rgba(236, 72, 153, 0.04))",
        marginBottom: 16,
      }}
    >
      <div className="ecom-card-head-between" style={{ marginBottom: 10 }}>
        <div className="ecom-card-head">
          <Truck size={20} className="ecom-head-icon" />
          <div>
            <h2 style={{ margin: 0 }}>Tarifs de livraison sur les pages produits</h2>
            <p style={{ margin: "2px 0 0", fontSize: 13, opacity: 0.8 }}>
              Choisis quelle société de livraison fournit les frais par wilaya (Domicile &amp; Stop Desk) affichés aux clients.
            </p>
          </div>
        </div>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 12px",
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 700,
            background: data?.activeCount ? "rgba(16, 185, 129, 0.14)" : "rgba(245, 158, 11, 0.14)",
            color: data?.activeCount ? "#047857" : "#b45309",
          }}
        >
          <CheckCircle2 size={14} />
          {configQuery.isLoading
            ? "Chargement…"
            : `Actif : ${resolvedLabel}${data?.activeCount ? ` · ${data.activeCount} wilayas` : ""}`}
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
          gap: 10,
        }}
      >
        {CARRIER_OPTIONS.map(opt => {
          const selected = activeSource === opt.id;
          const cnt = countFor(opt.id);
          const connected = isConnectedFor(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              disabled={setSourceMutation.isPending}
              onClick={() => setSourceMutation.mutate({ source: opt.id })}
              style={{
                textAlign: "left",
                padding: "12px 14px",
                borderRadius: 14,
                border: selected ? `2px solid ${opt.accent}` : "1px solid var(--line, rgba(148,163,184,0.28))",
                background: selected ? `${opt.accent}14` : "var(--card, #ffffff)",
                cursor: setSourceMutation.isPending ? "wait" : "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                transition: "all 0.15s ease",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800, fontSize: 14 }}>
                  {opt.id === "auto" ? (
                    <Sparkles size={15} color={opt.accent} />
                  ) : opt.id === "zrexpress" ? (
                    <Zap size={15} color={opt.accent} />
                  ) : opt.id === "ecotrack" ? (
                    <Package size={15} color={opt.accent} />
                  ) : (
                    <Truck size={15} color={opt.accent} />
                  )}
                  {opt.label}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: selected ? opt.accent : "rgba(148,163,184,0.18)",
                    color: selected ? "#fff" : "inherit",
                  }}
                >
                  {selected ? "Sélectionné" : opt.badge}
                </span>
              </div>
              <small style={{ fontSize: 12, opacity: 0.78 }}>{opt.subtitle}</small>
              <small
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: cnt && cnt > 0 ? "#059669" : connected ? "#d97706" : "#64748b",
                }}
              >
                {cnt === null
                  ? "Vérification…"
                  : cnt > 0
                    ? `${cnt} tarifs wilayas disponibles`
                    : connected
                      ? "Connecté · tarifs vides (repli automatique actif)"
                      : "Non connecté"}
              </small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
