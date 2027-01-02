import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Home, MapPin, Phone, ShoppingBag, User } from "lucide-react";
import { abayaCommunesByWilaya, abayaWilayas } from "@/lib/abaya-communes";
import { loadRealOrders, saveRealOrders } from "@/lib/admin-orders";
import { getProduct, type Product } from "@/lib/store-data";
import { identifyMetaUser, identifyTikTokUser, initializePixels, trackPixelEvent } from "@/lib/tracking";
import { useStoreShippingRates } from "@/components/StoreLayout";
import { useCheckoutDraft } from "@/components/useCheckoutDraft";
import { CheckoutDraftNotice } from "@/components/CheckoutDraftNotice";
import { shippingFeeFor } from "@shared/shipping";
import "./dahab-template.css";

interface DahabShadeVariant {
  value: string;
  arLabel: string;
  descAr: string;
  hex: string;
  image: string;
}

export const DAHAB_SHADES: ReadonlyArray<DahabShadeVariant> = [
  {
    value: "Green 5",
    arLabel: "غرين 5 · رمادي مخضر",
    descAr: "مزيج راقٍ من الأخضر والرمادي بلمسة طبيعية واضحة",
    hex: "#6e8579",
    image: "/images/dahab/variants/green-5.jpg",
  },
  {
    value: "Sky 13",
    arLabel: "سكاي 13 · أزرق سماوي",
    descAr: "أزرق سماوي ناعم ممزوج بالرمادي بدون تحديد قوي",
    hex: "#83a7b5",
    image: "/images/dahab/variants/sky-13.jpg",
  },
  {
    value: "Lumirer Green",
    arLabel: "لوميرير غرين · أخضر مشرق",
    descAr: "أخضر طبيعي بإشراقة مميزة يناسب العيون الداكنة",
    hex: "#58937e",
    image: "/images/dahab/variants/lumirer-green.jpg",
  },
  {
    value: "Solitaire",
    arLabel: "سوليتير · رمادي فاتح",
    descAr: "رمادي سوليتير فاخر من الأكثر طلباً لإطلالة أنيقة",
    hex: "#7c868e",
    image: "/images/dahab/variants/solitaire.jpg",
  },
  {
    value: "Sabrin Gray",
    arLabel: "صابرين غراي · رمادي جذاب",
    descAr: "تدرجات رمادية عميقة تمنح العين وسعاً وجاذبية",
    hex: "#6e7785",
    image: "/images/dahab/variants/sabrin-gray.jpg",
  },
  {
    value: "Hazel 2",
    arLabel: "هازل 2 · عسلي دافئ",
    descAr: "عسلي طبيعي دافئ يندمج بسلاسة مع لون العين",
    hex: "#9a7c56",
    image: "/images/dahab/variants/hazel-2.jpg",
  },
  {
    value: "Diamond 11",
    arLabel: "دايموند 11 · رمادي داكن",
    descAr: "مزيج رمادي فاتح وغامق بتحديد ناعم وساحر",
    hex: "#595b62",
    image: "/images/dahab/variants/diamond-11.jpg",
  },
  {
    value: "Lumirer Bleu",
    arLabel: "لوميرير بلو · أزرق صافي",
    descAr: "أزرق فاتح مشرق يبرز جمال النظرة الطبيعية",
    hex: "#53869c",
    image: "/images/dahab/variants/lumirer-bleu.png",
  },
];

export const DAHAB_WILAYAS: ReadonlyArray<{ value: string; label: string }> = abayaWilayas.map(
  (wilayaName, index) => ({
    value: wilayaName === "توقرت" ? "تقرت" : wilayaName,
    label: `${index + 1} - ${wilayaName === "توقرت" ? "تقرت" : wilayaName}`,
  })
);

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

type DahabOfferId = "single" | "pack";

