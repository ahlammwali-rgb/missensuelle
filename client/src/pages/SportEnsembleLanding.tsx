import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Home, MapPin, Phone, ShoppingBag, User } from "lucide-react";
import { abayaCommunesByWilaya } from "@/lib/abaya-communes";
import { loadRealOrders, saveRealOrders } from "@/lib/admin-orders";
import { getProduct, type Product } from "@/lib/store-data";
import { identifyMetaUser, identifyTikTokUser, initializePixels, trackPixelEvent } from "@/lib/tracking";
import { trpc } from "@/lib/trpc";
import { useCheckoutDraft } from "@/components/useCheckoutDraft";
import { CheckoutDraftNotice } from "@/components/CheckoutDraftNotice";
import { shippingFeeFor } from "@shared/shipping";
import "./sport-template.css";

interface SportColorVariant {
  value: string;
  hex: string;
  image: string;
}

const DEFAULT_SPORT_VARIANTS: ReadonlyArray<SportColorVariant> = [
  { value: "أسود", hex: "#111111", image: "/images/sport/variant-noir.jpg" },
  { value: "أحمر بوردو", hex: "#7c0f2e", image: "/images/sport/variant-bordeaux.jpg" },
];

const SPORT_WILAYAS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "أدرار", label: "1 - أدرار" },
  { value: "الشلف", label: "2 - الشلف" },
  { value: "الأغواط", label: "3 - الأغواط" },
  { value: "أم البواقي", label: "4 - أم البواقي" },
  { value: "باتنة", label: "5 - باتنة" },
  { value: "بجاية", label: "6 - بجاية" },
  { value: "بسكرة", label: "7 - بسكرة" },
  { value: "بشار", label: "8 - بشار" },
  { value: "البليدة", label: "9 - البليدة" },
  { value: "البويرة", label: "10 - البويرة" },
  { value: "تمنراست", label: "11 - تمنراست" },
  { value: "تبسة", label: "12 - تبسة" },
  { value: "تلمسان", label: "13 - تلمسان" },
  { value: "تيارت", label: "14 - تيارت" },
  { value: "تيزي وزو", label: "15 - تيزي وزو" },
  { value: "الجزائر", label: "16 - الجزائر" },
  { value: "الجلفة", label: "17 - الجلفة" },
  { value: "جيجل", label: "18 - جيجل" },
  { value: "سطيف", label: "19 - سطيف" },
  { value: "سعيدة", label: "20 - سعيدة" },
  { value: "سكيكدة", label: "21 - سكيكدة" },
  { value: "سيدي بلعباس", label: "22 - سيدي بلعباس" },
  { value: "عنابة", label: "23 - عنابة" },
  { value: "قالمة", label: "24 - قالمة" },
  { value: "قسنطينة", label: "25 - قسنطينة" },
  { value: "المدية", label: "26 - المدية" },
  { value: "مستغانم", label: "27 - مستغانم" },
  { value: "المسيلة", label: "28 - المسيلة" },
  { value: "معسكر", label: "29 - معسكر" },
  { value: "ورقلة", label: "30 - ورقلة" },
  { value: "وهران", label: "31 - وهران" },
  { value: "البيض", label: "32 - البيض" },
  { value: "إليزي", label: "33 - إليزي" },
  { value: "برج بوعريريج", label: "34 - برج بوعريريج" },
  { value: "بومرداس", label: "35 - بومرداس" },
  { value: "الطارف", label: "36 - الطارف" },
  { value: "تندوف", label: "37 - تندوف" },
  { value: "تيسمسيلت", label: "38 - تيسمسيلت" },
  { value: "الوادي", label: "39 - الوادي" },
  { value: "خنشلة", label: "40 - خنشلة" },
  { value: "سوق أهراس", label: "41 - سوق أهراس" },
  { value: "تيبازة", label: "42 - تيبازة" },
  { value: "ميلة", label: "43 - ميلة" },
  { value: "عين الدفلى", label: "44 - عين الدفلى" },
  { value: "النعامة", label: "45 - النعامة" },
  { value: "عين تموشنت", label: "46 - عين تموشنت" },
  { value: "غرداية", label: "47 - غرداية" },
  { value: "غليزان", label: "48 - غليزان" },
  { value: "تيميمون", label: "49 - تيميمون" },
  { value: "برج باجي مختار", label: "50 - برج باجي مختار" },
  { value: "أولاد جلال", label: "51 - أولاد جلال" },
  { value: "بني عباس", label: "52 - بني عباس" },
  { value: "عين صالح", label: "53 - عين صالح" },
  { value: "عين قزام", label: "54 - عين قزام" },
  { value: "تقرت", label: "55 - تقرت" },
  { value: "جانت", label: "56 - جانت" },
  { value: "المغير", label: "57 - المغير" },
  { value: "المنيعة", label: "58 - المنيعة" },
];

