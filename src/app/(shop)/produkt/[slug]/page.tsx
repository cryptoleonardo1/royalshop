import { Fragment, Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { AlertTriangle, ArrowUpRight, BatteryCharging, Check, Factory, FileText, Mail, Phone, ShieldCheck, Store, Truck, Undo2 } from "lucide-react";
import {
  getCategoryContext,
  getProduct,
  getProductSlugs,
  getShopSettings,
  type ProductDetail,
  type ShopSettings,
} from "@/lib/catalog";
import { BLADE_CATEGORY, isTestedBeforeDispatch } from "@/lib/accessories";
import { productArticle } from "@/lib/product-articles";
import { deliveryDays, formatDeliveryDate, formatSpecValue, PLATFORM_LABEL, workDaysText } from "@/lib/format";
import { DELIVERY_MAX_WORKDAYS, returnCostEstimate } from "@/lib/legal";
import { B2B_ONLY } from "@/lib/shop-mode";
import { formatEur, netFromGross } from "@/lib/money";
import { discountPct, referencePrice } from "@/lib/pricing";
import { estimateDelivery, rateFor, shippingPrice } from "@/lib/shipping";
import { Gallery } from "@/components/shop/gallery";
import { AccessoryPicker } from "@/components/shop/accessory-picker";
import { BuyBox } from "@/components/shop/buy-box";
import { ProductGrid } from "@/components/shop/product-card";
import css from "@/components/shop/shop.module.css";

export async function generateStaticParams() {
  const slugs = await getProductSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PageProps<"/produkt/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const p = await getProduct(slug);
  if (!p) return { title: "Produkt nenájdený" };
  return {
    title: p.seoTitle ?? p.name,
    description: p.seoDescription ?? p.shortDescription ?? undefined,
    openGraph: p.image ? { images: [{ url: p.image.path }] } : undefined,
  };
}

// Descriptions are stored as light markdown: blank-line paragraphs and **bold**.
function RichText({ text }: { text: string }) {
  return text
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para, i) => {
      const lines = para.split(/\n/);
      // a paragraph of "- " lines is a bullet list (feature lists imported from supplier catalogues)
      if (lines.every((l) => l.startsWith("- "))) {
        return (
          <ul key={i}>
            {lines.map((l, j) => (
              <li key={j}>{l.slice(2)}</li>
            ))}
          </ul>
        );
      }
      return (
        <p key={i}>
          {para
            .split(/(\*\*[^*]+\*\*)/g)
            .map((part, j): ReactNode =>
              part.startsWith("**") && part.endsWith("**") ? (
                <strong key={j}>{part.slice(2, -2)}</strong>
              ) : (
                <Fragment key={j}>{part}</Fragment>
              ),
            )}
        </p>
      );
    });
}

// Depends on today's date, so it renders per request inside its own Suspense boundary.
async function DeliveryEstimate({ product, settings }: { product: ProductDetail; settings: ShopSettings }) {
  await connection();
  const { handlingDays } = settings;
  const lead = [product.leadDays.max];
  const pickup = formatDeliveryDate(estimateDelivery(lead, handlingDays, "pickup_senec"));
  const delivered = formatDeliveryDate(estimateDelivery(lead, handlingDays, "courier"), "acc");
  const days = deliveryDays(product.leadDays, handlingDays);
  // Price for this product alone; in the cart the band follows the weight of the whole order.
  const rate = rateFor(product.weightKg, settings.shippingRates);
  const shipping = shippingPrice("courier", product.priceGrossCents, product.weightKg, {
    rates: settings.shippingRates,
    freeShippingThresholdCents: settings.freeShippingThresholdCents,
  });
  return (
    <ul className={css.delivery}>
      {product.shippingClass !== "pickup_only" && (
        <li>
          <Truck size={20} aria-hidden="true" />
          <span>
            <strong>Doručíme na adresu predpokladane v {delivered}</strong>
            doprava {shipping === 0 ? "zdarma" : formatEur(shipping)} ({rate.name}) · zvyčajne{" "}
            {workDaysText(days.min, days.max)}
            {isTestedBeforeDispatch(product) && " vrátane testu pred odoslaním"}, najneskôr do {DELIVERY_MAX_WORKDAYS}{" "}
            pracovných dní od potvrdenia objednávky. Ak by sa dodanie zdržalo, ozveme sa vám.
          </span>
        </li>
      )}
      <li>
        <Store size={20} aria-hidden="true" />
        <span>
          <strong>Osobný odber v predajni — {pickup}</strong>
          zdarma, {isTestedBeforeDispatch(product) ? "po otestovaní pripravíme na pobočke" : "ozveme sa, keď bude tovar pripravený"}
        </span>
      </li>
      <ReturnCostNote weightKg={product.weightKg} />
    </ul>
  );
}

