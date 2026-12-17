import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Building2, Home, MapPin, Phone, User } from "lucide-react";
import { abayaCommunesByWilaya, abayaWilayas } from "@/lib/abaya-communes";
import { loadRealOrders, saveRealOrders } from "@/lib/admin-orders";
import { getProduct, type Product } from "@/lib/store-data";
import { identifyMetaUser, identifyTikTokUser, initializePixels, trackPixelEvent } from "@/lib/tracking";
import { useStoreShippingRates } from "@/components/StoreLayout";
import { useCheckoutDraft } from "@/components/useCheckoutDraft";
import { CheckoutDraftNotice } from "@/components/CheckoutDraftNotice";
import { shippingFeeFor } from "@shared/shipping";
import "./jupe-template.css";

const JUPE_SIZES = ["S", "M", "L", "XL", "XXL"] as const;

const JUPE_GALLERY = [
  { src: "/images/jupe/gal-1.jpg", alt: "Jupe Miss Sensuelle - vue 1" },
  { src: "/images/jupe/gal-2.jpg", alt: "Jupe Miss Sensuelle - vue 2" },
  { src: "/images/jupe/gal-3.jpg", alt: "Jupe Miss Sensuelle - vue 3" },
];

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

export default function JupeLanding({ product }: { product?: Product }) {
  const catalogProduct = product ?? getProduct("jupe-cuir-noir");
  const productId = catalogProduct?.id ?? "p-016";
  const productTitle = catalogProduct?.arName || catalogProduct?.name || "Jupe Cuir Noir";
  const unitPrice = catalogProduct?.price ?? 2900;
  const shippingRatesQuery = useStoreShippingRates();

  const [size, setSize] = useState<(typeof JUPE_SIZES)[number]>("L");
  const [quantity, setQuantity] = useState(1);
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
    size: string;
    quantity: number;
  } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const checkoutStartedRef = useRef(false);

  const communes = useMemo(() => (wilaya ? abayaCommunesByWilaya[wilaya] ?? [] : []), [wilaya]);
  const resolvedCommune = communeChoice === "__o" ? customCommune.trim() : communeChoice;
  const subtotal = unitPrice * quantity;
  const shippingFee = wilaya ? shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, delivery, [productId]) : 0;
  const estimatedTotal = subtotal + shippingFee;

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [{ productId, quantity, color: "Noir", size }],
    watchKey: `${size}|${quantity}|${delivery}`,
  });

  useEffect(() => {
    initializePixels();
    try {
      (window as unknown as { ttq?: { page?: () => void } }).ttq?.page?.();
    } catch {
      // ignore
    }
    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: productTitle,
      value: unitPrice,
      currency: "DZD",
      source_page: "jupe-landing",
    });
  }, [productId, productTitle, unitPrice]);

  useEffect(() => {
    if (submittedOrder) {
      setHideSticky(true);
      return;
    }
    const target = formRef.current?.querySelector(".jp-submit-btn");
    if (!target || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      entries => {
        setHideSticky(entries.some(entry => entry.isIntersecting));
      },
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
      content_id: productId,
      content_ids: [productId],
      content_name: productTitle,
      value: estimatedTotal,
      currency: "DZD",
      num_items: quantity,
      source_page: "jupe-landing",
    });
  }

  function scrollToOrder() {
    ensureInitiateCheckout();
    sectionRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  function handleSizeSelect(nextSize: (typeof JUPE_SIZES)[number]) {
    ensureInitiateCheckout();
    if (error) setError("");
    setSize(nextSize);
    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: `${productTitle} - ${nextSize}`,
      value: subtotal,
      currency: "DZD",
      num_items: quantity,
      size: nextSize,
      source_page: "jupe-landing",
    });
  }

  function handleWilayaChange(nextWilaya: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    setWilaya(nextWilaya);
    setCommuneChoice("");
    setCustomCommune("");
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
      setError("رقم الهاتف غير صحيح (يجب أن يبدأ بـ 05 أو 06 أو 07 ويتكون من 10 أرقام)");
      return;
    }

    setError("");
    ensureInitiateCheckout();

    if (normalizedPhone !== phone) {
      setPhone(normalizedPhone);
      if (phoneInputRef.current) phoneInputRef.current.value = normalizedPhone;
    }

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
          productId,
          product: `${productTitle} × ${quantity}`,
          quantity,
          total: finalTotal,
          color: "Noir",
          size,
          delivery,
          wilaya,
          commune: resolvedCommune,
          address: resolvedCommune,
          note: `المقاس: ${size} | الكمية: ${quantity}`,
          status: "nouvelle",
        },
        ...existing.filter(o => o.id !== result.orderNumber),
      ]);
    } catch {
      // Optional local cache
    }

    const purchaseKey = `ms_pixel_purchased_${result.orderNumber}`;
    let alreadyTracked = false;
    try {
      alreadyTracked = sessionStorage.getItem(purchaseKey) === "1";
    } catch {
      // ignore
    }
    if (!alreadyTracked) {
      try {
        sessionStorage.setItem(purchaseKey, "1");
      } catch {
        // ignore
      }
      trackPixelEvent("Purchase", {
        content_type: "product",
        content_id: productId,
        content_ids: [productId],
        content_name: productTitle,
        value: finalTotal,
        currency: "DZD",
        order_id: result.orderNumber,
        event_id: `purchase_${result.orderNumber}`,
        num_items: quantity,
        phone: normalizedPhone,
        customer: trimmedName,
        color: "Noir",
        size,
        wilaya,
        commune: resolvedCommune,
        source_page: "jupe-landing",
      });
    }

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      wilaya,
      commune: resolvedCommune,
      size,
      quantity,
    });
  }

  return (
    <div className="jp-page" lang="ar" dir="rtl">
      <div className="jp-pg">
        <section className="jp-hero2">
          <img src="/images/jupe/hero-jupe.jpg" alt="Jupe – Miss Sensuelle" loading="eager" />
          <a
            className="jp-go"
            href="#order"
            aria-label="اطلبي الآن"
            onClick={e => {
              e.preventDefault();
              scrollToOrder();
            }}
          />
        </section>

        <div className="jp-gal">
          {JUPE_GALLERY.map(img => (
            <img key={img.src} src={img.src} alt={img.alt} loading="lazy" />
          ))}
        </div>

        <section className="jp-hero2 jp-bot">
          <img src="/images/jupe/bot-jupe.jpg" alt="تفاصيل التنورة الجلدية" loading="lazy" />
          <a
            className="jp-go"
            href="#order"
            aria-label="اطلبي الآن"
            onClick={e => {
              e.preventDefault();
              scrollToOrder();
            }}
          />
        </section>

        <div className="jp-tr">
          <div>
            <span>🛡️</span>دفع عند الاستلام
          </div>
          <div>
            <span>🚚</span>توصيل سريع
            <br />
            لكل الولايات
          </div>
          <div>
            <span>🎧</span>خدمة الزبائن
            <br />
            عبر كل الولايات
          </div>
        </div>

        <a
          className="jp-btn jp-cta"
          href="#order"
          onClick={e => {
            e.preventDefault();
            scrollToOrder();
          }}
        >
          اطلبي الآن 🛒
        </a>

        <section id="order" className="jp-form-wrap" ref={sectionRef}>
          {submittedOrder ? (
            <div className="jp-ok" id="ok" role="status">
              شكراً لك! سنتصل بك قريباً لتأكيد طلبك 💖
              <span className="jp-ok-meta">
                رقم الطلب: {submittedOrder.orderNumber} · المقاس: {submittedOrder.size} · الكمية: {submittedOrder.quantity} ·{" "}
                {submittedOrder.wilaya} - {submittedOrder.commune} · المجموع: {formatPrice(submittedOrder.total)}
              </span>
            </div>
          ) : (
            <form ref={formRef} className="jp-form" onSubmit={handleSubmit} noValidate>
              <div className="jp-form-head">
                <h3>املئي المعلومات للطلب – الدفع عند الاستلام</h3>
                <span className="jp-price-pill">{formatPrice(unitPrice)}</span>
              </div>

              <div>
                <span className="jp-label">المقاس (Taille)</span>
                <div className="jp-sizes" role="radiogroup" aria-label="اختاري المقاس">
                  {JUPE_SIZES.map(s => (
                    <button
                      key={s}
                      type="button"
                      className={`jp-size-btn${size === s ? " is-active" : ""}`}
                      aria-pressed={size === s}
                      onClick={() => handleSizeSelect(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="jp-qty-row">
                <span className="jp-label" style={{ marginBottom: 0 }}>
                  الكمية
                </span>
                <div className="jp-qty-ctrl">
                  <button
                    type="button"
                    aria-label="إنقاص الكمية"
                    onClick={() => {
                      ensureInitiateCheckout();
                      setQuantity(q => Math.max(1, q - 1));
                    }}
                  >
                    −
                  </button>
                  <span>{quantity}</span>
                  <button
                    type="button"
                    aria-label="زيادة الكمية"
                    onClick={() => {
                      ensureInitiateCheckout();
                      setQuantity(q => Math.min(10, q + 1));
                    }}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="jp-field">
                <span className="jp-field-icon">
                  <User size={17} />
                </span>
                <input
                  id="jp-customer"
                  name="customer"
                  required
                  placeholder="الاسم الكامل"
                  value={customer}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    setCustomer(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="jp-field">
                <span className="jp-field-icon">
                  <Phone size={17} />
                </span>
                <input
                  ref={phoneInputRef}
                  id="jp-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  required
                  placeholder="رقم الهاتف (مثال: 0550123456)"
                  value={phone}
                  onFocus={ensureInitiateCheckout}
                  onBlur={handlePhoneBlur}
                  onChange={e => {
                    setPhone(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div>
                <span className="jp-label">طريقة التوصيل</span>
                <div className="jp-delivery-grid">
                  <button
                    type="button"
                    className={`jp-delivery-btn${delivery === "home" ? " is-active" : ""}`}
                    onClick={() => {
                      ensureInitiateCheckout();
                      setDelivery("home");
                    }}
                  >
                    <span>🏠 التوصيل للمنزل</span>
                    <small>
                      {wilaya
                        ? formatPrice(shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, "home", [productId]))
                        : "حسب الولاية"}
                    </small>
                  </button>
                  <button
                    type="button"
                    className={`jp-delivery-btn${delivery === "office" ? " is-active" : ""}`}
                    onClick={() => {
                      ensureInitiateCheckout();
                      setDelivery("office");
                    }}
                  >
                    <span>🏢 للمكتب (Stopdesk)</span>
                    <small>
                      {wilaya
                        ? formatPrice(shippingFeeFor(shippingRatesQuery.data?.rates, wilaya, "office", [productId]))
                        : "حسب الولاية"}
                    </small>
                  </button>
                </div>
              </div>

              <div className="jp-field">
                <span className="jp-field-icon">
                  <MapPin size={17} />
                </span>
                <select
                  id="jp-wilaya"
                  name="wilaya"
                  required
                  value={wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => handleWilayaChange(e.target.value)}
                >
                  <option value="">اختر الولاية (58 ولاية)</option>
                  {abayaWilayas.map(w => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </div>

              <div className="jp-field">
                <span className="jp-field-icon">
                  {delivery === "office" ? <Building2 size={17} /> : <Home size={17} />}
                </span>
                <select
                  id="jp-commune"
                  name="commune"
                  required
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
                    <option key={cName} value={cName}>
                      {cName}
                    </option>
                  ))}
                  {wilaya ? <option value="__o">بلدية أخرى</option> : null}
                </select>
              </div>

              {communeChoice === "__o" ? (
                <div className="jp-field">
                  <span className="jp-field-icon">
                    <Home size={17} />
                  </span>
                  <input
                    id="jp-custom-commune"
                    name="address"
                    placeholder="اكتبي اسم البلدية"
                    value={customCommune}
                    onChange={e => {
                      setCustomCommune(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </div>
              ) : null}

              <CheckoutDraftNotice
                checked={checkout.consent}
                onChange={checkout.setConsent}
                status={checkout.draftStatus}
                error={checkout.draftError}
              />

              <div className="jp-summary" aria-live="polite">
                <div className="jp-summary-row">
                  <span>سعر المنتج ({quantity} × {size}):</span>
                  <span>{formatPrice(subtotal)}</span>
                </div>
                <div className="jp-summary-row">
                  <span>التوصيل ({delivery === "home" ? "للمنزل" : "للمكتب"}):</span>
                  <span>{wilaya ? formatPrice(shippingFee) : "يحدد بعد اختيار الولاية"}</span>
                </div>
                <div className="jp-summary-row jp-summary-total">
                  <span>المجموع عند الاستلام:</span>
                  <span>{formatPrice(estimatedTotal)}</span>
                </div>
              </div>

              {error ? (
                <div className="jp-err" role="alert">
                  {error}
                </div>
              ) : null}

              <button className="jp-btn jp-submit-btn" type="submit" disabled={checkout.pending}>
                {checkout.pending ? "جارٍ تأكيد الطلب..." : `تأكيد الطلب – ${formatPrice(estimatedTotal)}`}
              </button>
            </form>
          )}
        </section>

        <div className="jp-ft">© Miss Sensuelle</div>
      </div>

      {!submittedOrder ? (
        <div className={`jp-sticky${hideSticky ? " is-hidden" : ""}`}>
          <button className="jp-btn jp-sticky-btn" type="button" onClick={scrollToOrder}>
            <span>اطلبي الآن 🛒</span>
            <span className="jp-sticky-price">{formatPrice(unitPrice)}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
