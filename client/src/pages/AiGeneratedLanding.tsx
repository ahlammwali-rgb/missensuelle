import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Building2, Home, MapPin, Phone, User } from "lucide-react";
import { abayaCommunesByWilaya, abayaWilayas } from "@/lib/abaya-communes";
import { loadRealOrders, saveRealOrders } from "@/lib/admin-orders";
import { type Product } from "@/lib/store-data";
import { identifyMetaUser, identifyTikTokUser, initializePixels, trackPixelEvent } from "@/lib/tracking";
import { useStoreShippingRates } from "@/components/StoreLayout";
import { useCheckoutDraft } from "@/components/useCheckoutDraft";
import { CheckoutDraftNotice } from "@/components/CheckoutDraftNotice";
import { shippingFeeFor } from "@shared/shipping";
import "./ai-generated-template.css";

function normalizeDzPhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00213")) digits = `0${digits.slice(5)}`;
  else if (digits.startsWith("213") && digits.length >= 12) digits = `0${digits.slice(3)}`;
  if (/^[567]\d{8}$/.test(digits)) digits = `0${digits}`;
  return digits;
}

function isValidDzPhone(normalized: string): boolean {
  return /^0[567]\d{8}$/.test(normalized);
}

function formatPrice(value: number): string {
  return `${Math.round(value)} DA`;
}

function resolveThemeVars(templateId?: Product["landingTemplate"], accent?: string) {
  switch (templateId) {
    case "dahab":
      return { accent: "#d4af37", dark: "#16120e", bg: "#fffcf5" };
    case "abaya":
      return { accent: "#0d6b4b", dark: "#064e3b", bg: "#f4fbf8" };
    case "coat":
      return { accent: "#7c3aed", dark: "#4c1d95", bg: "#f7f3ff" };
    case "sport":
      return { accent: "#db2777", dark: "#0f172a", bg: "#f8fafc" };
    case "jupe":
    default:
      return { accent: accent || "#e0187f", dark: "#5a1a7a", bg: "#fdf6fe" };
  }
}