function DeliveryFallback({ product, handlingDays }: { product: ProductDetail; handlingDays: number }) {
  const days = deliveryDays(product.leadDays, handlingDays);
  return (
    <ul className={css.delivery}>
      <li>
        <Truck size={20} aria-hidden="true" />
        <span>
          <strong>Doručenie zvyčajne {workDaysText(days.min, days.max)}</strong>
          {isTestedBeforeDispatch(product) && "vrátane testu pred odoslaním, "}najneskôr do {DELIVERY_MAX_WORKDAYS} pracovných dní od
          potvrdenia objednávky. Ak by sa dodanie zdržalo, ozveme sa vám.
        </span>
      </li>
      <ReturnCostNote weightKg={product.weightKg} />
    </ul>
  );
}

// Consumers bear the direct cost of returning goods after withdrawal only if told before the order
// (§ 15 ods. 1 písm. g) ZOS); heavy machines cannot go back by post, so we show an estimate.
function ReturnCostNote({ weightKg }: { weightKg: number | null }) {
  if (B2B_ONLY) return null;
  return (
    <li>
      <Undo2 size={20} aria-hidden="true" />
      <span>
        <strong>Odstúpenie do 14 dní od prevzatia</strong>
        náklady na vrátenie znášate vy, odhad najviac {formatEur(returnCostEstimate(weightKg).maxCents)} ·{" "}
        <Link href="/odstupenie-od-zmluvy">podmienky</Link>
      </span>
    </li>
  );
}

// Replaces the buy box for "cena na požiadanie" products: the customer calls or writes instead.
// Picker note: some machines ship with a blade (spec "blade_included", e.g. "áno (SLF10 Ø 250 mm)").
function bladeNote(p: ProductDetail): string {
  const included = p.specs.find((s) => s.key === "blade_included")?.value;
  if (included?.startsWith("áno")) {
    const which = included.match(/\((.+)\)/)?.[1];
    return `V balení je kotúč${which ? ` ${which}` : ""}. Na iný materiál alebo do zásoby si vyberte ďalší.`;
  }
  return "Kotúč nie je súčasťou balenia. Vyberte ho podľa materiálu, ktorý budete rezať.";
}

function PriceRequest({ product, phone, email }: { product: ProductDetail; phone: string | null; email: string | null }) {
  const subject = encodeURIComponent(`Cena: ${product.name}${product.sku ? ` (${product.sku})` : ""}`);
  return (
    <div className={css.buyBox}>
      <div className={css.buyRow}>
        {phone && (
          <a href={`tel:${phone.replace(/\s+/g, "")}`} className={css.addBig}>
            <Phone size={22} aria-hidden="true" /> Zavolať
          </a>
        )}
        {email && (
          <a href={`mailto:${email}?subject=${subject}`} className={css.askPrice}>
            <Mail size={20} aria-hidden="true" /> Napísať e-mail
          </a>
        )}
      </div>
      {phone && <p className={css.buyTotal}>{phone}{email && <span> · {email}</span>}</p>}
    </div>
  );
}

