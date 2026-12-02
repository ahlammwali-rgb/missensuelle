import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Check, Home, MapPin, Phone, ShieldCheck, ShoppingBag, Sparkles, Store, Truck, User } from "lucide-react";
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
  const promoPrice = Number(activeProduct?.price) || 7600;
  const oldPrice = Number(activeProduct?.oldPrice) || 9000;
  const productTitle = activeProduct?.name || "Ensemble Sport Chic 1+1";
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

  const [selectedColors, setSelectedColors] = useState<string[]>([]);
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
    colors: string;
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

  const colorsSummary = useMemo(() => {
    if (selectedColors.length === 0) return "";
    if (selectedColors.length === 1) return `${selectedColors[0]} (×2 · 1 acheté = 1 offerte)`;
    return `${selectedColors[0]} + ${selectedColors[1]}`;
  }, [selectedColors]);

  const orderNote = useMemo(() => {
    const parts = ["العرض: 1 acheté = 1 offerte (قطعتان)"];
    if (colorsSummary) parts.push(`الألوان: ${colorsSummary}`);
    parts.push("المقاس: مقاس موحد لجميع الأجسام (Standard)");
    return parts.join(" | ");
  }, [colorsSummary]);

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
  const estimatedTotal = promoPrice + activeShippingFee;

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [
      {
        productId,
        quantity: 2,
        color: colorsSummary || `${colorOptions[0]?.value || "أسود"} (×2 · 1 acheté = 1 offerte)`,
        size: "Standard",
      },
    ],
    watchKey: `${colorsSummary}|${customer}|${phone}|${wilaya}|${resolvedCommune}|${delivery}`,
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
      value: promoPrice,
      currency: "DZD",
      source_page: "sport-landing",
    });

    return () => {
      document.title = prevTitle;
      document.body.classList.remove("sp-experience");
    };
  }, [arTitle, productId, productTitle, promoPrice]);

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
      num_items: 2,
      source_page: "sport-landing",
    });
  }

  function handleColorToggle(colorValue: string) {
    ensureInitiateCheckout();
    if (error) setError("");
    const exists = selectedColors.includes(colorValue);
    let nextColors: string[];
    if (exists) {
      nextColors = selectedColors.filter(c => c !== colorValue);
    } else if (selectedColors.length >= 2) {
      nextColors = [...selectedColors.slice(1), colorValue];
    } else {
      nextColors = [...selectedColors, colorValue];
    }
    setSelectedColors(nextColors);
    if (!exists) {
      trackPixelEvent("AddToCart", {
        content_type: "product",
        content_id: productId,
        content_ids: [productId],
        content_name: `${productTitle} - ${colorValue}`,
        value: promoPrice,
        currency: "DZD",
        num_items: 2,
        color: colorValue,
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

    if (selectedColors.length === 0) {
      setError("المرجو اختيار اللون أولاً");
      return;
    }

    const trimmedName = customer.trim();
    if (!trimmedName || !wilaya || !resolvedCommune) {
      setError("المرجو ملء جميع الخانات (الاسم، الولاية والبلدية)");
      return;
    }

    const normalizedPhone = normalizeDzPhone(phone);
    if (!isValidDzPhone(normalizedPhone)) {
      setError("رقم الهاتف غير صحيح (يجب أن يبدأ بـ 05 أو 06 أو 07)");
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
          product: `${productTitle} × 2`,
          quantity: 2,
          total: finalTotal,
          color: colorsSummary,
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
      num_items: 2,
      phone: normalizedPhone,
      customer: trimmedName,
      color: colorsSummary,
      wilaya,
      commune: resolvedCommune,
      source_page: "sport-landing",
    });

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      colors: colorsSummary,
      wilaya,
      commune: resolvedCommune,
      delivery,
    });
  }

  const savings = Math.max(0, oldPrice - promoPrice);

  return (
    <div className="sp-page" dir="rtl" lang="ar">
      <div className="sp-app">
        <header className="sp-top">
          <div className="sp-logo" aria-hidden="true">
            <Sparkles size={20} />
          </div>
          <div className="sp-brand">
            <h1>{arTitle}</h1>
            <small>بأناقة وراحة · 1 acheté = 1 offerte</small>
          </div>
          <span className="sp-top-price">{formatPrice(promoPrice)}</span>
          <button
            type="button"
            className="sp-ib"
            aria-label="الذهاب إلى استمارة الطلب"
            onClick={() => scrollToOrder(true)}
          >
            <ShoppingBag size={20} />
            {selectedColors.length > 0 && <span className="sp-bdg">{selectedColors.length}</span>}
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

        <section className="sp-price-banner" aria-label="عرض الترويج">
          <div className="sp-pb-info">
            <span className="sp-pb-tag">🔥 عرض خاص · 1 acheté = 1 offerte</span>
            <span className="sp-pb-sub">اشتري طقماً واحصلي على الثاني هدية مجاناً 🎁</span>
          </div>
          <div className="sp-pb-nums">
            <b>{formatPrice(promoPrice)}</b>
            <div className="sp-pb-nums-row">
              {oldPrice > promoPrice && <s>{formatPrice(oldPrice)}</s>}
              {savings > 0 && <span className="sp-save-pill">وفّري {formatPrice(savings)}</span>}
            </div>
          </div>
        </section>

        <section className="sp-card" aria-label="اختاري اللون">
          <div className="sp-ch">
            <h2>اختاري اللون (صور حقيقية)</h2>
            <span>{colorOptions.length} ألوان</span>
          </div>
          <div className="sp-vg">
            {colorOptions.map((c, idx) => {
              const selectedIdx = selectedColors.indexOf(c.value);
              const checked = selectedIdx > -1;
              return (
                <button
                  key={c.value}
                  type="button"
                  aria-pressed={checked}
                  className={`sp-v${checked ? " on" : ""}`}
                  onClick={() => handleColorToggle(c.value)}
                >
                  <div className="sp-ph">
                    <img
                      src={c.image}
                      alt={`${arTitle} - ${c.value}`}
                      loading="eager"
                      decoding="async"
                    />
                    {checked && (
                      <span className="sp-check-badge" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </div>
                  <b className="sp-v-label">
                    <i className="sp-dt" style={{ background: c.hex }} />
                    {c.value}
                  </b>
                  <span className="sp-v-slot">
                    {checked
                      ? selectedColors.length === 1
                        ? "قطعتان بنفس اللون 🎁"
                        : idx === 0 && selectedIdx === 0
                          ? "القطعة 1 ✓"
                          : "القطعة 2 🎁"
                      : "اضغطي للاختيار"}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="sp-hint">
            <span>
              {selectedColors.length === 0
                ? "اختاري لوناً واحداً (تحصلين على قطعتين) أو لونين معاً 🎁"
                : `اختيارك الحالي: ${colorsSummary}`}
            </span>
          </div>
        </section>

        <section className="sp-card" aria-label="مميزات العرض">
          <div className="sp-offer-box">
            <div className="sp-offer-ico">🔥</div>
            <div>
              <b>1 acheté = 1 offerte · {formatPrice(promoPrice)} فقط</b>
              <small>تحصلين على طقمين كاملين بنفس السعر بدلاً من {formatPrice(oldPrice)}</small>
            </div>
          </div>
          <div className="sp-stock-line">
            <div className="sp-stock-head">
              <span>الكمية المتوفرة في العرض</span>
              <b>متبقي 14 طقماً فقط</b>
            </div>
            <div className="sp-stock-track">
              <div className="sp-stock-fill" />
            </div>
          </div>
        </section>

        <section className="sp-card" aria-label="مميزات الطقم والخدمة">
          <div className="sp-tg">
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><Sparkles size={18} /></div>
              قماش ناعم ومريح
            </div>
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><Check size={18} /></div>
              مقاس لجميع الأجسام
            </div>
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><Truck size={18} /></div>
              توصيل 58 ولاية
            </div>
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><ShieldCheck size={18} /></div>
              الدفع عند الاستلام
            </div>
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><Phone size={18} /></div>
              تأكيد هاتفي مجاني
            </div>
            <div className="sp-tg-item">
              <div className="sp-tg-ico"><ShoppingBag size={18} /></div>
              قطعة + الثانية هدية
            </div>
          </div>
        </section>

        <section className="sp-card" aria-label="آراء زبوناتنا">
          <div className="sp-ch">
            <h2>آراء زبوناتنا ⭐ 4.9/5</h2>
            <span>طلبات موثقة</span>
          </div>
          <div className="sp-reviews">
            <div className="sp-rev">
              <div className="sp-rev-top">
                <b>نسرين · الجزائر العاصمة</b>
                <span className="sp-rev-stars">★★★★★</span>
              </div>
              <p>القماش بزاف طري واللبسة تجي شابة بزاف، ديت الأسود والبوردو في زوج العرض هايل!</p>
            </div>
            <div className="sp-rev">
              <div className="sp-rev-top">
                <b>مريم · وهران</b>
                <span className="sp-rev-stars">★★★★★</span>
              </div>
              <p>وصلني في يومين للدار، التاي مضبوط ويريح بزاف فالخرجة ولا للدار. يعطيكم الصحة.</p>
            </div>
            <div className="sp-rev">
              <div className="sp-rev-top">
                <b>أمينة · قسنطينة</b>
                <span className="sp-rev-stars">★★★★★</span>
              </div>
              <p>أحسن عرض شفتو 7600 للزوج يعني الواحد يطيح رخيص بزاف مقارنة بالكاليتي.</p>
            </div>
          </div>
        </section>

        <section className="sp-form-card" id="sport-order-form" ref={formCardRef} aria-label="استمارة الطلب">
          {submittedOrder ? (
            <div className="sp-ok">
              <div className="sp-ok-ico">✓</div>
              <h3>شكراً لك! تم استلام طلبك بنجاح</h3>
              <p>سيتصل بك فريق التأكيد خلال دقائق لتأكيد الطلب وإرساله إلى ولايتك.</p>
              <div className="sp-ok-ticket">
                <div><strong>رقم الطلب:</strong> {submittedOrder.orderNumber}</div>
                <div><strong>العرض:</strong> {arTitle} (1 acheté = 1 offerte)</div>
                <div><strong>الألوان المختارة:</strong> {submittedOrder.colors}</div>
                <div><strong>الولاية والبلدية:</strong> {submittedOrder.wilaya} - {submittedOrder.commune}</div>
                <div><strong>نوع التوصيل:</strong> {submittedOrder.delivery === "office" ? "مكتب التوصيل (Stopdesk)" : "توصيل إلى المنزل"}</div>
                <div><strong>المجموع الكلي:</strong> {formatPrice(submittedOrder.total)}</div>
              </div>
            </div>
          ) : (
            <form ref={formRef} onSubmit={handleSubmit} noValidate>
              <div className="sp-form-title">
                <ShoppingBag size={20} />
                <span>أكملي الطلب الآن — عرض 1+1 هدية</span>
              </div>

              <div className="sp-mini-variants" role="group" aria-label="اختاري الألوان في الاستمارة">
                {colorOptions.map(c => {
                  const checked = selectedColors.includes(c.value);
                  return (
                    <button
                      key={`form-${c.value}`}
                      type="button"
                      aria-pressed={checked}
                      className={`sp-mv${checked ? " on" : ""}`}
                      onClick={() => handleColorToggle(c.value)}
                    >
                      <span className="sp-mv-thumb">
                        <img src={c.image} alt={c.value} loading="eager" decoding="async" />
                      </span>
                      <span className="sp-mv-meta">
                        <b>
                          <i className="sp-dt" style={{ background: c.hex, width: 12, height: 12 }} />
                          {c.value}
                        </b>
                        <small>{checked ? "مختار ✓" : "اختاري"}</small>
                      </span>
                      <span className="sp-mv-check" aria-hidden="true">✓</span>
                    </button>
                  );
                })}
              </div>

              <div className="sp-sel-summary">
                {selectedColors.length > 0
                  ? `✓ اللون المختار: ${colorsSummary}`
                  : "يرجى الضغط على لون أو لونين أعلاه ☝️"}
              </div>

              <div className="sp-size-pill">
                <b>المقاس: مقاس موحد يناسب جميع الأجسام</b>
                <span>Standard</span>
              </div>

              <input type="hidden" name="commune" value={resolvedCommune} />
              <input type="hidden" name="address" value={resolvedCommune} />
              <input type="hidden" name="delivery" value={delivery} />
              <input type="hidden" name="note" value={orderNote} />

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><User size={19} /></span>
                <input
                  ref={nameInputRef}
                  id="sp-customer"
                  name="customer"
                  autoComplete="name"
                  placeholder="الاسم واللقب الكامل"
                  value={customer}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => {
                    setCustomer(e.target.value);
                    if (error) setError("");
                  }}
                />
              </div>

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><Phone size={19} /></span>
                <input
                  ref={phoneInputRef}
                  id="sp-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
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

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><MapPin size={19} /></span>
                <select
                  id="sp-wilaya"
                  name="wilaya"
                  value={wilaya}
                  onFocus={ensureInitiateCheckout}
                  onChange={e => handleWilayaChange(e.target.value)}
                >
                  <option value="">اختر الولاية (58 ولاية)</option>
                  {SPORT_WILAYAS.map(w => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sp-fl">
                <span className="sp-fl-ico" aria-hidden="true"><Home size={19} /></span>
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
                  <option value="">{wilaya ? "اختر البلدية" : "اختر الولاية أولاً"}</option>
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
                  <span className="sp-fl-ico" aria-hidden="true"><Home size={19} /></span>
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
                  <b>🏢 مكتب التوصيل (Stopdesk)</b>
                  <small>
                    {!wilaya ? "حسب الولاية" : officeShippingFee === 0 ? "مجاني" : formatPrice(officeShippingFee)}
                  </small>
                </button>
              </div>

              <div className="sp-summary-box">
                <div className="sp-sum-row">
                  <span>عرض 1 acheté = 1 offerte (قطعتان)</span>
                  <span>
                    <del style={{ marginLeft: 6, opacity: 0.6 }}>{formatPrice(oldPrice)}</del>
                    <strong style={{ color: "#2a0a12" }}>{formatPrice(promoPrice)}</strong>
                  </span>
                </div>
                <div className="sp-sum-row">
                  <span>التوصيل ({delivery === "office" ? "مكتب التوصيل" : "للمنزل"})</span>
                  <span>
                    {!wilaya ? "يُحسب بعد اختيار الولاية" : activeShippingFee === 0 ? "مجاني" : formatPrice(activeShippingFee)}
                  </span>
                </div>
                <div className="sp-sum-row total">
                  <span>المجموع الكلي عند الاستلام</span>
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
                <span>
                  {checkout.pending
                    ? "جاري تسجيل الطلب..."
                    : `تأكيد الطلب الآن · ${formatPrice(estimatedTotal)}`}
                </span>
              </button>

              <p className="sp-note">💵 الدفع نقداً عند الاستلام · 🚚 شحن سريع لـ 58 ولاية</p>
            </form>
          )}
        </section>
      </div>

      {!submittedOrder && (
        <div className={`sp-bar${hideSticky ? " hidden" : ""}`}>
          <div className="sp-bs">
            <b>
              <span>{formatPrice(promoPrice)}</span>
              {oldPrice > promoPrice && <s>{formatPrice(oldPrice)}</s>}
            </b>
            <small>
              {selectedColors.length > 0
                ? `🔥 ${colorsSummary}`
                : "🔥 عرض 1 acheté = 1 offerte · اختاري اللون"}
            </small>
          </div>
          <button type="button" className="sp-cta" onClick={() => scrollToOrder(true)}>
            <Store size={18} />
            <span>اطلبي الآن</span>
          </button>
        </div>
      )}
    </div>
  );
}