export default function AiGeneratedLanding({ product }: { product: Product }) {
  const cfg = product.landingConfig;
  const theme = resolveThemeVars(product.landingTemplate, product.accent);
  const shippingRatesQuery = useStoreShippingRates();

  const variantItems = useMemo(() => {
    const swatches = cfg?.colorSwatches ?? [];
    if (product.variantImages && product.variantImages.length > 0) {
      const activeVariants = product.variantImages.filter(vi => !vi.disabled);
      if (activeVariants.length > 0) {
        return activeVariants.map((vi, idx) => ({
          name: vi.name,
          image: vi.image || product.image,
          hex: swatches[idx]?.hex || theme.accent,
        }));
      }
    }
    return (product.colors?.length ? product.colors : ["الأصلية"]).map((c, idx) => ({
      name: c,
      image: product.gallery?.[idx] || product.image,
      hex: swatches[idx]?.hex || theme.accent,
    }));
  }, [product, cfg, theme.accent]);

  const detailItems = useMemo(() => {
    if (cfg?.detailImages && cfg.detailImages.length > 0) {
      return cfg.detailImages;
    }
    const extraGallery = (product.gallery ?? []).filter(g => g && g !== product.image).slice(0, 3);
    return extraGallery.map((img, idx) => ({
      image: img,
      captionAr: product.details?.[idx] || "جودة عالية وتصميم أنيق",
    }));
  }, [cfg?.detailImages, product.gallery, product.image, product.details]);

  const sizesList = useMemo(() => cfg?.sizes ?? [], [cfg?.sizes]);
  const hasPack = Boolean(product.packPrice && product.packPrice > 0);

  const [selectedColor, setSelectedColor] = useState(variantItems[0]?.name ?? "الأصلية");
  const [selectedSize, setSelectedSize] = useState(sizesList[0]?.label ?? "Standard");
  const [offerMode, setOfferMode] = useState<"single" | "pack">("single");
  const [delivery, setDelivery] = useState<"home" | "office">("home");
  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [wilaya, setWilaya] = useState("");
  const [communeChoice, setCommuneChoice] = useState("");
  const [customCommune, setCustomCommune] = useState("");
  const [error, setError] = useState("");
  const [hideSticky, setHideSticky] = useState(false);
  const [submittedOrder, setSubmittedOrder] = useState<{
    orderNumber: string;
    total: number;
    wilaya: string;
    commune: string;
  } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const orderSectionRef = useRef<HTMLElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const checkoutStartedRef = useRef(false);

  const communes = useMemo(() => (wilaya ? abayaCommunesByWilaya[wilaya] ?? [] : []), [wilaya]);
  const resolvedCommune = communeChoice === "__o" ? customCommune.trim() : communeChoice;
  const quantity = offerMode === "pack" ? 2 : 1;
  const subtotal = offerMode === "pack" && product.packPrice ? product.packPrice : product.price;
  const shippingFee = wilaya ? shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, delivery, [product.id]) : 0;
  const estimatedTotal = subtotal + shippingFee;
  const productTitle = product.arName || product.name;

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [{ productId: product.id, quantity, color: selectedColor, size: selectedSize }],
    watchKey: `${selectedColor}|${selectedSize}|${offerMode}|${delivery}`,
  });

  useEffect(() => {
    initializePixels();
    try {
      (window as unknown as { ttq?: { page?: () => void } }).ttq?.page?.();
    } catch {}
    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: product.id,
      content_ids: [product.id],
      content_name: productTitle,
      value: product.price,
      currency: "DZD",
      source_page: "ai-landing",
    });
  }, [product.id, productTitle, product.price]);

  useEffect(() => {
    if (submittedOrder) {
      setHideSticky(true);
      return;
    }
    const target = formRef.current?.querySelector(".ail-submit-btn");
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      entries => setHideSticky(entries.some(e => e.isIntersecting)),
      { threshold: 0.08 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [submittedOrder]);

  function ensureInitiateCheckout() {
    if (checkoutStartedRef.current) return;
    checkoutStartedRef.current = true;
    trackPixelEvent("InitiateCheckout", {
      content_type: "product",
      content_id: product.id,
      content_ids: [product.id],
      content_name: productTitle,
      value: estimatedTotal,
      currency: "DZD",
      num_items: quantity,
      source_page: "ai-landing",
    });
  }

  function scrollToOrder() {
    ensureInitiateCheckout();
    orderSectionRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  function handleSelectVariant(name: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    setSelectedColor(name);
    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: product.id,
      content_ids: [product.id],
      content_name: `${productTitle} - ${name}`,
      value: subtotal,
      currency: "DZD",
      num_items: quantity,
      color: name,
      source_page: "ai-landing",
    });
  }

  function handlePhoneBlur() {
    const normalized = normalizeDzPhone(phone);
    if (normalized && normalized !== phone) {
      setPhone(normalized);
      if (phoneInputRef.current) phoneInputRef.current.value = normalized;
    }
    if (isValidDzPhone(normalized)) {
      identifyMetaUser({ phone: normalized, customer: customer.trim(), wilaya });
      identifyTikTokUser(normalized, customer.trim());
    }
  }

  async function handleSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (checkout.pending || submittedOrder) return;
    const trimmedName = customer.trim();
    if (!trimmedName || !wilaya || !resolvedCommune) {
      setError("المرجو ملء الاسم الكامل والولاية والبلدية");
      return;
    }
    const normalizedPhone = normalizeDzPhone(phone);
    if (!isValidDzPhone(normalizedPhone)) {
      setError("رقم الهاتف غير صحيح (05 / 06 / 07 + 8 أرقام)");
      return;
    }

    setError("");
    ensureInitiateCheckout();
    identifyMetaUser({ phone: normalizedPhone, customer: trimmedName, wilaya });
    identifyTikTokUser(normalizedPhone, trimmedName);

    const result = await checkout.submitOrder();
    if (!result) {
      setError(checkout.draftError || "حدث خطأ أثناء إرسال الطلب، يرجى المحاولة مرة أخرى.");
      return;
    }

    const finalTotal = result.total || estimatedTotal;
    try {
      const existing = loadRealOrders();
      saveRealOrders([
        {
          id: result.orderNumber,
          createdAt: new Date().toISOString(),
          customer: trimmedName,
          phone: normalizedPhone,
          productId: product.id,
          product: `${productTitle} × ${quantity}`,
          quantity,
          total: finalTotal,
          color: selectedColor,
          size: selectedSize,
          delivery,
          wilaya,
          commune: resolvedCommune,
          address: resolvedCommune,
          note: `${selectedColor}${selectedSize !== "Standard" ? ` · ${selectedSize}` : ""}`,
          status: "nouvelle",
        },
        ...existing.filter(o => o.id !== result.orderNumber),
      ]);
    } catch {}

    const purchaseKey = `ms_pixel_purchased_${result.orderNumber}`;
    let alreadyTracked = false;
    try {
      alreadyTracked = sessionStorage.getItem(purchaseKey) === "1";
    } catch {}
    if (!alreadyTracked) {
      try {
        sessionStorage.setItem(purchaseKey, "1");
      } catch {}
      trackPixelEvent("Purchase", {
        content_type: "product",
        content_id: product.id,
        content_ids: [product.id],
        content_name: productTitle,
        value: finalTotal,
        currency: "DZD",
        order_id: result.orderNumber,
        event_id: `purchase_${result.orderNumber}`,
        num_items: quantity,
        phone: normalizedPhone,
        customer: trimmedName,
        color: selectedColor,
        size: selectedSize,
        wilaya,
        commune: resolvedCommune,
        source_page: "ai-landing",
      });
    }

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      wilaya,
      commune: resolvedCommune,
    });
  }

  return (
    <div
      className="ail-page"
      lang="ar"
      dir="rtl"
      style={
        {
          "--ail-accent": theme.accent,
          "--ail-dark": theme.dark,
          "--ail-bg": theme.bg,
        } as React.CSSProperties
      }
    >
      <div className="ail-pg">
        <div className="ail-promo-top">
          {cfg?.promoBannerAr || "🔥 عرض خاص · الدفع عند الاستلام والتوصيل لـ 58 ولاية"}
        </div>

        {/* 1. HERO SECTION */}
        <section className="ail-hero">
          <div className="ail-hero-img-wrap">
            <img src={product.image} alt={productTitle} loading="eager" />
            <span className="ail-hero-badge">{cfg?.heroBadgeAr || product.badge || "عرض خاص"}</span>
          </div>
          <div className="ail-hero-body">
            <h1>{cfg?.heroHeadlineAr || productTitle}</h1>
            <p>{cfg?.heroSubheadlineAr || product.arDescription || product.description}</p>
            <div className="ail-price-row">
              <strong>{formatPrice(product.price)}</strong>
              {product.oldPrice && product.oldPrice > product.price ? <del>{formatPrice(product.oldPrice)}</del> : null}
            </div>
            <button type="button" className="ail-btn" onClick={scrollToOrder}>
              {cfg?.ctaLabelAr || "اطلبي الآن 👆"}
            </button>
          </div>
        </section>

        {/* 2. VARIANTS WITH PHOTOS */}
        {variantItems.length > 0 && (
          <section className="ail-sec">
            <h2 className="ail-sec-title">🎨 اختاري اللون / الموديل المناسب لك</h2>
            <div className="ail-variants-grid">
              {variantItems.map(v => {
                const active = selectedColor === v.name;
                return (
                  <button
                    key={v.name}
                    type="button"
                    className={`ail-var-card${active ? " is-active" : ""}`}
                    onClick={() => handleSelectVariant(v.name)}
                  >
                    <img src={v.image} alt={v.name} loading="lazy" />
                    {active && <span className="ail-var-check">✓</span>}
                    <div className="ail-var-cap">
                      <span className="ail-var-dot" style={{ background: v.hex }} />
                      <span>{v.name}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 3. PRODUCT DESCRIPTION & DETAILS IN PHOTOS */}
        {(detailItems.length > 0 || product.details.length > 0) && (
          <section className="ail-sec" style={{ paddingTop: 4 }}>
            <h2 className="ail-sec-title">✨ تفاصيل ومميزات المنتج</h2>
            {detailItems.length > 0 && (
              <div className="ail-details-cards">
                {detailItems.map((d, idx) => (
                  <div key={`${d.image}-${idx}`} className="ail-detail-photo-card">
                    <img src={d.image} alt={d.captionAr || productTitle} loading="lazy" />
                    {d.captionAr ? <p>{d.captionAr}</p> : null}
                  </div>
                ))}
              </div>
            )}
            {product.details.length > 0 && (
              <div className="ail-bullets">
                {product.details.map((line, i) => (
                  <div key={i} className="ail-bullet">
                    <span>✓</span>
                    <div>{line}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 4. TRUST BAR & CUSTOMER REVIEWS */}
        <div className="ail-trust-bar">
          {(cfg?.trustItems?.length ? cfg.trustItems : [
            { icon: "🛡️", label: "الدفع عند الاستلام" },
            { icon: "🚚", label: "توصيل سريع 58 ولاية" },
            { icon: "✨", label: "جودة مضمونة 100%" },
          ]).slice(0, 3).map((t, i) => (
            <div key={i} className="ail-trust-item">
              <span>{t.icon}</span>
              {t.label}
            </div>
          ))}
        </div>

        {cfg?.reviews && cfg.reviews.length > 0 && (
          <section className="ail-sec">
            <h2 className="ail-sec-title">💖 آراء زبوناتنا</h2>
            <div className="ail-reviews">
              {cfg.reviews.map((rev, i) => (
                <div key={i} className="ail-review-card">
                  <div className="ail-review-head">
                    <span>{rev.author} · {rev.city}</span>
                    <span className="ail-review-stars">{"★".repeat(Math.max(1, Math.min(5, rev.rating || 5)))}</span>
                  </div>
                  <p>{rev.text}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 5. UPGRADED COD ORDER FORM */}
        <section id="order" className="ail-sec" ref={orderSectionRef}>
          {submittedOrder ? (
            <div className="ail-ok" role="status">
              شكراً لك! تم استلام طلبك بنجاح وسنتصل بك قريباً للتأكيد 💖
              <span className="ail-ok-meta">
                رقم الطلب: {submittedOrder.orderNumber} · {submittedOrder.wilaya} - {submittedOrder.commune} · المجموع:{" "}
                {formatPrice(submittedOrder.total)}
              </span>
            </div>
          ) : (
            <form ref={formRef} className="ail-form" onSubmit={handleSubmit} noValidate>
              <h3>املئي المعلومات للطلب – الدفع عند الاستلام</h3>

              {hasPack && (
                <div className="ail-offers">
                  <button
                    type="button"
                    className={`ail-offer-btn${offerMode === "single" ? " is-active" : ""}`}
                    onClick={() => setOfferMode("single")}
                  >
                    <b>{cfg?.offer1LabelAr || "قطعة واحدة"}</b>
                    <span>{formatPrice(product.price)}</span>
                  </button>
                  <button
                    type="button"
                    className={`ail-offer-btn${offerMode === "pack" ? " is-active" : ""}`}
                    onClick={() => setOfferMode("pack")}
                  >
                    <b>{cfg?.offer2LabelAr || "عرض خاص (2 قطع)"}</b>
                    <span>{formatPrice(product.packPrice!)}</span>
                  </button>
                </div>
              )}

              {sizesList.length > 0 && (
                <div className="ail-sizes">
                  {sizesList.map(sz => (
                    <button
                      key={sz.label}
                      type="button"
                      className={`ail-size-btn${selectedSize === sz.label ? " is-active" : ""}`}
                      onClick={() => {
                        ensureInitiateCheckout();
                        setSelectedSize(sz.label);
                      }}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="ail-field">
                <span className="ail-field-icon"><User size={17} /></span>
                <input
                  required
                  name="customer"
                  placeholder="الاسم الكامل"
                  value={customer}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    setCustomer(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="ail-field">
                <span className="ail-field-icon"><Phone size={17} /></span>
                <input
                  ref={phoneInputRef}
                  required
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  placeholder="رقم الهاتف (0550123456)"
                  value={phone}
                  onFocus={ensureInitiateCheckout}
                  onBlur={handlePhoneBlur}
                  onChange={e => {
                    setPhone(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="ail-offers">
                <button
                  type="button"
                  className={`ail-offer-btn${delivery === "home" ? " is-active" : ""}`}
                  onClick={() => {
                    ensureInitiateCheckout();
                    setDelivery("home");
                  }}
                >
                  <b>🏠 للمنزل</b>
                  <span>{wilaya ? formatPrice(shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, "home", [product.id])) : "حسب الولاية"}</span>
                </button>
                <button
                  type="button"
                  className={`ail-offer-btn${delivery === "office" ? " is-active" : ""}`}
                  onClick={() => {
                    ensureInitiateCheckout();
                    setDelivery("office");
                  }}
                >
                  <b>🏢 للمكتب (Stopdesk)</b>
                  <span>{wilaya ? formatPrice(shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, "office", [product.id])) : "حسب الولاية"}</span>
                </button>
              </div>

              <div className="ail-field">
                <span className="ail-field-icon"><MapPin size={17} /></span>
                <select
                  required
                  name="wilaya"
                  value={wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    ensureInitiateCheckout();
                    setWilaya(e.target.value);
                    setCommuneChoice("");
                    setCustomCommune("");
                    if (error) setError("");
                  }}
                >
                  <option value="">اختر الولاية (58 ولاية)</option>
                  {abayaWilayas.map(w => (
                    <option key={w} value={w}>{w}</option>
                  ))}
                </select>
              </div>

              <div className="ail-field">
                <span className="ail-field-icon">
                  {delivery === "office" ? <Building2 size={17} /> : <Home size={17} />}
                </span>
                <select
                  required
                  name="commune"
                  value={communeChoice}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    setCommuneChoice(e.target.value);
                    if (e.target.value !== "__o") setCustomCommune("");
                    if (error) setError("");
                  }}
                >
                  <option value="">البلدية</option>
                  {communes.map(cName => (
                    <option key={cName} value={cName}>{cName}</option>
                  ))}
                  {wilaya ? <option value="__o">بلدية أخرى</option> : null}
                </select>
              </div>

              {communeChoice === "__o" && (
                <div className="ail-field">
                  <span className="ail-field-icon"><Home size={17} /></span>
                  <input
                    name="address"
                    placeholder="اكتبي اسم البلدية"
                    value={customCommune}
                    onChange={e => {
                      setCustomCommune(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </div>
              )}

              <CheckoutDraftNotice
                checked={checkout.consent}
                onChange={checkout.setConsent}
                status={checkout.draftStatus}
                error={checkout.draftError}
              />

              <div className="ail-summary" aria-live="polite">
                <div className="ail-summary-row">
                  <span>المنتج ({selectedColor}):</span>
                  <span>{formatPrice(subtotal)}</span>
                </div>
                <div className="ail-summary-row">
                  <span>التوصيل:</span>
                  <span>{wilaya ? formatPrice(shippingFee) : "يحدد بعد اختيار الولاية"}</span>
                </div>
                <div className="ail-summary-row ail-summary-total">
                  <span>المجموع عند الاستلام:</span>
                  <span>{formatPrice(estimatedTotal)}</span>
                </div>
              </div>

              {error ? <div className="ail-err" role="alert">{error}</div> : null}

              <button type="submit" className="ail-btn ail-submit-btn" disabled={checkout.pending}>
                {checkout.pending ? "جارٍ تأكيد الطلب..." : `تأكيد الطلب – ${formatPrice(estimatedTotal)}`}
              </button>
            </form>
          )}
        </section>
      </div>

      {!submittedOrder && (
        <div
          className={`ail-sticky${hideSticky ? " is-hidden" : ""}`}
          style={
            {
              "--ail-accent": theme.accent,
              "--ail-dark": theme.dark,
            } as React.CSSProperties
          }
        >
          <button type="button" className="ail-btn ail-sticky-btn" onClick={scrollToOrder}>
            <span>{cfg?.ctaLabelAr || "اطلبي الآن 🛒"}</span>
            <span className="ail-sticky-price">{formatPrice(product.price)}</span>
          </button>
        </div>
      )}
    </div>
  );
}
