import { useMemo, useState, type FormEvent } from "react";
import { Check, Copy, ExternalLink, Pencil, Plus, Store, Trash2, X } from "lucide-react";
import {
  DEFAULT_STORE_ID,
  doesProductBelongToStore,
  normalizeStoreSlug,
  type ShippingRateSource,
  type StoreBrandConfig,
} from "@shared/stores";
import type { CheckoutOrder } from "@shared/checkout";
import { formatDZD, type Product } from "@/lib/store-data";
import { trpc } from "@/lib/trpc";

const RATE_SOURCE_LABELS: Record<string, string> = {
  "": "Réglage global du site",
  auto: "Automatique (E-com → DHD → ZR)",
  ecom: "E-com Delivery",
  ecotrack: "DHD / EcoTrack",
  zrexpress: "ZR Express",
};

type StoreFormState = {
  id?: string;
  name: string;
  slug: string;
  tagline: string;
  taglineAr: string;
  announcement: string;
  accentColor: string;
  shippingSource: "" | ShippingRateSource;
  active: boolean;
};

const emptyForm: StoreFormState = {
  name: "",
  slug: "",
  tagline: "",
  taglineAr: "",
  announcement: "",
  accentColor: "#6366f1",
  shippingSource: "",
  active: true,
};

export function StoresManagerPanel({
  orders,
  catalog,
  notify,
  onOpenStoreCatalog,
  onOpenStoreOrders,
}: {
  orders: CheckoutOrder[];
  catalog: Product[];
  notify: (message: string, type?: "normal" | "urgent" | "victory" | "order") => void;
  onOpenStoreCatalog: (storeId: string) => void;
  onOpenStoreOrders: (storeId: string) => void;
}) {
  const utils = trpc.useUtils();
  const storesQuery = trpc.admin.stores.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<StoreFormState>(emptyForm);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const upsertMutation = trpc.admin.upsertStore.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.stores.invalidate(),
        utils.store.stores.invalidate(),
        utils.store.shippingRates.invalidate(),
      ]);
      window.dispatchEvent(new CustomEvent("miss-sensuelle-stores-updated"));
      setFormOpen(false);
      setForm(emptyForm);
      notify("✅ Boutique enregistrée et prête en ligne !", "victory");
    },
    onError: error => {
      notify(error instanceof Error ? error.message : "Impossible d'enregistrer la boutique", "urgent");
    },
  });

  const deleteMutation = trpc.admin.deleteStore.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.stores.invalidate(),
        utils.store.stores.invalidate(),
      ]);
      window.dispatchEvent(new CustomEvent("miss-sensuelle-stores-updated"));
      notify("Boutique supprimée.");
    },
    onError: error => {
      notify(error instanceof Error ? error.message : "Suppression impossible", "urgent");
    },
  });

  const stores = storesQuery.data ?? [];

  const statsByStore = useMemo(() => {
    const map = new Map<string, { productsCount: number; ordersCount: number; revenue: number }>();
    for (const store of stores) {
      const storeProducts = catalog.filter(p => doesProductBelongToStore(p, store.id));
      const storeOrders = orders.filter(o => (o.storeId || DEFAULT_STORE_ID) === store.id);
      const revenue = storeOrders
        .filter(o => o.status !== "annulee")
        .reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      map.set(store.id, {
        productsCount: storeProducts.length,
        ordersCount: storeOrders.length,
        revenue,
      });
    }
    return map;
  }, [stores, catalog, orders]);

  const startCreate = () => {
    setForm({ ...emptyForm });
    setFormOpen(true);
  };

  const startEdit = (store: StoreBrandConfig) => {
    setForm({
      id: store.id,
      name: store.name,
      slug: store.slug,
      tagline: store.tagline || "",
      taglineAr: store.taglineAr || "",
      announcement: store.announcement || "",
      accentColor: store.accentColor || "#6366f1",
      shippingSource: store.shippingSource ?? "",
      active: store.active !== false,
    });
    setFormOpen(true);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanName = form.name.trim();
    if (!cleanName) return;
    upsertMutation.mutate({
      id: form.id,
      name: cleanName,
      slug: form.id === DEFAULT_STORE_ID ? DEFAULT_STORE_ID : normalizeStoreSlug(form.slug || cleanName),
      tagline: form.tagline.trim(),
      taglineAr: form.taglineAr.trim(),
      announcement: form.announcement.trim(),
      accentColor: form.accentColor || "#6366f1",
      shippingSource: form.shippingSource ? form.shippingSource : null,
      active: form.id === DEFAULT_STORE_ID ? true : form.active,
    });
  };

  const getPublicPath = (store: StoreBrandConfig) => (store.isDefault ? "/" : `/${store.slug}`);

  const copyStoreUrl = async (store: StoreBrandConfig) => {
    const url = `${window.location.origin}${getPublicPath(store)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(store.id);
      notify(`🔗 Lien copié : ${url}`);
      setTimeout(() => setCopiedId(prev => (prev === store.id ? null : prev)), 2000);
    } catch {
      notify(url);
    }
  };

  return (
    <section className="catalog-admin">
      <div className="catalog-admin-head">
        <div>
          <span className="eyebrow">Multi-Boutiques · Un seul back-office</span>
          <h2>
            Mes Boutiques <span className="count-bubble">{stores.length}</span>
          </h2>
          <p>
            Crée autant de boutiques que tu veux (ex : <strong>Miss Sensuelle</strong>, <strong>FRiendz</strong>…), associe tes produits et suis les commandes par boutique avec leurs propres liens &amp; tarifs de livraison.
          </p>
        </div>
        <button type="button" className="button button-gradient" onClick={startCreate}>
          <Plus size={17} /> Ajouter une boutique
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="ecom-delivery-card"
          style={{ marginBottom: 20, border: `2px solid ${form.accentColor}40` }}
        >
          <div className="ecom-card-head-between" style={{ marginBottom: 14 }}>
            <div className="ecom-card-head">
              <Store size={20} color={form.accentColor} />
              <h3 style={{ margin: 0 }}>
                {form.id ? `Modifier la boutique « ${form.name} »` : "Créer une nouvelle boutique"}
              </h3>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => setFormOpen(false)}
              aria-label="Fermer"
            >
              <X size={18} />
            </button>
          </div>

          <div className="field-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            <label>
              Nom de la boutique *
              <input
                required
                className="ecom-delivery-field"
                value={form.name}
                onChange={e => {
                  const val = e.target.value;
                  setForm(prev => ({
                    ...prev,
                    name: val,
                    slug: prev.id ? prev.slug : normalizeStoreSlug(val),
                  }));
                }}
                placeholder="Ex : FRiendz"
              />
            </label>
            <label>
              Lien URL (Slug)
              <input
                className="ecom-delivery-field"
                value={form.slug}
                disabled={form.id === DEFAULT_STORE_ID}
                onChange={e => setForm(prev => ({ ...prev, slug: e.target.value }))}
                placeholder="Ex : friendz"
              />
              <small style={{ opacity: 0.7 }}>
                Accessible sur <code>/{normalizeStoreSlug(form.slug || form.name || "boutique")}</code> et <code>/boutique/{normalizeStoreSlug(form.slug || form.name || "boutique")}</code>
              </small>
            </label>
            <label>
              Couleur signature
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="color"
                  value={form.accentColor}
                  onChange={e => setForm(prev => ({ ...prev, accentColor: e.target.value }))}
                  style={{ width: 46, height: 38, borderRadius: 8, cursor: "pointer" }}
                />
                <input
                  className="ecom-delivery-field"
                  value={form.accentColor}
                  onChange={e => setForm(prev => ({ ...prev, accentColor: e.target.value }))}
                />
              </div>
            </label>
            <label>
              Tarifs de livraison utilisés
              <select
                className="ecom-delivery-field"
                value={form.shippingSource}
                onChange={e => setForm(prev => ({ ...prev, shippingSource: e.target.value as StoreFormState["shippingSource"] }))}
              >
                <option value="">Utiliser le réglage global du site</option>
                <option value="auto">Automatique (E-com → DHD → ZR)</option>
                <option value="ecom">E-com Delivery</option>
                <option value="ecotrack">DHD / EcoTrack</option>
                <option value="zrexpress">ZR Express</option>
              </select>
            </label>
            <label>
              Slogan Français
              <input
                className="ecom-delivery-field"
                value={form.tagline}
                onChange={e => setForm(prev => ({ ...prev, tagline: e.target.value }))}
                placeholder="Collections lifestyle & tendances en Algérie"
              />
            </label>
            <label>
              Slogan Arabe (optionnel)
              <input
                dir="rtl"
                className="ecom-delivery-field"
                value={form.taglineAr}
                onChange={e => setForm(prev => ({ ...prev, taglineAr: e.target.value }))}
                placeholder="تشكيلة عصرية والتوصيل 58 ولاية"
              />
            </label>
            <label style={{ gridColumn: "1 / -1" }}>
              Bannière d’annonce (haut du site)
              <input
                className="ecom-delivery-field"
                value={form.announcement}
                onChange={e => setForm(prev => ({ ...prev, announcement: e.target.value }))}
                placeholder="🔥 Boutique FRiendz · Livraison 58 wilayas · Paiement à la livraison"
              />
            </label>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginTop: 14 }}>
            {form.id !== DEFAULT_STORE_ID ? (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={e => setForm(prev => ({ ...prev, active: e.target.checked }))}
                />
                Boutique active en ligne
              </label>
            ) : <span />}

            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="button button-light" onClick={() => setFormOpen(false)}>
                Annuler
              </button>
              <button type="submit" className="button button-gradient" disabled={upsertMutation.isPending}>
                {upsertMutation.isPending ? "Enregistrement…" : form.id ? "Mettre à jour" : "Créer la boutique"}
              </button>
            </div>
          </div>
        </form>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))",
          gap: 16,
        }}
      >
        {stores.map(store => {
          const stats = statsByStore.get(store.id) ?? { productsCount: 0, ordersCount: 0, revenue: 0 };
          const publicUrl = getPublicPath(store);
          return (
            <article
              key={store.id}
              className="ecom-delivery-card"
              style={{
                borderTop: `4px solid ${store.accentColor || "#ec4899"}`,
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      background: `${store.accentColor || "#ec4899"}1a`,
                      color: store.accentColor || "#ec4899",
                      display: "grid",
                      placeItems: "center",
                      fontWeight: 900,
                      fontSize: 16,
                    }}
                  >
                    {store.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <h3 style={{ margin: 0, fontSize: 17 }}>{store.name}</h3>
                      {store.isDefault && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 800,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "rgba(236,72,153,0.14)",
                            color: "#be185d",
                          }}
                        >
                          Principale
                        </span>
                      )}
                      {store.active === false && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 800,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "rgba(148,163,184,0.2)",
                            color: "#64748b",
                          }}
                        >
                          Désactivée
                        </span>
                      )}
                    </div>
                    <small style={{ opacity: 0.75 }}>
                      <code>{publicUrl}</code>
                      {!store.isDefault && (
                        <> · <code>/boutique/{store.slug}</code></>
                      )}
                    </small>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => startEdit(store)}
                    title="Modifier cette boutique"
                  >
                    <Pencil size={15} />
                  </button>
                  {!store.isDefault && (
                    <button
                      type="button"
                      className="icon-button danger"
                      onClick={() => {
                        if (window.confirm(`Supprimer la boutique « ${store.name} » ?`)) {
                          deleteMutation.mutate({ id: store.id });
                        }
                      }}
                      title="Supprimer"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>

              {store.tagline && (
                <p style={{ margin: 0, fontSize: 13, opacity: 0.85 }}>{store.tagline}</p>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 8,
                  padding: "10px",
                  borderRadius: 12,
                  background: "var(--bg-elev, rgba(148,163,184,0.08))",
                }}
              >
                <div>
                  <small style={{ display: "block", fontSize: 11, opacity: 0.7 }}>Produits</small>
                  <strong style={{ fontSize: 15 }}>{stats.productsCount}</strong>
                </div>
                <div>
                  <small style={{ display: "block", fontSize: 11, opacity: 0.7 }}>Commandes</small>
                  <strong style={{ fontSize: 15 }}>{stats.ordersCount}</strong>
                </div>
                <div>
                  <small style={{ display: "block", fontSize: 11, opacity: 0.7 }}>CA Brut</small>
                  <strong style={{ fontSize: 13 }}>{formatDZD(stats.revenue)}</strong>
                </div>
              </div>

              <div style={{ fontSize: 12, opacity: 0.8 }}>
                <strong>Tarifs livraison :</strong> {RATE_SOURCE_LABELS[store.shippingSource ?? ""]}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: "auto" }}>
                <a
                  href={publicUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="button button-light"
                  style={{ fontSize: 12, padding: "7px 10px" }}
                >
                  <ExternalLink size={13} /> Ouvrir
                </a>
                <button
                  type="button"
                  className="button button-light"
                  style={{ fontSize: 12, padding: "7px 10px" }}
                  onClick={() => void copyStoreUrl(store)}
                >
                  {copiedId === store.id ? <Check size={13} /> : <Copy size={13} />} Copier lien
                </button>
                <button
                  type="button"
                  className="button button-light"
                  style={{ fontSize: 12, padding: "7px 10px" }}
                  onClick={() => onOpenStoreCatalog(store.id)}
                >
                  Produits ({stats.productsCount})
                </button>
                <button
                  type="button"
                  className="button button-light"
                  style={{ fontSize: 12, padding: "7px 10px" }}
                  onClick={() => onOpenStoreOrders(store.id)}
                >
                  Commandes ({stats.ordersCount})
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