export default function DahabLanding({ product }: { product?: Product }) {
  const activeProduct = product ?? getProduct("lentilles-dahab");
  const productId = activeProduct?.id || "p-015";
  const singlePrice = Number(activeProduct?.price) || 2000;
  const oldPrice = Number(activeProduct?.oldPrice) || 2900;
  const packPrice = Number(activeProduct?.packPrice) || 4000;
  const productTitle = activeProduct?.name || "Lentilles Dahab Original";
  const arTitle = activeProduct?.arName || "عدسات دهب الأصلية";
  const heroImage = activeProduct?.image || "/images/dahab/hero-dahab.jpg";

  const shadeOptions = useMemo<DahabShadeVariant[]>(() => {
    const metaMap = new Map(DAHAB_SHADES.map(s => [s.value, s]));
    if (activeProduct?.variantImages && activeProduct.variantImages.length > 0) {
      const activeVariants = activeProduct.variantImages.filter(v => !v.disabled);
      if (activeVariants.length > 0) {
        return activeVariants.map(v => {
        const match = metaMap.get(v.name);
        return {
          value: v.name,
          arLabel: match?.arLabel || v.name,
          descAr: match?.descAr || "لون طبيعي من تشكيلة دهب الأصلية",
          hex: match?.hex || "#d4af37",
          image: v.image || match?.image || heroImage,
        };
      });
      }
    }
    return DAHAB_SHADES.map(s => ({ ...s }));
  }, [activeProduct?.variantImages, heroImage]);

  const [selectedColor, setSelectedColor] = useState<string>("Hazel 2");
  const [packColor2, setPackColor2] = useState<string>("Solitaire");
  const [packColor3, setPackColor3] = useState<string>("Green 5");
  const [offerId, setOfferId] = useState<DahabOfferId>("single");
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
    colorLabel: string;
    offerLabel: string;
    wilaya: string;
    commune: string;
    delivery: "home" | "office";
  } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const formCardRef = useRef<HTMLElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const checkoutStartedRef = useRef(false);

  const activeShade = shadeOptions.find(s => s.value === selectedColor) ?? shadeOptions[0];
  const orderQuantity = offerId === "pack" ? 2 : 1;
  const subtotal = offerId === "pack" ? packPrice : singlePrice;
  const activeColorSummary =
    offerId === "pack"
      ? `${selectedColor} + ${packColor2} + ${packColor3}`
      : selectedColor;
  const activeOfferLabel =
    offerId === "pack" ? "عرض 2 + 1 مجاناً (3 أزواج)" : "زوج واحد (علبة مجانية)";

  const communes = useMemo(() => getCommunesForWilaya(wilaya), [wilaya]);
  const resolvedCommune = communeChoice === "__o" ? customCommune.trim() : communeChoice.trim();

  const orderNote = useMemo(() => {
    return `${activeOfferLabel} | الألوان: ${activeColorSummary}`;
  }, [activeOfferLabel, activeColorSummary]);

  const ratesQuery = useStoreShippingRates();

  const homeShippingFee = useMemo(() => {
    if (!wilaya) return 0;
    return shippingFeeFor(ratesQuery.data?.rates, wilaya, "home", [productId]);
  }, [ratesQuery.data?.rates, wilaya, productId]);

  const officeShippingFee = useMemo(() => {
    if (!wilaya) return 0;
    return shippingFeeFor(ratesQuery.data?.rates, wilaya, "office", [productId]);
  }, [ratesQuery.data?.rates, wilaya, productId]);

  const activeShippingFee = delivery === "office" ? officeShippingFee : homeShippingFee;
  const estimatedTotal = subtotal + activeShippingFee;

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [
      {
        productId,
        quantity: orderQuantity,
        color: activeColorSummary,
        size: offerId === "pack" ? "3 أزواج (2+1 مجاناً)" : "Standard",
      },
    ],
    watchKey: `${offerId}|${activeColorSummary}|${customer}|${phone}|${wilaya}|${resolvedCommune}|${delivery}`,
  });

  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${arTitle} (DAHAB) | Miss Sensuelle`;
    document.body.classList.add("dh-experience");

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
      value: singlePrice,
      currency: "DZD",
      source_page: "dahab-landing",
    });

    return () => {
      document.title = prevTitle;
      document.body.classList.remove("dh-experience");
    };
  }, [arTitle, productId, productTitle, singlePrice]);

  useEffect(() => {
    if (submittedOrder) {
      setHideSticky(true);
      return;
    }
    const target = formRef.current?.querySelector(".dh-submit");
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
      num_items: offerId === "pack" ? 3 : 1,
      source_page: "dahab-landing",
    });
  }

  function handleShadeSelect(shadeValue: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    setSelectedColor(shadeValue);
    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: `${productTitle} - ${shadeValue}`,
      value: subtotal,
      currency: "DZD",
      num_items: offerId === "pack" ? 3 : 1,
      color: shadeValue,
      source_page: "dahab-landing",
    });
  }

  function handleOfferSelect(nextOffer: DahabOfferId) {
    ensureInitiateCheckout();
    if (error) setError("");
    setOfferId(nextOffer);
    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: `${productTitle} - ${selectedColor}`,
      value: nextOffer === "pack" ? packPrice : singlePrice,
      currency: "DZD",
      num_items: nextOffer === "pack" ? 3 : 1,
      color: selectedColor,
      source_page: "dahab-landing",
    });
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
          product: `${productTitle} × ${offerId === "pack" ? 3 : 1}`,
          quantity: orderQuantity,
          total: finalTotal,
          color: activeColorSummary,
          size: offerId === "pack" ? "3 أزواج (2+1 مجاناً)" : "Standard",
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
      num_items: offerId === "pack" ? 3 : 1,
      phone: normalizedPhone,
      customer: trimmedName,
      color: activeColorSummary,
      wilaya,
      commune: resolvedCommune,
      source_page: "dahab-landing",
    });

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      colorLabel: activeColorSummary,
      offerLabel: activeOfferLabel,
      wilaya,
      commune: resolvedCommune,
      delivery,
    });
  }

  return (
    <div className="dh-page" dir="rtl" lang="ar">
      <div className="dh-app">
        <header className="dh-top">
          <div className="dh-logo" aria-hidden="true">MS</div>
          <div className="dh-brand">
            <h1>عدسات دهب الأصلية · DAHAB</h1>
            <small>Miss Sensuelle · 8 ألوان طبيعية</small>
          </div>
          <span className="dh-top-price" dir="ltr">{formatPrice(singlePrice)}</span>
          <button
            type="button"
            className="dh-ib"
            aria-label="الطلب"
            onClick={() => scrollToOrder(true)}
          >
            🛒
            <span className="dh-bdg">{offerId === "pack" ? 3 : 1}</span>
          </button>
        </header>

        <div className="dh-hero">
          <img
            src={heroImage}
            alt="عدسات دهب الأصلية من ميس سنسويل"
            fetchPriority="high"
            decoding="async"
          />
          <div className="dh-hero-overlay">
            <span className="dh-hero-pill">✨ عدسات دهب الأصلية · ضمان 12 شهر</span>
            <h2 className="dh-hero-title">نظرة ساحرة وطبيعية 100% — DAHAB</h2>
            <p className="dh-hero-sub">ألوان طبيعية لا تسبب حساسية + علبة حفظ مجانية مع كل طلب</p>
            <div className="dh-hero-offer-bar">
              <div className="dh-hero-price-box">
                <b dir="ltr">{formatPrice(singlePrice)}</b>
                {oldPrice > singlePrice && <s dir="ltr">{formatPrice(oldPrice)}</s>}
              </div>
              <span className="dh-hero-save">🔥 تشري 2 تدي 1 مجاناً = 4 000 DA</span>
            </div>
            <button type="button" className="dh-cta" onClick={() => scrollToOrder(true)}>
              اختاري لونك واطلبي الآن 🛒
            </button>
          </div>
        </div>

        <section className="dh-card" id="dahab-variants" aria-label="اختاري لون العدسة">
          <div className="dh-ch">
            <h2>اختاري اللون المناسب لك</h2>
            <span>8 ألوان متوفرة</span>
          </div>

          <div className="dh-spotlight">
            <div className="dh-spotlight-img">
              <img src={activeShade.image} alt={activeShade.value} />
            </div>
            <div className="dh-spotlight-info">
              <span className="dh-spotlight-badge">✓ اللون المختار</span>
              <h3>
                {activeShade.value} · <small style={{ fontWeight: 700, opacity: 0.9 }}>{activeShade.arLabel}</small>
              </h3>
              <p>{activeShade.descAr}</p>
            </div>
          </div>

          <div className="dh-vg">
            {shadeOptions.map(s => {
              const checked = selectedColor === s.value;
              return (
                <button
                  key={s.value}
                  type="button"
                  aria-pressed={checked}
                  className={`dh-v${checked ? " on" : ""}`}
                  onClick={() => handleShadeSelect(s.value)}
                >
                  <div className="dh-ph">
                    <img src={s.image} alt={s.value} loading="eager" decoding="async" />
                    {checked && <span className="dh-check-badge" aria-hidden="true">✓</span>}
                  </div>
                  <b>
                    <i className="dh-dt" style={{ background: s.hex }} />
                    {s.value}
                  </b>
                  <small>{s.arLabel}</small>
                </button>
              );
            })}
          </div>
        </section>

        <section className="dh-card" aria-label="مواصفات عدسات دهب">
          <div className="dh-specs">
            <div className="dh-spec-item">
              <b dir="ltr">DIA: 14.2 mm</b>
              <small>قطر مريح يعطي وسعاً طبيعياً</small>
            </div>
            <div className="dh-spec-item">
              <b dir="ltr">BC: 8.4 mm</b>
              <small>انحناء مثالي لثبات مريح</small>
            </div>
            <div className="dh-spec-item">
              <b dir="ltr">WATER: 38%</b>
              <small>ترطيب طوال اليوم بدون جفاف</small>
            </div>
            <div className="dh-spec-item">
              <b>ضمان 12 شهر</b>
              <small>استعمال مريح وآمن على العين</small>
            </div>
          </div>

          <div className="dh-tg">
            <div>
              <em aria-hidden="true">👁️</em>
              ألوان طبيعية
            </div>
            <div>
              <em aria-hidden="true">💧</em>
              لا تسبب حساسية
            </div>
            <div>
              <em aria-hidden="true">🎁</em>
              علبة حفظ مجانية
            </div>
          </div>
        </section>

        <section className="dh-card dh-form-card" id="dahab-order-form" ref={formCardRef} aria-label="استمارة الطلب">
          {submittedOrder ? (
            <div className="dh-ok" role="status">
              <div className="dh-ok-ico" aria-hidden="true">✓</div>
              <h3>شكراً لك! تم استلام طلبك بنجاح</h3>
              <p>سنتصل بك قريباً لتأكيد الطلب وتجهيزه.</p>
              <div className="dh-ok-ticket">
                <div><strong>رقم الطلب:</strong> {submittedOrder.orderNumber}</div>
                <div><strong>العرض:</strong> {submittedOrder.offerLabel}</div>
                <div><strong>الألوان المختارة:</strong> {submittedOrder.colorLabel}</div>
                <div><strong>الولاية والبلدية:</strong> {submittedOrder.wilaya} — {submittedOrder.commune}</div>
                <div><strong>التوصيل:</strong> {submittedOrder.delivery === "office" ? "مكتب التوصيل (Stopdesk)" : "توصيل للمنزل"}</div>
                <div><strong>المجموع الكلي:</strong> <b dir="ltr">{formatPrice(submittedOrder.total)}</b></div>
              </div>
              <button
                type="button"
                className="dh-cta"
                onClick={() => {
                  setSubmittedOrder(null);
                  setError("");
                }}
              >
                طلب عدسة إضافية 🛒
              </button>
            </div>
          ) : (
            <form ref={formRef} onSubmit={handleSubmit} noValidate>
              <div className="dh-form-head">
                <h2>🛒 استمارة الطلب السريع</h2>
                <span dir="ltr">{formatPrice(subtotal)}</span>
              </div>

              <div className="dh-offers" role="radiogroup" aria-label="اختاري العرض">
                <button
                  type="button"
                  role="radio"
                  aria-checked={offerId === "single"}
                  className={`dh-offer-opt${offerId === "single" ? " on" : ""}`}
                  onClick={() => handleOfferSelect("single")}
                >
                  <div>
                    <span className="dh-offer-opt-tag">عرض التوفير (-30%)</span>
                    <b>زوج واحد (علبة 1)</b>
                    <small>اللون المختار: {selectedColor} + علبة حفظ مجانية</small>
                  </div>
                  <div className="dh-offer-opt-price">
                    <strong dir="ltr">{formatPrice(singlePrice)}</strong>
                    {oldPrice > singlePrice && <s dir="ltr">{formatPrice(oldPrice)}</s>}
                  </div>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={offerId === "pack"}
                  className={`dh-offer-opt${offerId === "pack" ? " on" : ""}`}
                  onClick={() => handleOfferSelect("pack")}
                >
                  <div>
                    <span className="dh-offer-opt-tag">🔥 عرض ميس سنسويل: 2 + 1 مجاناً</span>
                    <b>تشري 2 وتدي 1 باطل (3 أزواج)</b>
                    <small>اختاري حتى 3 ألوان مختلفة بتكلفة 2 فقط!</small>
                  </div>
                  <div className="dh-offer-opt-price">
                    <strong dir="ltr">{formatPrice(packPrice)}</strong>
                    <s dir="ltr">{formatPrice(singlePrice * 3)}</s>
                  </div>
                </button>
              </div>

              {offerId === "pack" && (
                <div className="dh-mix-box">
                  <div className="dh-mix-title">
                    🎨 اختاري باقي ألوان عرض 2 + 1 مجاناً (اللون 1: <b>{selectedColor}</b>)
                  </div>
                  <div className="dh-mix-grid">
                    <div>
                      <label htmlFor="dh-color-2">اللون 2 (الثاني)</label>
                      <select
                        id="dh-color-2"
                        value={packColor2}
                        onChange={e => {
                          ensureInitiateCheckout();
                          setPackColor2(e.target.value);
                        }}
                      >
                        {shadeOptions.map(s => (
                          <option key={`c2-${s.value}`} value={s.value}>
                            {s.value}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="dh-color-3">اللون 3 (المجاني 🎁)</label>
                      <select
                        id="dh-color-3"
                        value={packColor3}
                        onChange={e => {
                          ensureInitiateCheckout();
                          setPackColor3(e.target.value);
                        }}
                      >
                        {shadeOptions.map(s => (
                          <option key={`c3-${s.value}`} value={s.value}>
                            {s.value}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <input type="hidden" name="commune" value={resolvedCommune} />
              <input type="hidden" name="address" value={resolvedCommune} />
              <input type="hidden" name="delivery" value={delivery} />
              <input type="hidden" name="note" value={orderNote} />

              <div className="dh-fl">
                <span className="dh-fl-ico" aria-hidden="true">
                  <User size={19} />
                </span>
                <input
                  ref={nameInputRef}
                  id="dh-customer"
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

              <div className="dh-fl">
                <span className="dh-fl-ico" aria-hidden="true">
                  <Phone size={19} />
                </span>
                <input
                  ref={phoneInputRef}
                  id="dh-phone"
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

              <div className="dh-fl">
                <span className="dh-fl-ico" aria-hidden="true">
                  <MapPin size={19} />
                </span>
                <select
                  id="dh-wilaya"
                  name="wilaya"
                  value={wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => handleWilayaChange(e.target.value)}
                >
                  <option value="">الولاية</option>
                  {DAHAB_WILAYAS.map(w => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="dh-fl">
                <span className="dh-fl-ico" aria-hidden="true">
                  <Home size={19} />
                </span>
                <select
                  id="dh-commune"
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
                <div className="dh-fl">
                  <span className="dh-fl-ico" aria-hidden="true">
                    <Home size={19} />
                  </span>
                  <input
                    id="dh-custom-commune"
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

              <div className="dh-delivery-grid" role="group" aria-label="طريقة التوصيل">
                <button
                  type="button"
                  className={`dh-del-btn${delivery === "home" ? " on" : ""}`}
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
                  className={`dh-del-btn${delivery === "office" ? " on" : ""}`}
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

              <div className="dh-summary-box">
                <div className="dh-sum-row">
                  <span>{activeOfferLabel}</span>
                  <strong dir="ltr">{formatPrice(subtotal)}</strong>
                </div>
                <div className="dh-sum-row">
                  <span>الألوان</span>
                  <strong>{activeColorSummary}</strong>
                </div>
                <div className="dh-sum-row">
                  <span>التوصيل</span>
                  <span>
                    {!wilaya ? "يُحسب بعد اختيار الولاية" : activeShippingFee === 0 ? "مجاني" : formatPrice(activeShippingFee)}
                  </span>
                </div>
                <div className="dh-sum-row total">
                  <span>المجموع الكلي</span>
                  <b dir="ltr">{formatPrice(estimatedTotal)}</b>
                </div>
              </div>

              {(error || checkout.draftError) ? (
                <div className="dh-err" role="alert">
                  {error || checkout.draftError}
                </div>
              ) : null}

              <CheckoutDraftNotice
                status={checkout.draftStatus}
                checked={checkout.consent}
                error={checkout.draftError}
                onChange={checkout.setConsent}
              />

              <button type="submit" className="dh-cta dh-submit" disabled={checkout.pending}>
                <ShoppingBag size={19} />
                <span>{checkout.pending ? "جاري إرسال الطلب..." : "تأكيد الطلب الآن 👆"}</span>
              </button>

              <p className="dh-note">💵 الدفع عند الاستلام · 🚚 التوصيل السريع لـ 58 ولاية</p>
            </form>
          )}
        </section>
      </div>

      {!submittedOrder && (
        <div className={`dh-bar${hideSticky ? " hidden" : ""}`}>
          <div className="dh-bs">
            <b>
              <span dir="ltr">{formatPrice(subtotal)}</span>
              {offerId === "single" && oldPrice > singlePrice && <s dir="ltr">{formatPrice(oldPrice)}</s>}
            </b>
            <small>اللون: {activeColorSummary}</small>
          </div>
          <button type="button" className="dh-cta" onClick={() => scrollToOrder(true)}>
            اطلبي الآن 🛒
          </button>
        </div>
      )}
    </div>
  );
}