const WILAYA_COMMUNE_KEY_ALIASES: Record<string, string> = {
  تقرت: "توقرت",
};

function getCommunesForWilaya(wilaya: string): string[] {
  if (!wilaya) return [];
  const lookupKey = WILAYA_COMMUNE_KEY_ALIASES[wilaya] ?? wilaya;
  const official = abayaCommunesByWilaya[lookupKey];
  if (official && official.length > 0) return official;
  return [wilaya];
}

function normalizeDzPhone(raw: string): string {
  const cleaned = raw.replace(/[\s.-]+/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("+213")) return `0${cleaned.slice(4)}`;
  if (cleaned.startsWith("00213")) return `0${cleaned.slice(5)}`;
  if (cleaned.startsWith("213") && cleaned.length === 12) return `0${cleaned.slice(3)}`;
  if (/^[5-7]\d{8}$/.test(cleaned)) return `0${cleaned}`;
  return cleaned;
}

function isValidDzPhone(raw: string): boolean {
  return /^0[5-7]\d{8}$/.test(normalizeDzPhone(raw));
}

function formatPrice(value: number): string {
  return `${new Intl.NumberFormat("fr-DZ").format(Math.max(0, Math.round(value)))} DA`;
}

export default function SportEnsembleLanding({ product }: { product?: Product }) {
  const activeProduct = product ?? getProduct("ensemble-sport-femme");
  const cfg = activeProduct?.landingConfig;
  const productId = activeProduct?.id || "p-013";
  const unitPrice = Number(activeProduct?.price) || 6900;
  const oldPrice = Number(activeProduct?.oldPrice) || 9000;
  const productTitle = activeProduct?.name || "Ensemble Sport Chic";
  const arTitle = activeProduct?.arName || "طقم رياضي نسائي";
  const heroImage = activeProduct?.image || "/images/sport/hero-sport.jpg";

  const colorOptions = useMemo<SportColorVariant[]>(() => {
    const fallbackHex = new Map<string, string>([
      ["أسود", "#111111"],
      ["أحمر بوردو", "#7c0f2e"],
    ]);
    const fallbackImg = new Map<string, string>([
      ["أسود", "/images/sport/variant-noir.jpg"],
      ["أحمر بوردو", "/images/sport/variant-bordeaux.jpg"],
    ]);

    if (activeProduct?.variantImages && activeProduct.variantImages.length > 0) {
      return activeProduct.variantImages.map((v, idx) => ({
        value: v.name,
        hex: fallbackHex.get(v.name) ?? (idx === 0 ? "#111111" : "#7c0f2e"),
        image: v.image || fallbackImg.get(v.name) || heroImage,
      }));
    }
    if (cfg?.colorSwatches && cfg.colorSwatches.length > 0) {
      return cfg.colorSwatches.map((c, idx) => ({
        value: c.name,
        hex: c.hex || (idx === 0 ? "#111111" : "#7c0f2e"),
        image: fallbackImg.get(c.name) || heroImage,
      }));
    }
    return DEFAULT_SPORT_VARIANTS.map(v => ({ ...v }));
  }, [activeProduct?.variantImages, cfg?.colorSwatches, heroImage]);

  const [selectedColor, setSelectedColor] = useState<string>("");
  const [quantity, setQuantity] = useState<number>(1);
  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [wilaya, setWilaya] = useState("");
  const [communeChoice, setCommuneChoice] = useState("");
  const [customCommune, setCustomCommune] = useState("");
  const [delivery, setDelivery] = useState<"home" | "office">("home");
  const [error, setError] = useState("");
  const [hideSticky, setHideSticky] = useState(false);
  const [submittedOrder, setSubmittedOrder] = useState<{
    orderNumber: string;
    total: number;
    color: string;
    quantity: number;
    wilaya: string;
    commune: string;
    delivery: "home" | "office";
  } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const formCardRef = useRef<HTMLElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const checkoutStartedRef = useRef(false);

  const communes = useMemo(() => getCommunesForWilaya(wilaya), [wilaya]);
  const resolvedCommune = communeChoice === "__o" ? customCommune.trim() : communeChoice.trim();

  const orderNote = useMemo(() => {
    const parts: string[] = [];
    if (selectedColor) parts.push(`اللون: ${selectedColor}`);
    parts.push(`الكمية: ${quantity}`);
    parts.push("المقاس: مقاس لجميع الأجسام (Standard)");
    return parts.join(" | ");
  }, [selectedColor, quantity]);

  const ratesQuery = trpc.store.shippingRates.useQuery(undefined, {
    retry: false,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const homeShippingFee = useMemo(() => {
    if (!wilaya) return 0;
    return shippingFeeFor(ratesQuery.data?.rates, wilaya, "home", [productId]);
  }, [ratesQuery.data?.rates, wilaya, productId]);

  const officeShippingFee = useMemo(() => {
    if (!wilaya) return 0;
    return shippingFeeFor(ratesQuery.data?.rates, wilaya, "office", [productId]);
  }, [ratesQuery.data?.rates, wilaya, productId]);

  const activeShippingFee = delivery === "office" ? officeShippingFee : homeShippingFee;
  const subtotal = unitPrice * quantity;
  const estimatedTotal = subtotal + activeShippingFee;

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [
      {
        productId,
        quantity,
        color: selectedColor || colorOptions[0]?.value || "أسود",
        size: "Standard",
      },
    ],
    watchKey: `${selectedColor}|${quantity}|${customer}|${phone}|${wilaya}|${resolvedCommune}|${delivery}`,
  });

  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${arTitle} - بأناقة وراحة | Miss Sensuelle`;
    document.body.classList.add("sp-experience");

    initializePixels();
    try {
      (window as Window & { ttq?: { page?: () => void } }).ttq?.page?.();
    } catch {
      // Ignore TikTok hook error
    }

    trackPixelEvent("ViewContent", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: productTitle,
      value: unitPrice,
      currency: "DZD",
      source_page: "sport-landing",
    });

    return () => {
      document.title = prevTitle;
      document.body.classList.remove("sp-experience");
    };
  }, [arTitle, productId, productTitle, unitPrice]);

  useEffect(() => {
    if (submittedOrder) {
      setHideSticky(true);
      return;
    }
    const target = formRef.current?.querySelector(".sp-submit");
    if (!target || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      entries => {
        setHideSticky(entries.some(entry => entry.isIntersecting));
      },
      { threshold: 0.1 }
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
      source_page: "sport-landing",
    });
  }

  function handleColorSelect(colorValue: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    const nextColor = selectedColor === colorValue ? "" : colorValue;
    setSelectedColor(nextColor);
    if (nextColor) {
      trackPixelEvent("AddToCart", {
        content_type: "product",
        content_id: productId,
        content_ids: [productId],
        content_name: `${productTitle} - ${nextColor}`,
        value: subtotal,
        currency: "DZD",
        num_items: quantity,
        color: nextColor,
        source_page: "sport-landing",
      });
    }
  }

  function handleWilayaChange(nextWilaya: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    setWilaya(nextWilaya);
    setCommuneChoice("");
    setCustomCommune("");
  }

  function scrollToOrder(focusInput = false) {
    ensureInitiateCheckout();
    formCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusInput) {
      window.setTimeout(() => nameInputRef.current?.focus({ preventScroll: true }), 420);
    }
  }

  function handlePhoneBlur() {
    const normalized = normalizeDzPhone(phone);
    if (normalized && normalized !== phone) {
      setPhone(normalized);
      if (phoneInputRef.current) phoneInputRef.current.value = normalized;
    }
    if (isValidDzPhone(normalized)) {
      identifyTikTokUser(normalized, customer.trim());
      identifyMetaUser({
        phone: normalized,
        customer: customer.trim(),
        wilaya,
        commune: resolvedCommune,
      });
    }
  }

  async function handleSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (checkout.pending || submittedOrder) return;

    if (!selectedColor) {
      setError("المرجو اختيار اللون");
      return;
    }

    const trimmedName = customer.trim();
    if (!trimmedName || !wilaya || !resolvedCommune) {
      setError("المرجو ملء جميع الخانات");
      return;
    }

    const normalizedPhone = normalizeDzPhone(phone);
    if (!isValidDzPhone(normalizedPhone)) {
      setError("رقم الهاتف غير صحيح");
      return;
    }

    setError("");
    ensureInitiateCheckout();

    if (normalizedPhone !== phone) {
      setPhone(normalizedPhone);
      if (phoneInputRef.current) phoneInputRef.current.value = normalizedPhone;
    }

    identifyTikTokUser(normalizedPhone, trimmedName);
    identifyMetaUser({
      phone: normalizedPhone,
      customer: trimmedName,
      wilaya,
      commune: resolvedCommune,
    });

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
          color: selectedColor,
          size: "Standard",
          delivery,
          wilaya,
          commune: resolvedCommune,
          address: resolvedCommune,
          note: orderNote,
          status: "nouvelle",
        },
        ...existing.filter(o => o.id !== result.orderNumber),
      ]);
    } catch {
      // Optional local backup; order is stored on server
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
      color: selectedColor,
      wilaya,
      commune: resolvedCommune,
      source_page: "sport-landing",
    });

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      color: selectedColor,
      quantity,
      wilaya,
      commune: resolvedCommune,
      delivery,
    });
  }

  return (
    <div className="sp-page" dir="rtl" lang="ar">
      <div className="sp-app">
        <header className="sp-top">
          <div className="sp-logo" aria-hidden="true">👖</div>
          <div className="sp-brand">
            <h1>{arTitle}</h1>
            <small>بأناقة وراحة</small>
          </div>
          <span className="sp-top-price">{formatPrice(unitPrice)}</span>
          <button
            type="button"
            className="sp-ib"
            aria-label="الطلب"
            onClick={() => scrollToOrder(true)}
          >
            🛒
            {selectedColor && <span className="sp-bdg">{quantity}</span>}
          </button>
        </header>

        <div className="sp-hero">
          <img src={heroImage} alt="طقم رياضي نسائي بأناقة وراحة" fetchPriority="high" />
          <button
            type="button"
            className="sp-hot"
            aria-label="اطلبي الآن"
            onClick={() => scrollToOrder(true)}
          />
        </div>

        <section className="sp-card" aria-label="اختاري اللون">
          <div className="sp-ch">
            <h2>اختاري اللون</h2>
            <span>{colorOptions.length} ألوان</span>
          </div>
          <div className="sp-vg">
            {colorOptions.map(c => {
              const checked = selectedColor === c.value;
              return (
                <button
                  key={c.value}
                  type="button"
                  aria-pressed={checked}
                  className={`sp-v${checked ? " on" : ""}`}
                  onClick={() => handleColorSelect(c.value)}
                >
                  <div className="sp-ph">
                    <img
                      src={c.image}
                      alt={c.value}
                      loading="eager"
                      decoding="async"
                    />
                    {checked && (
                      <span className="sp-check-badge" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </div>
                  <b>
                    <i className="sp-dt" style={{ background: c.hex }} />
                    {c.value}
                  </b>
                </button>
              );
            })}
          </div>
          <p className="sp-hint">
            {selectedColor
              ? `اللون المختار: ${selectedColor}`
              : "اضغطي على الصورة لاختيار اللون المفضل لديك"}
          </p>
        </section>

        <section className="sp-card" aria-label="تفاصيل العرض والطقم">
          <div className="sp-offer">
            <div className="sp-offer-main">
              <span className="sp-offer-ico">🔥</span>
              <div>
                <span className="sp-offer-tag">عرض خاص</span>
                <small>{arTitle} بأناقة وراحة</small>
              </div>
            </div>
            <div className="sp-offer-price">
              <b>{formatPrice(unitPrice)}</b>
              {oldPrice > unitPrice && <s>{formatPrice(oldPrice)}</s>}
            </div>
          </div>

          <div className="sp-hero-pills">
            <div className="sp-hero-pill">
              <i>✓</i>
              <span>قماش مريح</span>
            </div>
            <div className="sp-hero-pill">
              <i>✓</i>
              <span>مقاس لجميع الأجسام</span>
            </div>
            <div className="sp-hero-pill">
              <i>✓</i>
              <span>ألوان عصرية</span>
            </div>
          </div>
        </section>

        <section className="sp-card" aria-label="مميزات التوصيل">
          <div className="sp-tg">
            <div>
              <em>🚚</em>
              التوصيل لكل الولايات
            </div>
            <div>
              <em>💵</em>
              الدفع عند الاستلام
            </div>
            <div>
              <em>☎️</em>
              تأكيد الطلب بالهاتف
            </div>
          </div>
        </section>

        <section className="sp-card sp-form-card" id="sport-order-form" ref={formCardRef} aria-label="استمارة الطلب">
          {submittedOrder ? (
            <div className="sp-ok">
              <div className="sp-ok-ico">✓</div>
              <h3>شكرا لك! تم استلام طلبك</h3>
              <p>سنتصل بك قريبا لتأكيد الطلب.</p>
              <div className="sp-ok-ticket">
                <div><strong>رقم الطلب:</strong> {submittedOrder.orderNumber}</div>
                <div><strong>اللون والكمية:</strong> {submittedOrder.color} × {submittedOrder.quantity}</div>
                <div><strong>الولاية والبلدية:</strong> {submittedOrder.wilaya} - {submittedOrder.commune}</div>
                <div><strong>التوصيل:</strong> {submittedOrder.delivery === "office" ? "مكتب التوصيل (Stopdesk)" : "توصيل للمنزل"}</div>
                <div><strong>المجموع:</strong> {formatPrice(submittedOrder.total)}</div>
              </div>
            </div>
          ) : (
            <form ref={formRef} onSubmit={handleSubmit} noValidate>
              <div className="sp-form-head">
                <div className="sp-form-head-title">
                  <h2>🛒 إتمام الطلب</h2>
                  {oldPrice > unitPrice && (
                    <span className="sp-form-save-badge">
                      🔥 وفري {formatPrice(oldPrice - unitPrice)}
                    </span>
                  )}
                </div>
                <span className="sp-form-price-pill">
                  <span>{formatPrice(unitPrice)}</span>
                  {oldPrice > unitPrice && <s>{formatPrice(oldPrice)}</s>}
                </span>
              </div>

              <div className="sp-sm" role="group" aria-label="اختاري اللون">
                {colorOptions.map(c => {
                  const checked = selectedColor === c.value;
                  return (
                    <button
                      key={`form-${c.value}`}
                      type="button"
                      aria-pressed={checked}
                      className={`sp-v${checked ? " on" : ""}`}
                      onClick={() => handleColorSelect(c.value)}
                    >
                      <div className="sp-ph">
                        <img src={c.image} alt={c.value} loading="eager" decoding="async" />
                        {checked && (
                          <span className="sp-check-badge" aria-hidden="true">
                            ✓
                          </span>
                        )}
                      </div>
                      <b>
                        <i className="sp-dt" style={{ background: c.hex }} />
                        {c.value}
                      </b>
                    </button>
                  );
                })}
              </div>

              <div className="sp-sl">
                {selectedColor ? `اللون المختار: ${selectedColor}` : ""}
              </div>

              <div className="sp-qty-row">
                <span>الكمية المطلوبة</span>
                <div className="sp-qty-ctrl">
                  <button
                    type="button"
                    className="sp-qty-btn"
                    aria-label="إنقاص الكمية"
                    disabled={quantity <= 1}
                    onClick={() => {
                      ensureInitiateCheckout();
                      setQuantity(q => Math.max(1, q - 1));
                    }}
                  >
                    −
                  </button>
                  <span className="sp-qty-val">{quantity}</span>
                  <button
                    type="button"
                    className="sp-qty-btn"
                    aria-label="زيادة الكمية"
                    disabled={quantity >= 10}
                    onClick={() => {
                      ensureInitiateCheckout();
                      setQuantity(q => Math.min(10, q + 1));
                    }}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="sp-size-pill">
                <b>المقاس: مقاس لجميع الأجسام</b>
                <span>Standard</span>
              </div>

              <input type="hidden" name="commune" value={resolvedCommune} />
              <input type="hidden" name="address" value={resolvedCommune} />
              <input type="hidden" name="delivery" value={delivery} />
              <input type="hidden" name="note" value={orderNote} />

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><User size={20} /></span>
                <input
                  ref={nameInputRef}
                  id="sp-customer"
                  name="customer"
                  autoComplete="name"
                  placeholder="الاسم و اللقب"
                  value={customer}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    setCustomer(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><Phone size={20} /></span>
                <input
                  ref={phoneInputRef}
                  id="sp-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="رقم الهاتف"
                  value={phone}
                  onFocus={ensureInitiateCheckout}
                  onBlur={handlePhoneBlur}
                  onChange={e => {
                    setPhone(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><MapPin size={20} /></span>
                <select
                  id="sp-wilaya"
                  name="wilaya"
                  value={wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => handleWilayaChange(e.target.value)}
                >
                  <option value="">الولاية</option>
                  {SPORT_WILAYAS.map(w => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><Home size={20} /></span>
                <select
                  id="sp-commune"
                  name="communeChoice"
                  value={communeChoice}
                  disabled={!wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    ensureInitiateCheckout();
                    if (error) setError("");
                    setCommuneChoice(e.target.value);
                    if (e.target.value !== "__o") setCustomCommune("");
                  }}
                >
                  <option value="">البلدية</option>
                  {communes.map(c => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                  {wilaya ? <option value="__o">بلدية أخرى</option> : null}
                </select>
              </div>

              {communeChoice === "__o" && (
                <div className="sp-fl">
                  <span className="sp-fl-ico" aria-hidden="true"><Home size={20} /></span>
                  <input
                    id="sp-custom-commune"
                    name="customCommune"
                    placeholder="اكتبي اسم البلدية"
                    value={customCommune}
                    onFocus={ensureInitiateCheckout}
                    onChange={e => {
                      setCustomCommune(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </div>
              )}

              <div className="sp-delivery-grid" role="group" aria-label="طريقة التوصيل">
                <button
                  type="button"
                  className={`sp-del-btn${delivery === "home" ? " on" : ""}`}
                  onClick={() => {
                    ensureInitiateCheckout();
                    setDelivery("home");
                  }}
                >
                  <b>🏠 توصيل للمنزل</b>
                  <small>
                    {!wilaya ? "حسب الولاية" : homeShippingFee === 0 ? "مجاني" : formatPrice(homeShippingFee)}
                  </small>
                </button>
                <button
                  type="button"
                  className={`sp-del-btn${delivery === "office" ? " on" : ""}`}
                  onClick={() => {
                    ensureInitiateCheckout();
                    setDelivery("office");
                  }}
                >
                  <b>🏢 مكتب التوصيل</b>
                  <small>
                    {!wilaya ? "حسب الولاية" : officeShippingFee === 0 ? "مجاني" : formatPrice(officeShippingFee)}
                  </small>
                </button>
              </div>

              <div className="sp-summary-box">
                <div className="sp-sum-row">
                  <span>{arTitle} (× {quantity})</span>
                  <span>
                    {oldPrice > unitPrice && (
                      <del style={{ marginLeft: 6, opacity: 0.6 }}>{formatPrice(oldPrice * quantity)}</del>
                    )}
                    <strong>{formatPrice(subtotal)}</strong>
                  </span>
                </div>
                <div className="sp-sum-row">
                  <span>التوصيل</span>
                  <span>
                    {!wilaya ? "يُحسب بعد اختيار الولاية" : activeShippingFee === 0 ? "مجاني" : formatPrice(activeShippingFee)}
                  </span>
                </div>
                <div className="sp-sum-row total">
                  <span>المجموع الكلي</span>
                  <b>{formatPrice(estimatedTotal)}</b>
                </div>
              </div>

              {(error || checkout.draftError) ? (
                <div className="sp-err" role="alert">{error || checkout.draftError}</div>
              ) : null}

              <CheckoutDraftNotice
                status={checkout.draftStatus}
                checked={checkout.consent}
                error={checkout.draftError}
                onChange={checkout.setConsent}
              />

              <button type="submit" className="sp-cta sp-submit" disabled={checkout.pending}>
                <ShoppingBag size={19} />
                <span>{checkout.pending ? "جاري إرسال الطلب..." : "تأكيد الطلب"}</span>
              </button>

              <p className="sp-note">💵 الدفع عند الاستلام · 🚚 التوصيل لـ 58 ولاية</p>
            </form>
          )}
        </section>
      </div>

      {!submittedOrder && (
        <div className={`sp-bar${hideSticky ? " hidden" : ""}`}>
          <div className="sp-bs">
            <b>
              <span>{formatPrice(unitPrice)}</span>
              {oldPrice > unitPrice && <s>{formatPrice(oldPrice)}</s>}
            </b>
            <small>
              {selectedColor ? `اللون: ${selectedColor} · الكمية: ${quantity}` : "اختاري اللون"}
            </small>
          </div>
          <button type="button" className="sp-cta" onClick={() => scrollToOrder(true)}>
            اطلبي الآن 🛒
          </button>
        </div>
      )}
    </div>
  );
}
