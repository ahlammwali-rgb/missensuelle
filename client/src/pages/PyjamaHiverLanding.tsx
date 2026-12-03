import React, { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Home, MapPin, Phone, ShoppingBag, User } from "lucide-react";
import { abayaCommunesByWilaya, abayaWilayas } from "@/lib/abaya-communes";
import { loadRealOrders, saveRealOrders } from "@/lib/admin-orders";
import { getProduct, type Product } from "@/lib/store-data";
import { identifyMetaUser, identifyTikTokUser, initializePixels, trackPixelEvent } from "@/lib/tracking";
import { trpc } from "@/lib/trpc";
import { useCheckoutDraft } from "@/components/useCheckoutDraft";
import { CheckoutDraftNotice } from "@/components/CheckoutDraftNotice";
import { shippingFeeFor } from "@shared/shipping";
import "./pyjama-hiver-template.css";

export const PYJAMA_HIVER_WILAYAS: ReadonlyArray<{ value: string; label: string }> = abayaWilayas.map(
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

function formatNumber(value: number): string {
  return new Intl.NumberFormat("fr-DZ").format(Math.max(0, Math.round(value)));
}

function formatPrice(value: number): string {
  return `${formatNumber(value)} DA`;
}

export default function PyjamaHiverLanding({ product }: { product?: Product }) {
  const activeProduct = product ?? getProduct("pyjama-hiver-3-pieces");
  const productId = activeProduct?.id || "p-014";
  const unitPrice = Number(activeProduct?.price) || 4600;
  const oldPrice = Number(activeProduct?.oldPrice) || 5500;
  const productTitle = activeProduct?.name || "Pyjama Hiver 3 Pièces";
  const arTitle = activeProduct?.arName || "طقم بيجامة شتوي";
  const defaultColor = activeProduct?.colors?.[0] || "أبيض كريمي";
  const heroImage = activeProduct?.image || "/images/pyjama-hiver/hero.jpg";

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
    quantity: number;
    wilaya: string;
    commune: string;
    delivery: "home" | "office";
  } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const formSectionRef = useRef<HTMLElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const checkoutStartedRef = useRef(false);

  const communes = useMemo(() => getCommunesForWilaya(wilaya), [wilaya]);
  const resolvedCommune = communeChoice === "__o" ? customCommune.trim() : communeChoice.trim();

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
  const oldSubtotal = oldPrice * quantity;
  const totalSavings = Math.max(0, oldSubtotal - subtotal);
  const estimatedTotal = subtotal + activeShippingFee;

  const orderNote = useMemo(() => {
    return `طقم 3 قطع + 🎁 هدية مفاجئة | اللون: ${defaultColor} | الكمية: ${quantity}`;
  }, [defaultColor, quantity]);

  const checkout = useCheckoutDraft({
    formRef,
    source: "product",
    getItems: () => [
      {
        productId,
        quantity,
        color: defaultColor,
        size: "Standard",
      },
    ],
    watchKey: `${quantity}|${customer}|${phone}|${wilaya}|${resolvedCommune}|${delivery}`,
  });

  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${arTitle} - Fashion Home | Miss Sensuelle`;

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
      source_page: "pyjama-hiver-landing",
    });

    return () => {
      document.title = prevTitle;
    };
  }, [arTitle, productId, productTitle, unitPrice]);

  useEffect(() => {
    if (submittedOrder) {
      setHideSticky(true);
      return;
    }
    const target = formSectionRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      entries => {
        setHideSticky(entries.some(entry => entry.isIntersecting));
      },
      { threshold: 0.15 }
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
      source_page: "pyjama-hiver-landing",
    });
  }

  function handleQuantityChange(nextQty: number) {
    ensureInitiateCheckout();
    const clamped = Math.max(1, Math.min(10, nextQty));
    setQuantity(clamped);
    trackPixelEvent("AddToCart", {
      content_type: "product",
      content_id: productId,
      content_ids: [productId],
      content_name: productTitle,
      value: unitPrice * clamped,
      currency: "DZD",
      num_items: clamped,
      color: defaultColor,
      source_page: "pyjama-hiver-landing",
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
    formSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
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
          product: `${productTitle} × ${quantity}`,
          quantity,
          total: finalTotal,
          color: defaultColor,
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
      color: defaultColor,
      wilaya,
      commune: resolvedCommune,
      source_page: "pyjama-hiver-landing",
    });

    setSubmittedOrder({
      orderNumber: result.orderNumber,
      total: finalTotal,
      quantity,
      wilaya,
      commune: resolvedCommune,
      delivery,
    });
  }

  return (
    <div className="fh-page" dir="rtl" lang="ar">
      <div className="fh-app">
        <header className="fh-top">
          <div className="fh-logo" aria-hidden="true">👑</div>
          <div className="fh-brand">
            <h1>Fashion Home</h1>
            <small>Confort &amp; Élégance</small>
          </div>
          <div className="fh-sp" />
          <span className="fh-top-price" dir="ltr">{formatPrice(unitPrice)}</span>
          <button
            type="button"
            className="fh-ib"
            aria-label="الطلب"
            onClick={() => scrollToOrder(true)}
          >
            🛒
            <span className="fh-bdg">{quantity}</span>
          </button>
        </header>

        <div className="fh-hero">
          <img
            src={heroImage}
            alt="طقم بيجامة شتوي 3 قطع - Fashion Home"
            width={820}
            height={1457}
            fetchPriority="high"
            decoding="async"
          />
          <button
            type="button"
            className="fh-hot"
            aria-label="اطلبي الآن"
            onClick={() => scrollToOrder(true)}
          />
        </div>

        <section className="fh-sec" id="fh-order-form" ref={formSectionRef}>
          {submittedOrder ? (
            <div className="fh-ok" role="status">
              <div className="fh-ok-ic" aria-hidden="true">✓</div>
              <b className="fh-ok-title">شكراً لك! تم استلام طلبك بنجاح</b>
              <div className="fh-ok-num">رقم الطلب: {submittedOrder.orderNumber}</div>
              <p style={{ margin: "4px 0 12px", fontWeight: 700, color: "#4a0a28" }}>
                طقم بيجامة شتوي 3 قطع × {submittedOrder.quantity} + 🎁 هدية مفاجئة
                <br />
                {submittedOrder.wilaya} — {submittedOrder.commune} (
                {submittedOrder.delivery === "office" ? "مكتب التوصيل" : "توصيل للمنزل"})
                <br />
                المجموع الكلي: <b dir="ltr">{formatPrice(submittedOrder.total)}</b>
              </p>
              <span style={{ display: "block", color: "#9a4a68", fontWeight: 700, marginBottom: 14 }}>
                سنتصل بك قريباً لتأكيد الطلب.
              </span>
              <button
                type="button"
                className="fh-cta fh-sub"
                onClick={() => {
                  setSubmittedOrder(null);
                  setError("");
                }}
              >
                طلب قطعة إضافية 🛒
              </button>
            </div>
          ) : (
            <div id="fh-fw">
              <span className="fh-bn">🛒 إستمارة الطلب</span>

              <div className="fh-pbw">
                {totalSavings > 0 && (
                  <span className="fh-sv">
                    وفري
                    <b dir="ltr">{formatPrice(totalSavings)}</b>
                  </span>
                )}
                <span className="fh-spk fh-s1" aria-hidden="true">✨</span>
                <span className="fh-spk fh-s2" aria-hidden="true">✨</span>
                <div className="fh-pb">
                  <div className="fh-gold" dir="ltr">
                    {formatNumber(subtotal)} <small>DA</small>
                  </div>
                  {oldSubtotal > subtotal && (
                    <div className="fh-old" dir="ltr">
                      {formatPrice(oldSubtotal)}
                    </div>
                  )}
                  <div className="fh-pnote">طقم 3 قطع + 🎁 هدية مفاجئة</div>
                </div>
              </div>

              <form ref={formRef} onSubmit={handleSubmit} noValidate>
                <input type="hidden" name="commune" value={resolvedCommune} />
                <input type="hidden" name="address" value={resolvedCommune} />
                <input type="hidden" name="delivery" value={delivery} />
                <input type="hidden" name="note" value={orderNote} />

                <div className="fh-opt-card">
                  <div className="fh-opt-meta">
                    <b>طقم 3 قطع ({defaultColor})</b>
                    <span>روب + بيجامة + بنطال · مقاس مريح</span>
                  </div>
                  <div className="fh-qty-ctrl" aria-label="تحديد الكمية">
                    <button
                      type="button"
                      className="fh-qty-btn"
                      aria-label="إنقاص الكمية"
                      disabled={quantity <= 1}
                      onClick={() => handleQuantityChange(quantity - 1)}
                    >
                      −
                    </button>
                    <span className="fh-qty-val">{quantity}</span>
                    <button
                      type="button"
                      className="fh-qty-btn"
                      aria-label="زيادة الكمية"
                      disabled={quantity >= 10}
                      onClick={() => handleQuantityChange(quantity + 1)}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="fh-fl">
                  <span className="fh-fl-ico" aria-hidden="true">
                    <User size={20} />
                  </span>
                  <input
                    ref={nameInputRef}
                    id="fh-customer"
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

                <div className="fh-fl">
                  <span className="fh-fl-ico" aria-hidden="true">
                    <Phone size={20} />
                  </span>
                  <input
                    ref={phoneInputRef}
                    id="fh-phone"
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

                <div className="fh-fl">
                  <span className="fh-fl-ico" aria-hidden="true">
                    <MapPin size={20} />
                  </span>
                  <select
                    id="fh-wilaya"
                    name="wilaya"
                    value={wilaya}
                    onFocus={ensureInitiateCheckout}
                    onChange={e => handleWilayaChange(e.target.value)}
                  >
                    <option value="">الولاية</option>
                    {PYJAMA_HIVER_WILAYAS.map(w => (
                      <option key={w.value} value={w.value}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="fh-fl">
                  <span className="fh-fl-ico" aria-hidden="true">
                    <Home size={20} />
                  </span>
                  <select
                    id="fh-commune"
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
                  <div className="fh-fl">
                    <span className="fh-fl-ico" aria-hidden="true">
                      <Home size={20} />
                    </span>
                    <input
                      id="fh-custom-commune"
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

                <div className="fh-del-grid" role="group" aria-label="طريقة التوصيل">
                  <button
                    type="button"
                    className={`fh-del-btn${delivery === "home" ? " on" : ""}`}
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
                    className={`fh-del-btn${delivery === "office" ? " on" : ""}`}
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

                <div className="fh-sum-box">
                  <div className="fh-sum-row">
                    <span>{arTitle} (× {quantity})</span>
                    <span>
                      {oldSubtotal > subtotal && (
                        <del style={{ marginLeft: 6, opacity: 0.55 }} dir="ltr">
                          {formatPrice(oldSubtotal)}
                        </del>
                      )}
                      <strong dir="ltr">{formatPrice(subtotal)}</strong>
                    </span>
                  </div>
                  <div className="fh-sum-row">
                    <span>التوصيل</span>
                    <span>
                      {!wilaya ? "يُحسب بعد اختيار الولاية" : activeShippingFee === 0 ? "مجاني" : formatPrice(activeShippingFee)}
                    </span>
                  </div>
                  <div className="fh-sum-row total">
                    <span>المجموع الكلي</span>
                    <b dir="ltr">{formatPrice(estimatedTotal)}</b>
                  </div>
                </div>

                {(error || checkout.draftError) ? (
                  <div className="fh-err" role="alert">
                    {error || checkout.draftError}
                  </div>
                ) : null}

                <CheckoutDraftNotice
                  status={checkout.draftStatus}
                  checked={checkout.consent}
                  error={checkout.draftError}
                  onChange={checkout.setConsent}
                />

                <button className="fh-cta fh-sub" type="submit" disabled={checkout.pending}>
                  <ShoppingBag size={20} />
                  <span>{checkout.pending ? "جاري إرسال الطلب..." : "🛒 تأكيد الطلب 👆"}</span>
                </button>

                <p className="fh-note">💵 الدفع عند الاستلام · 🚚 التوصيل لـ 58 ولاية</p>
              </form>
            </div>
          )}
        </section>

        {/* Fashion Home Rich Details Showcase */}
        <section className="fh-sec" aria-label="تفاصيل الطقم">
          <div className="fh-crown">
            <i aria-hidden="true">👑</i>
            <span className="fh-bn">
              <span className="fh-gold">3 قطع</span>
            </span>
          </div>

          <ul className="fh-pl">
            <li>روب مريح ودافئ</li>
            <li>بيجامة ناعمة بتصميم أنيق</li>
            <li>بنطال مريح برباط عملي</li>
          </ul>

          <div className="fh-row">
            <div className="fh-row-tx">روب مريح ودافئ بتفاصيل فاخرة وجيوب عملية</div>
            <div className="fh-row-im">
              <img src="/images/pyjama-hiver/q0.jpg" alt="روب مريح ودافئ" loading="lazy" />
            </div>
          </div>

          <div className="fh-row r2">
            <div className="fh-row-tx">بيجامة ناعمة بتصميم أنيق ولمسة أنثوية</div>
            <div className="fh-row-im">
              <img src="/images/pyjama-hiver/q1.jpg" alt="بيجامة ناعمة بتصميم أنيق" loading="lazy" />
            </div>
          </div>

          <div className="fh-row">
            <div className="fh-row-tx">بنطال مريح برباط عملي يناسب حركتك في البيت</div>
            <div className="fh-row-im">
              <img src="/images/pyjama-hiver/q2.jpg" alt="بنطال مريح برباط عملي" loading="lazy" />
            </div>
          </div>

          <div className="fh-why">
            <img src="/images/pyjama-hiver/q3.jpg" alt="نسيج قطني ناعم" loading="lazy" />
            <div className="fh-cap">
              <b>نسيج قطني ناعم ودافئ</b>
              <span>خفيفة ومريحة · تحافظ على الدفء · جودة عالية</span>
            </div>
          </div>

          <div className="fh-gift">
            <i aria-hidden="true">🎁</i>
            <span>هدية مفاجئة مع كل طلب</span>
          </div>

          <div className="fh-trs">
            <div>
              <em aria-hidden="true">💵</em>
              الدفع عند الاستلام
            </div>
            <div>
              <em aria-hidden="true">🚚</em>
              توصيل لـ 58 ولاية
            </div>
            <div>
              <em aria-hidden="true">🎁</em>
              هدية مع كل طلب
            </div>
          </div>

          <ul className="fh-tl">
            <li>
              <i>1</i>
              <div>
                <b>املئي استمارة الطلب</b>
                <span>الاسم، رقم الهاتف والولاية فقط في أقل من دقيقة</span>
              </div>
            </li>
            <li>
              <i>2</i>
              <div>
                <b>تأكيد هاتفي سريع</b>
                <span>سنتصل بك لتأكيد المقاس والعنوان قبل الشحن</span>
              </div>
            </li>
            <li>
              <i>3</i>
              <div>
                <b>استلمي طقمك والهدية</b>
                <span>توصيل لباب البيت أو مكتب التوصيل والدفع عند الاستلام</span>
              </div>
            </li>
          </ul>

          <div className="fh-fin">
            <div className="fh-cr" aria-hidden="true">👑</div>
            <h2>طقم بيجامة شتوي</h2>
            <p>Fashion Home — راحة وأناقة في بيتك (3 قطع + هدية)</p>
            <div className="fh-gold" dir="ltr">
              {formatNumber(unitPrice)} <small>DA</small>
            </div>
            {oldPrice > unitPrice && (
              <div className="fh-old" dir="ltr">
                {formatPrice(oldPrice)}
              </div>
            )}
            <button type="button" className="fh-cta" onClick={() => scrollToOrder(true)}>
              🛒 اطلبي الآن واستفيدي من العرض
            </button>
          </div>

          <p className="fh-ft2">Fashion Home · Miss Sensuelle Algérie</p>
        </section>
      </div>

      {!submittedOrder && (
        <div className={`fh-bar${hideSticky ? " hide" : ""}`}>
          <div className="fh-bs">
            <b>
              <span dir="ltr">{formatPrice(subtotal)}</span>{" "}
              {oldSubtotal > subtotal && <s dir="ltr">{formatPrice(oldSubtotal)}</s>}
            </b>
            <small>🎁 هدية مفاجئة مع كل طلب</small>
          </div>
          <button type="button" className="fh-cta" onClick={() => scrollToOrder(true)}>
            🛒 اطلبي الآن
          </button>
        </div>
      )}
    </div>
  );
}