async function ProductView({ params }: Pick<PageProps<"/produkt/[slug]">, "params">) {
  const { slug } = await params;
  const [p, settings] = await Promise.all([getProduct(slug), getShopSettings()]);
  if (!p) notFound();
  const ctx = await getCategoryContext(p.category.slug);
  const article = productArticle(p.slug);

  const off = discountPct(p);
  const ref = referencePrice(p);
  // add-ons that cannot be ordered right now are not offered; blades get their own picker
  const offered = p.accessories.filter((a) => a.inStock !== false && !a.priceOnRequest);
  const blades = offered.filter((a) => a.category.slug === BLADE_CATEGORY);
  const parts = offered.filter((a) => a.category.slug !== BLADE_CATEGORY);
  const keySpecs = p.specs.filter((s) => s.key !== "brushless").slice(0, 4);
  const cartItem = {
    slug: p.slug,
    name: p.name,
    sku: p.sku,
    priceGrossCents: p.priceGrossCents,
    image: p.image?.path ?? null,
  };
  const specRows: { label: string; value: string }[] = [
    { label: "Značka", value: p.brand.name },
    ...(p.sku ? [{ label: "Kód výrobcu", value: p.sku }] : []),
    ...(p.ean ? [{ label: "EAN", value: p.ean }] : []),
    ...(p.batteryPlatform !== "none"
      ? [
          { label: "Napájanie", value: `Akumulátor ${PLATFORM_LABEL[p.batteryPlatform]}` },
          { label: "Výbava", value: p.isKit ? "Sada s batériami a nabíjačkou" : "Bez batérie a nabíjačky (solo)" },
        ]
      : []),
    ...p.specs.map((s) => ({ label: s.label, value: formatSpecValue(s.value, s.unit) })),
    ...(p.weightKg ? [{ label: "Hmotnosť balenia", value: formatSpecValue(String(p.weightKg), "kg") }] : []),
  ];

  return (
    <>
      <section className={css.pdp} aria-labelledby="pdp-title">
        <div className={css.wrap}>
          <div className={css.pdpTop}>
            <nav aria-label="Omrvinky">
              <ol className={css.crumbs}>
                <li>
                  <Link href="/">Domov</Link>
                </li>
                {ctx &&
                  [...ctx.ancestors, ctx.category].map((c) => (
                    <li key={c.slug}>
                      <Link href={`/kategoria/${c.slug}`}>{c.name}</Link>
                    </li>
                  ))}
                <li aria-current="page">{p.sku ?? p.name}</li>
              </ol>
            </nav>
          </div>

          <div className={css.pdpGrid}>
            <Gallery images={p.images} name={p.name} sku={p.sku} categorySlug={p.category.slug} />

            <div className={css.buyCol}>
              <div className={css.pdpMeta}>
                <span className={css.brand}>{p.brand.name}</span>
                {p.batteryPlatform !== "none" && (
                  <span className={p.batteryPlatform === "XGT_40V" ? css.chipXgt : css.chipLxt}>
                    <BatteryCharging size={13} aria-hidden="true" />
                    {PLATFORM_LABEL[p.batteryPlatform]}
                  </span>
                )}
                {p.isKit && <span className={css.chipKit}>Sada s batériami</span>}
                {off > 0 && <span className={css.tapeHi}>Akcia −{off} %</span>}
              </div>
              <h1 id="pdp-title" className={css.pdpTitle}>
                {p.name}
              </h1>
              {(p.sku || p.ean) && (
                <dl className={css.ids}>
                  {p.sku && (
                    <div>
                      <dt>Kód</dt>
                      <dd>{p.sku}</dd>
                    </div>
                  )}
                  {p.ean && (
                    <div>
                      <dt>EAN</dt>
                      <dd>{p.ean}</dd>
                    </div>
                  )}
                </dl>
              )}
              {p.shortDescription && <p className={css.pdpLede}>{p.shortDescription}</p>}

              {keySpecs.length > 0 && (
                <ul className={css.keySpecs}>
                  {keySpecs.map((s) => (
                    <li key={s.key}>
                      <span>{s.label}</span>
                      <strong>{formatSpecValue(s.value, s.unit)}</strong>
                    </li>
                  ))}
                </ul>
              )}

              {p.priceOnRequest ? (
                <div className={css.priceBox}>
                  <p className={css.pdpPriceAsk}>Cena na požiadanie</p>
                  <p className={css.pdpNet}>
                    <span>Aktuálnu cenu a dostupnosť vám radi povieme telefonicky alebo e-mailom.</span>
                  </p>
                </div>
              ) : (
                <div className={css.priceBox}>
                  {/* B2B: the main price is without VAT */}
                  <p className={css.pdpPrice}>
                    {formatEur(netFromGross(p.priceGrossCents, p.vatRate))} <span className={css.vat}>bez DPH</span>
                  </p>
                  <p className={css.pdpNet}>
                    {formatEur(p.priceGrossCents)} <span>s DPH · cena za 1 ks</span>
                  </p>
                  {ref && (
                    <p className={css.omnibus}>
                      Najnižšia cena za posledných 30 dní pred zľavou: <strong>{formatEur(ref)}</strong> · zľava {off} %
                    </p>
                  )}
                </div>
              )}

              {p.inStock != null && (
                <p className={css.stock} data-out={!p.inStock || undefined}>
                  {p.inStock ? "Skladom" : "Nie je skladom"}
                </p>
              )}

              {p.inStock !== false && (
                <Suspense fallback={<DeliveryFallback product={p} handlingDays={settings.handlingDays} />}>
                  <DeliveryEstimate product={p} settings={settings} />
                </Suspense>
              )}

              {p.priceOnRequest ? (
                <PriceRequest product={p} phone={settings.phone} email={settings.email} />
              ) : p.inStock === false ? (
                <p className={css.notice}>
                  <AlertTriangle size={18} aria-hidden="true" />
                  <span>
                    Tento produkt momentálne nie je skladom, preto ho nemožno objednať. Termín naskladnenia vám povieme
                    {settings.phone ? ` na čísle ${settings.phone}` : " telefonicky"}
                    {settings.email ? ` alebo e-mailom na ${settings.email}` : ""}.
                  </span>
                </p>
              ) : (
                <BuyBox item={cartItem} vatRate={p.vatRate} />
              )}

              {blades.length > 0 && <AccessoryPicker items={blades} note={bladeNote(p)} />}
              {parts.length > 0 && (
                <AccessoryPicker
                  items={parts}
                  title="Odporúčané príslušenstvo"
                  note="Príslušenstvo, ktoré výrobca uvádza pre tento model. Môžete ho pridať do košíka spolu s ním."
                />
              )}

              {isTestedBeforeDispatch(p) && (
              <div className={`${css.testNote} ${css.dark}`}>
                <span className={css.testStamp} aria-hidden="true">
                  <Check size={26} strokeWidth={3} />
                </span>
                <div>
                  <p className={css.testTitle}>Otestujeme pred odoslaním</p>
                  <p>
                    Stroj pred zabalením spustíme, overíme všetky funkcie a do balenia priložíme podpísaný kontrolný
                    protokol so sériovým číslom.
                  </p>
                </div>
              </div>
              )}

              <div className={css.warranty}>
                <ShieldCheck size={22} aria-hidden="true" />
                <div>
                  <p>
                    <strong>Záruka {p.warrantyMonths} mesiacov</strong>
                    {!B2B_ONLY && " · vrátenie do 14 dní od prevzatia (spotrebitelia)"}
                  </p>
                  {p.manufacturerWarrantyNote && (
                    <details className={css.warrantyMore}>
                      <summary>Predĺžená záruka výrobcu</summary>
                      <p>{p.manufacturerWarrantyNote}</p>
                    </details>
                  )}
                </div>
              </div>

              <div className={css.pdpServices}>
                <p className={css.pdpServicesTitle}>
                  <Store size={18} aria-hidden="true" /> Zadarmo v predajni pri Senci
                </p>
                <ul>
                  {["Vysvetlenie stroja a poradenstvo", "Zaškolenie na obsluhu", "Odskúšanie pred kúpou"].map((service) => (
                    <li key={service}>
                      <Check size={16} strokeWidth={3} aria-hidden="true" /> {service}
                    </li>
                  ))}
                </ul>
              </div>

              {article && (
                <a href={article.url} className={css.rental} data-article target="_blank" rel="noopener">
                  <span className={css.rentalEyebrow}>Royal Stroje · recenzia</span>
                  <span className={css.rentalTitle}>{article.title}</span>
                  <span className={css.rentalText}>
                    Podrobný test a porovnanie s konkurenciou na blogu Royal Stroje.{article.note ? ` ${article.note}` : ""}
                  </span>
                  <span className={css.rentalGo}>
                    Prečítať článok <ArrowUpRight size={18} aria-hidden="true" />
                    <span className={css.srOnly}> (otvorí sa v novom okne)</span>
                  </span>
                </a>
              )}

              {p.rentalUrl && (
                <a href={p.rentalUrl} className={css.rental} target="_blank" rel="noopener">
                  <span className={css.rentalEyebrow}>Royal Stroje · požičovňa</span>
                  <span className={css.rentalTitle}>Najprv vyskúšať?</span>
                  <span className={css.rentalText}>Tento stroj si môžete požičať v Royal Stroje v Boldogu pri Senci.</span>
                  <span className={css.rentalGo}>
                    Pozrieť prenájom <ArrowUpRight size={18} aria-hidden="true" />
                    <span className={css.srOnly}> (otvorí sa v novom okne)</span>
                  </span>
                </a>
              )}
            </div>
          </div>

          <div className={css.pdpLower}>
            <div className={css.pdpMain}>
              {p.description && (
                <section className={css.prose} aria-labelledby="pdp-desc">
                  <h2 id="pdp-desc" className={css.proseTitle}>
                    Popis
                  </h2>
                  <RichText text={p.description} />
                </section>
              )}
              <table className={css.specTable}>
                <caption>Technické parametre</caption>
                <tbody>
                  {specRows.map((r) => (
                    <tr key={r.label}>
                      <th scope="row">{r.label}</th>
                      <td>{r.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <aside className={css.gpsr} aria-labelledby="gpsr-title">
              <p id="gpsr-title" className={css.gpsrHead}>
                <Factory size={18} aria-hidden="true" /> Bezpečnosť výrobku · GPSR
              </p>
              <dl className={css.gpsrList}>
                {p.manufacturer.name && (
                  <div>
                    <dt>Výrobca</dt>
                    <dd>
                      {p.manufacturer.name}
                      {p.manufacturer.address && (
                        <>
                          <br />
                          {p.manufacturer.address}
                        </>
                      )}
                      {p.manufacturer.email && (
                        <>
                          <br />
                          <a href={`mailto:${p.manufacturer.email}`}>{p.manufacturer.email}</a>
                        </>
                      )}
                    </dd>
                  </div>
                )}
                {p.safetyInfo && (
                  <div>
                    <dt>Bezpečnostné upozornenia</dt>
                    <dd>{p.safetyInfo}</dd>
                  </div>
                )}
              </dl>
              {p.documents.map((d) => (
                <a key={d.path} href={d.path} className={css.gpsrLink} target="_blank" rel="noopener">
                  <FileText size={18} aria-hidden="true" /> {d.title}
                </a>
              ))}
              {/* the manufacturer's PDFs are not in Slovak, so the note stays next to them */}
              <p className={css.gpsrNote}>
                <FileText size={18} aria-hidden="true" /> Návod a bezpečnostné pokyny v slovenčine sú súčasťou balenia.
              </p>
            </aside>
          </div>
        </div>
      </section>

      {p.sets.length > 0 && (
        <section className={css.section} aria-labelledby="sets-title" id="sety">
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tape}>Výhodnejšie</span>
              <h2 id="sets-title" className={css.h2}>
                Tento prístroj v sete
              </h2>
            </div>
            <p className={css.sectionLede}>
              So statívom, prijímačom alebo latou v jednom balení. Set vyjde lacnejšie, ako keď tie isté položky kúpite jednotlivo.
            </p>
            <ProductGrid products={p.sets} handlingDays={settings.handlingDays} />
          </div>
        </section>
      )}

      {p.batteries.length > 0 && (
        <section className={css.section} aria-labelledby="batteries-title">
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tape}>Príslušenstvo</span>
              <h2 id="batteries-title" className={css.h2}>
                Kompatibilné batérie
              </h2>
            </div>
            <ProductGrid products={p.batteries} handlingDays={settings.handlingDays} />
          </div>
        </section>
      )}
    </>
  );
}

function ProductSkeleton() {
  return (
    <section className={css.pdp} aria-busy="true">
      <div className={css.wrap}>
        <div className={css.pdpGrid}>
          <div className={css.galleryMain} />
          <div className={css.buyCol}>
            <p className={css.resultCount}>Načítavam produkt…</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function ProductPage(props: PageProps<"/produkt/[slug]">) {
  return (
    <Suspense fallback={<ProductSkeleton />}>
      <ProductView params={props.params} />
    </Suspense>
  );
}
