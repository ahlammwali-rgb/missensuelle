import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, KeyRound, PackageCheck, Printer, RefreshCw, Send, Trash2, Truck } from "lucide-react";
import { trpc } from "../lib/trpc";
import type { Order } from "../lib/store-data";
import { formatDZD } from "../lib/store-data";
import { normalizeOrderLocation, shippingFeeFor, wilayaIdFromName, type ShippingRate } from "@shared/shipping";

type ZrRow = {
  selected: boolean;
  deliveryMode: "home" | "office";
  commune: string;
  districtTerritoryId: string;
  hubId: string;
  zrProductId: string;
  montant: number;
  remarque: string;
};

function openPdfFromLabelResult(
  res: { ok: boolean; contentType?: string; base64?: string; url?: string; error?: string },
  notify: (m: string) => void
) {
  if (!res.ok) {
    notify(`❌ ${res.error || "Impossible de générer l'étiquette ZR Express"}`);
    return;
  }
  if (res.url) {
    window.open(res.url, "_blank", "noopener,noreferrer");
    return;
  }
  if (res.base64) {
    try {
      const bin = atob(res.base64.replace(/^data:[^;]+;base64,/, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: res.contentType || "application/pdf" });
      const blobUrl = URL.createObjectURL(blob);
      window.open(blobUrl, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch {
      notify("❌ Erreur de décodage du PDF ZR Express");
    }
  }
}

export function ZrExpressPanel({
  orders,
  notify,
  onShipped,
}: {
  orders: Order[];
  notify: (m: string) => void;
  onShipped?: () => Promise<void> | void;
}) {
  const utils = trpc.useUtils();
  const statusQuery = trpc.zrexpress.status.useQuery(undefined, { refetchOnWindowFocus: false });
  const status = statusQuery.data;
  const connected = Boolean(status?.configured);

  const feesQuery = trpc.zrexpress.fees.useQuery(undefined, {
    enabled: connected,
    staleTime: 1000 * 60 * 30,
    refetchOnWindowFocus: false,
  });

  const productsQuery = trpc.zrexpress.products.useQuery(undefined, {
    enabled: connected,
    staleTime: 1000 * 60 * 10,
    refetchOnWindowFocus: false,
  });

  const saveCredentials = trpc.zrexpress.saveCredentials.useMutation();
  const clearCredentials = trpc.zrexpress.clearCredentials.useMutation();
  const ship = trpc.zrexpress.ship.useMutation();
  const validateOrder = trpc.zrexpress.validateOrder.useMutation();
  const generateLabels = trpc.zrexpress.labels.useMutation();

  const [tenantInput, setTenantInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [bearerInput, setBearerInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("https://api.zrexpress.app");
  const [labelInput, setLabelInput] = useState("ZR Express");
  const [rows, setRows] = useState<Record<string, ZrRow>>({});
  const [lastErrors, setLastErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (status?.baseUrl) setBaseUrlInput(status.baseUrl);
    if (status?.label) setLabelInput(status.label);
  }, [status?.baseUrl, status?.label]);

  const shipments = status?.shipments || {};

  const toShip = useMemo(
    () => orders.filter(o => o.status === "confirmee" && !shipments[o.id] && o.carrier === "zrexpress"),
    [orders, shipments]
  );

  const inPreparation = useMemo(
    () =>
      orders.filter(
        o =>
          (o.status === "transferee" || o.status === "confirmee") &&
          Boolean(shipments[o.id]) &&
          !shipments[o.id]?.readyToShip
      ),
    [orders, shipments]
  );

  const shipped = useMemo(
    () => orders.filter(o => Boolean(shipments[o.id])),
    [orders, shipments]
  );

  const rates = feesQuery.data?.rates || {};
  const zrProducts = productsQuery.data?.products || [];
  const webhookUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/zrexpress/webhook` : "/api/zrexpress/webhook";

  const rowOf = (o: Order): ZrRow => {
    if (rows[o.id]) return rows[o.id];
    const loc = normalizeOrderLocation(o.wilaya, o.commune);
    return {
      selected: false,
      deliveryMode: o.delivery === "office" ? "office" : "home",
      commune: loc.commune || o.commune,
      districtTerritoryId: "",
      hubId: "",
      zrProductId: "",
      montant: o.total,
      remarque: [o.product, o.color, o.size, `x${o.quantity}`, o.note].filter(Boolean).join(" — "),
    };
  };

  const patch = (o: Order, next: Partial<ZrRow>) => {
    setRows(cur => ({ ...cur, [o.id]: { ...rowOf(o), ...next } }));
  };

  const selectedOrders = toShip.filter(o => rowOf(o).selected);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantInput.trim() || !apiKeyInput.trim()) {
      notify("❌ Renseignez le Tenant ID (X-Tenant) et l'API Key (X-Api-Key)");
      return;
    }
    try {
      await saveCredentials.mutateAsync({
        tenantId: tenantInput.trim(),
        apiKey: apiKeyInput.trim(),
        bearerToken: bearerInput.trim() || undefined,
        baseUrl: baseUrlInput.trim() || "https://api.zrexpress.app",
        label: labelInput.trim() || "ZR Express",
      });
      setTenantInput("");
      setApiKeyInput("");
      setBearerInput("");
      await utils.zrexpress.status.invalidate();
      await utils.zrexpress.fees.invalidate();
      await utils.zrexpress.products.invalidate();
      notify("✅ ZR Express connecté avec succès !");
    } catch (err: unknown) {
      notify(`❌ ${err instanceof Error ? err.message : "Connexion ZR Express échouée"}`);
    }
  };

  const disconnect = async () => {
    await clearCredentials.mutateAsync();
    await utils.zrexpress.status.invalidate();
    notify("ZR Express déconnecté");
  };

  const sendOrders = async (validateImmediately: boolean) => {
    if (!selectedOrders.length) {
      notify("Cochez au moins une commande ZR Express");
      return;
    }
    try {
      const items = selectedOrders.map(o => {
        const r = rowOf(o);
        const p = zrProducts.find(prod => prod.id === r.zrProductId);
        return {
          orderId: o.id,
          commune: r.commune,
          districtTerritoryId: r.districtTerritoryId || undefined,
          deliveryMode: r.deliveryMode,
          hubId: r.deliveryMode === "office" ? r.hubId || undefined : undefined,
          montant: r.montant,
          remarque: r.remarque,
          zrProductId: p?.id,
          zrProductSku: p?.sku,
          zrProductName: p?.name,
          stockType: p ? ("local" as const) : ("none" as const),
          validateImmediately,
        };
      });
      const results = await ship.mutateAsync({ confirmee: validateImmediately, items });
      const errMap: Record<string, string> = {};
      let okCount = 0;
      for (const r of results) {
        if (r.ok) okCount++;
        else if (r.error) errMap[r.orderId] = r.error;
      }
      setLastErrors(errMap);
      await utils.zrexpress.status.invalidate();
      await utils.admin.orders.invalidate();
      await onShipped?.();
      const firstErr = Object.values(errMap)[0];
      notify(
        okCount
          ? `✅ ${okCount} colis envoyé(s) sur ZR Express (${validateImmediately ? "Prêt à expédier" : "En préparation"})${results.length - okCount ? ` · ${results.length - okCount} échec(s)` : ""}`
          : `❌ Aucun colis envoyé sur ZR Express${firstErr ? ` — ${firstErr}` : ""}`
      );
    } catch (err: unknown) {
      notify(`❌ ${err instanceof Error ? err.message : "Erreur d'envoi ZR Express"}`);
    }
  };

  const handleValidateReady = async (order: Order) => {
    const sh = shipments[order.id];
    if (!sh) return;
    try {
      await validateOrder.mutateAsync({ tracking: sh.tracking || sh.parcelId });
      await utils.zrexpress.status.invalidate();
      await utils.admin.orders.invalidate();
      notify(`✅ Colis ${sh.tracking} validé (Prêt à expédier) sur ZR Express`);
    } catch (err: unknown) {
      notify(`❌ ${err instanceof Error ? err.message : "Validation ZR Express échouée"}`);
    }
  };

  const handlePrintLabels = async (trackings: string[]) => {
    if (!trackings.length) return;
    try {
      const res = await generateLabels.mutateAsync({
        trackingNumbers: trackings,
        mode: trackings.length > 1 ? "multiple" : "individual",
      });
      openPdfFromLabelResult(res, notify);
    } catch (err: unknown) {
      notify(`❌ ${err instanceof Error ? err.message : "Erreur génération étiquette ZR Express"}`);
    }
  };

  return (
    <div className="ecom-wrap">
      {/* Configuration API ZR Express */}
      <div className="ecom-delivery-card">
        <div className="ecom-card-head">
          <KeyRound size={20} className="ecom-head-icon" />
          <h2>Connexion API {status?.label || "ZR Express"}</h2>
          {connected ? (
            <span className="ecom-status-pill is-on">
              <CheckCircle2 size={14} /> Connecté · Tenant {status?.tenantMasked} · Key {status?.keyMasked}
            </span>
          ) : (
            <span className="ecom-status-pill is-off">Non configuré</span>
          )}
        </div>

        <p className="ecom-note" style={{ marginBottom: 12 }}>
          Renseignez votre <b>Tenant ID (X-Tenant)</b> et votre <b>API Key (X-Api-Key)</b> depuis le portail ZR Express.
          Le <b>Bearer Token</b> (optionnel) est requis uniquement si vous générez des étiquettes PDF ou des webhooks via JWT.
        </p>

        <form className="ecom-creds-form" onSubmit={connect}>
          <div style={{ display: "grid", gap: 8, width: "100%" }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
              <input
                className="gcome-input"
                type="text"
                placeholder="Nom affiché (ex: ZR Express)"
                value={labelInput}
                onChange={e => setLabelInput(e.target.value)}
              />
              <input
                className="gcome-input"
                type="text"
                placeholder="URL API (https://api.zrexpress.app)"
                value={baseUrlInput}
                onChange={e => setBaseUrlInput(e.target.value)}
                dir="ltr"
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
              <input
                className="gcome-input"
                type="text"
                placeholder={connected ? `Tenant (actuel: ${status?.tenantMasked})` : "Tenant ID (X-Tenant)"}
                value={tenantInput}
                onChange={e => setTenantInput(e.target.value)}
                dir="ltr"
              />
              <input
                className="gcome-input"
                type="password"
                placeholder={connected ? `API Key (${status?.keyMasked})` : "API Key (X-Api-Key)"}
                value={apiKeyInput}
                onChange={e => setApiKeyInput(e.target.value)}
                dir="ltr"
              />
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="gcome-input"
                style={{ flex: 1, minWidth: 220 }}
                type="password"
                placeholder={
                  status?.hasBearerToken
                    ? "Bearer Token JWT configuré (laisser vide ou remplacer)"
                    : "Bearer Token JWT (optionnel — pour étiquettes PDF)"
                }
                value={bearerInput}
                onChange={e => setBearerInput(e.target.value)}
                dir="ltr"
              />
              <button className="button button-gradient" type="submit" disabled={saveCredentials.isPending}>
                {saveCredentials.isPending ? "Test & Connexion…" : connected ? "Mettre à jour" : "Connecter ZR Express"}
              </button>
              {connected && (
                <button className="button button-outline" type="button" onClick={disconnect}>
                  <Trash2 size={14} /> Déconnecter
                </button>
              )}
            </div>
          </div>
        </form>

        {/* Webhook URL */}
        <div
          style={{
            marginTop: 12,
            padding: "10px 12px",
            borderRadius: 12,
            background: "rgba(234, 88, 12, 0.08)",
            border: "1px dashed rgba(234, 88, 12, 0.38)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <div style={{ fontSize: 12 }}>
            <b>🔔 Webhook ZR Express (statuts temps réel) :</b>{" "}
            <code dir="ltr" style={{ fontSize: 11, opacity: 0.9 }}>{webhookUrl}</code>
            <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>
              Événements : <code>parcel.state.updated</code>, <code>parcel.state.situation.created</code>, <code>parcel.isReturn.updated</code>
            </div>
          </div>
          <button
            type="button"
            className="button button-outline"
            style={{ padding: "5px 10px", fontSize: 12 }}
            onClick={() => {
              void navigator.clipboard.writeText(webhookUrl);
              notify("🔔 URL Webhook ZR Express copiée");
            }}
          >
            <Copy size={13} /> Copier URL
          </button>
        </div>
      </div>

      {/* Commandes confirmées à expédier */}
      <div className="ecom-delivery-card">
        <div className="ecom-card-head">
          <Send size={20} className="ecom-head-icon" />
          <h2>
            Commandes confirmées à envoyer sur ZR Express <span className="count-bubble">{toShip.length}</span>
          </h2>
          <div className="ecom-actions-bar">
            {toShip.length > 0 && (
              <button
                className="button button-outline"
                onClick={() => {
                  const allSelected = selectedOrders.length === toShip.length;
                  const next: Record<string, ZrRow> = {};
                  for (const o of toShip) next[o.id] = { ...rowOf(o), selected: !allSelected };
                  setRows(cur => ({ ...cur, ...next }));
                }}
              >
                {selectedOrders.length === toShip.length ? "Tout décocher" : "Tout cocher"}
              </button>
            )}
            <button
              className="button button-outline"
              disabled={!connected || !selectedOrders.length || ship.isPending}
              onClick={() => sendOrders(false)}
            >
              {ship.isPending ? "Envoi…" : `📦 Envoyer En préparation (${selectedOrders.length})`}
            </button>
            <button
              className="button button-gradient"
              disabled={!connected || !selectedOrders.length || ship.isPending}
              onClick={() => sendOrders(true)}
            >
              {ship.isPending ? "Envoi…" : `🚀 Expédier & Prêt à expédier (${selectedOrders.length})`}
            </button>
          </div>
        </div>

        {!connected && <p className="ecom-note">Connectez ZR Express ci-dessus pour charger les territoires, points relais, tarifs et envoyer des colis.</p>}
        {!toShip.length && (
          <p className="ecom-note">
            Aucune commande confirmée liée à ZR Express. Assignez une commande à ZR Express depuis « Commandes » ou « Confirmées ».
          </p>
        )}

        {toShip.map(order => (
          <ZrShipRow
            key={order.id}
            order={order}
            row={rowOf(order)}
            patch={next => patch(order, next)}
            rates={rates}
            zrProducts={zrProducts}
            error={lastErrors[order.id]}
            connected={connected}
          />
        ))}
      </div>

      {/* Colis en préparation (à valider vers pret_a_expedier) */}
      {inPreparation.length > 0 && (
        <div className="ecom-delivery-card" style={{ borderColor: "rgba(234, 88, 12, 0.4)" }}>
          <div className="ecom-card-head">
            <PackageCheck size={20} style={{ color: "#ea580c" }} />
            <h2>
              Colis ZR Express « En préparation » <span className="count-bubble">{inPreparation.length}</span>
            </h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {inPreparation.map(order => {
              const sh = shipments[order.id];
              return (
                <div key={order.id} className="ecom-shipped-row">
                  <span>
                    <b>{order.customer}</b> · {order.phone} · {order.wilaya} / {order.commune}
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span>
                      Tracking <b dir="ltr">{sh.tracking}</b> · {formatDZD(order.total)}
                    </span>
                    <button
                      type="button"
                      className="button button-gradient"
                      style={{ padding: "5px 12px", fontSize: 12 }}
                      disabled={validateOrder.isPending}
                      onClick={() => handleValidateReady(order)}
                    >
                      🚀 Valider (Prêt à expédier)
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Historique des colis ZR Express */}
      <div className="ecom-delivery-card">
        <div className="ecom-card-head">
          <Truck size={20} className="ecom-head-icon" />
          <h2>
            Historique des colis ZR Express <span className="count-bubble">{shipped.length}</span>
          </h2>
          <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
            {shipped.length > 0 && (
              <button
                type="button"
                className="button button-outline"
                disabled={generateLabels.isPending}
                onClick={() =>
                  void handlePrintLabels(
                    shipped.map(o => shipments[o.id]?.tracking).filter((t): t is string => Boolean(t))
                  )
                }
              >
                <Printer size={14} /> {generateLabels.isPending ? "PDF…" : `Étiquettes PDF (${shipped.length})`}
              </button>
            )}
            <button
              className="icon-button"
              aria-label="Actualiser"
              onClick={() => void utils.zrexpress.status.invalidate()}
            >
              <RefreshCw size={15} />
            </button>
          </div>
        </div>

        {!shipped.length && <p className="ecom-note">Aucun colis ZR Express envoyé pour le moment.</p>}
        {shipped.map(order => {
          const sh = shipments[order.id];
          return (
            <div key={order.id} className="ecom-shipped-row">
              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                <span className={sh.readyToShip ? "ecom-ready-badge" : "ecom-prep-badge"}>
                  {sh.readyToShip ? "✅ Prêt à expédier" : "📦 En préparation"}
                </span>
                <b>{order.customer}</b> · {order.phone} · {order.wilaya} / {order.commune}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>
                  Tracking <b dir="ltr">{sh.tracking}</b> · {formatDZD(order.total)}
                </span>
                <button
                  type="button"
                  className="button button-outline"
                  style={{ padding: "4px 10px", fontSize: 12 }}
                  disabled={generateLabels.isPending}
                  onClick={() => void handlePrintLabels([sh.tracking])}
                >
                  <Printer size={13} /> Étiquette PDF
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ZrShipRow({
  order,
  row,
  patch,
  rates,
  zrProducts,
  error,
  connected,
}: {
  order: Order;
  row: ZrRow;
  patch: (next: Partial<ZrRow>) => void;
  rates: Record<string, ShippingRate>;
  zrProducts: Array<{ id: string; name: string; sku: string; priceBase: number; localStock: number }>;
  error?: string;
  connected: boolean;
}) {
  const loc = normalizeOrderLocation(order.wilaya, order.commune);
  const wilayaId = loc.wilayaId || wilayaIdFromName(order.wilaya, order.commune) || 0;

  const locationsQuery = trpc.zrexpress.locations.useQuery(
    { wilayaId },
    { enabled: connected && row.selected && wilayaId > 0, staleTime: 1000 * 60 * 30 }
  );

  const communes = locationsQuery.data?.communes || [];
  const stopdesks = locationsQuery.data?.stopdesks || [];
  const unsupportedHome =
    row.selected && row.deliveryMode === "home" && locationsQuery.data?.hasHomeDelivery === false;
  const unsupportedOffice =
    row.selected && row.deliveryMode === "office" && Boolean(locationsQuery.data) && stopdesks.length === 0;
  const fee = shippingFeeFor(rates, order.wilaya, row.deliveryMode, order.productId ? [order.productId] : []);

  useEffect(() => {
    if (communes.length && !row.districtTerritoryId) {
      const matched = communes.find(
        c => c.commune.toLowerCase() === (row.commune || "").toLowerCase()
      );
      if (matched) {
        patch({ districtTerritoryId: matched.id, commune: matched.commune });
      }
    }
  }, [communes.length]);

  useEffect(() => {
    if (row.deliveryMode === "office" && stopdesks.length && !row.hubId) {
      patch({ hubId: stopdesks[0].id });
    }
  }, [row.deliveryMode, stopdesks.length]);

  return (
    <div className={`ecom-row ${row.selected ? "is-selected" : ""}`}>
      <label className="ecom-row-check">
        <input
          type="checkbox"
          checked={row.selected}
          onChange={e => patch({ selected: e.target.checked })}
        />
        <div>
          <strong>
            #{order.id} · {order.customer}
          </strong>
          <span>
            {order.phone} · {loc.wilaya || order.wilaya} ({row.commune || loc.commune || order.commune}) ·{" "}
            {order.product} {order.color} {order.size} x{order.quantity}
          </span>
          {unsupportedHome && !error && (
            <em className="ecom-err">⚠️ Wilaya non couverte à domicile par ZR Express</em>
          )}
          {unsupportedOffice && !error && (
            <em className="ecom-err">⚠️ Aucun point relais (Hub) ZR dans cette wilaya</em>
          )}
          {error && <em className="ecom-err">❌ {error}</em>}
        </div>
      </label>

      <div className="ecom-row-controls">
        <select
          className="gcome-input"
          value={row.deliveryMode}
          onChange={e => patch({ deliveryMode: e.target.value as "home" | "office" })}
        >
          <option value="home">🏠 Domicile {fee ? `(${fee} DA)` : ""}</option>
          <option value="office">🏢 Point Relais / Hub {fee ? `(${fee} DA)` : ""}</option>
        </select>

        {communes.length > 0 ? (
          <select
            className="gcome-input"
            value={row.districtTerritoryId || row.commune}
            onChange={e => {
              const found = communes.find(c => c.id === e.target.value || c.commune === e.target.value);
              patch({
                districtTerritoryId: found?.id || "",
                commune: found?.commune || e.target.value,
              });
            }}
          >
            {!row.districtTerritoryId && <option value={row.commune}>{row.commune || "Auto-commune"}</option>}
            {communes.map(c => (
              <option key={c.id} value={c.id}>
                {c.commune}
              </option>
            ))}
          </select>
        ) : (
          <input
            className="gcome-input"
            value={row.commune}
            onChange={e => patch({ commune: e.target.value, districtTerritoryId: "" })}
            placeholder="Commune"
          />
        )}

        {row.deliveryMode === "office" && stopdesks.length > 0 && (
          <select
            className="gcome-input"
            value={row.hubId || stopdesks[0].id}
            onChange={e => patch({ hubId: e.target.value })}
          >
            {stopdesks.map(s => (
              <option key={s.id} value={s.id}>
                {s.nom_bureau} ({s.commune})
              </option>
            ))}
          </select>
        )}

        {zrProducts.length > 0 && (
          <select
            className="gcome-input"
            value={row.zrProductId}
            onChange={e => patch({ zrProductId: e.target.value })}
            title="Produit catalogue ZR Express (optionnel)"
          >
            <option value="">Produit libre (stockType: none)</option>
            {zrProducts.map(p => (
              <option key={p.id} value={p.id}>
                {p.name} {p.sku ? `[${p.sku}]` : ""} ({p.localStock})
              </option>
            ))}
          </select>
        )}

        <input
          className="gcome-input ecom-num"
          type="number"
          value={row.montant}
          onChange={e => patch({ montant: Number(e.target.value) })}
          title="Montant COD en DA"
        />
      </div>
    </div>
  );
}
