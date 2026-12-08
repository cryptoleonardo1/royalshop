import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, GraduationCap, MessageSquareText, Wrench } from "lucide-react";
import {
  getBrands,
  getCategories,
  getHomeCollections,
  getLeadDaysRange,
  getSaleProducts,
  getNavCategories,
  getShopSettings,
} from "@/lib/catalog";
import { BLADE_CATEGORY } from "@/lib/accessories";
import { deliveryDays } from "@/lib/format";
import { formatEur } from "@/lib/money";
import { cheapestRateCents } from "@/lib/shipping";
import { RECOMMENDED_ID } from "@/lib/home-picks";
import { MIN_ORDER_NET_CENTS } from "@/lib/shop-mode";
import { delay, ProductGrid } from "@/components/shop/product-card";
import { ElasticTag } from "@/components/shop/elastic-tag";
import css from "@/components/shop/shop.module.css";

const SERVICES = [
  {
    icon: MessageSquareText,
    title: "Vysvetlenie produktu",
    text: "Stroj vám ukážeme naživo, porovnáme modely a poradíme, ktorý sa hodí na vašu prácu.",
  },
  {
    icon: GraduationCap,
    title: "Zaškolenie na obsluhu",
    text: "Naučíme vás stroj naštartovať, nastaviť, bezpečne s ním pracovať a starať sa oň.",
  },
  {
    icon: Wrench,
    title: "Odskúšanie v predajni",
    text: "Pred kúpou si stroj vyskúšate na vlastné ruky priamo v našej predajni v Boldogu pri Senci.",
  },
];

// With one brand, a brand grid of one tile says nothing: the home shows the manufacturer and every machine.
const MAKER_FACTS = [
  {
    title: "Priamo od výrobcu",
    text: "Stroje odoberáme priamo od výrobcu z Nemecka, bez ďalších sprostredkovateľov.",
  },
  {
    title: "Reklamácie za vás",
    text: "Reklamáciu vybavíme s výrobcom my. Stroj prinesiete alebo pošlete k nám do Boldogu.",
  },
  {
    title: "Kotúče k strojom",
    text: "Ku každej píle, rozbrusovačke a rezaču škár vám ponúkneme vhodný diamantový kotúč podľa materiálu.",
  },
];

const count = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n < 5 ? few : many}`;

const HOME_LAST_CATEGORY = "rucne-naradie-a-dielna";

// Our main partner brand leads the brand grid (highlighted tile); the rest keep the product-count order.
const PRIMARY_BRAND = "golz";
const brandsFirst = <T extends { slug: string }>(brands: T[]) => [
  ...brands.filter((b) => b.slug === PRIMARY_BRAND),
  ...brands.filter((b) => b.slug !== PRIMARY_BRAND),
];

export default async function HomePage() {
  const [settings, navCategories, collections, sale, brands, lead, allCategories] = await Promise.all([
    getShopSettings(),
    getNavCategories(),
    getHomeCollections(),
    getSaleProducts(3),
    getBrands(),
    getLeadDaysRange(),
    getCategories(),
  ]);
  // Menu order, except that the big hand-tools tile closes the grid: there it gets the wide slot on the right,
  // and the small accessories tile sits under the lead tile.
  const categories = [
    ...navCategories.filter((c) => c.slug !== HOME_LAST_CATEGORY),
    ...navCategories.filter((c) => c.slug === HOME_LAST_CATEGORY),
  ];
  // what a category tile holds: its non-empty subcategories, in menu order
  const subcategories = (id: string) =>
    allCategories.filter((c) => c.parentId === id && c.productCount > 0).map((c) => c.name);

  const singleBrand = brands.length === 1 ? brands[0] : null;
  const { min: fastest, max: slowest } = deliveryDays(lead, settings.handlingDays);
  // "viac ako 10 000": the listed products, rounded down so the claim stays true as stock moves
  const productCount = brands.reduce((sum, b) => sum + b.productCount, 0);
  const roundTo = productCount >= 2000 ? 1000 : 100;
  const productsText =
    productCount >= 200
      ? `Viac ako ${(Math.floor(productCount / roundTo) * roundTo).toLocaleString("sk-SK")} produktov`
      : count(productCount, "produkt", "produkty", "produktov");
  const terms = [
    `${productsText} od ${count(brands.length, "značky", "značiek", "značiek")}`,
    "Ceny bez DPH, faktúra s IČ DPH",
    "Platba prevodom s QR kódom, bez poplatkov",
    `Minimálna objednávka ${formatEur(MIN_ORDER_NET_CENTS)} bez DPH`,
    `Doručenie zvyčajne ${fastest}–${slowest} pracovných dní`,
  ];
  const usps = [
    {
      title: "Overené značky",
      text: singleBrand
        ? "Stroje odoberáme priamo od výrobcu, preto máme dobré ceny a plnú záruku."
        : "Stroje a náradie odoberáme od výrobcov a ich oficiálnych zastúpení na Slovensku, s plnou zárukou.",
    },
    {
      title: "Ceny bez DPH",
      text: "Pri každom produkte vidíte cenu bez DPH aj s DPH. Faktúru s IČ DPH pošleme e-mailom po potvrdení objednávky.",
    },
    {
      title: "Rýchla platba prevodom",
      text: "Po objednaní naskenujete QR kód v bankovej aplikácii. Okamžitá platba príde do sekúnd a hneď objednávame u dodávateľa.",
    },
    {
      title: "Vždy poradíme",
      text: "S výberom poradíme telefonicky aj e-mailom. Stavebné stroje vám v Boldogu predvedieme a zaškolíme vás na ne.",
    },
  ];
  // section labels count up, whatever is shown
  let sectionNo = 2;
  const nextNo = () => String(++sectionNo).padStart(2, "0");

  return (
    <>
      <section className={css.hero} aria-labelledby="hero-title">
        <div className={`${css.wrap} ${css.heroGrid}`}>
          <div className={css.heroCopy}>
            <p className={`${css.tape} ${css.rise}`} style={delay(1)}>
              E-shop pre firmy a živnostníkov
            </p>
            <h1 id="hero-title" className={css.heroTitle}>
              <span className={css.rise} style={delay(2)}>
                Stavebné stroje
              </span>
              <span className={`${css.heroHi} ${css.rise}`} style={delay(3)}>
                a náradie
              </span>
              <span className={css.rise} style={delay(4)}>
                pre profesionálov.
              </span>
            </h1>
            <p className={`${css.heroLede} ${css.rise}`} style={delay(5)}>
              {productsText} pre stavbu, dielňu a záhradu: stavebné stroje, elektrické a ručné náradie, meracia technika a
              príslušenstvo od overených značiek. Nakupujete na firmu, za ceny bez DPH a s profesionálnym prístupom. A keď si
              nebudete vedieť rady, stačí zavolať alebo napísať.
            </p>
            <div className={`${css.heroCtas} ${css.rise}`} style={delay(6)}>
              <Link href="/produkty" className={css.btnPrimary}>
                Celý sortiment <ArrowRight size={20} aria-hidden="true" />
              </Link>
              {collections.some((c) => c.id === RECOMMENDED_ID) && (
                <a href={`#${RECOMMENDED_ID}`} className={css.btnGhost}>
                  Odporúčané produkty
                </a>
              )}
            </div>
            <ul className={`${css.heroFacts} ${css.rise}`} style={delay(7)}>
              <li>
                <strong>
                  {fastest}–{slowest} dní
                </strong>{" "}
                zvyčajné doručenie
              </li>
              <li>
                {settings.freeShippingThresholdCents != null ? (
                  <>
                    <strong>{formatEur(settings.freeShippingThresholdCents)}</strong> doprava zdarma
                  </>
                ) : (
                  <>
                    <strong>od {formatEur(cheapestRateCents(settings.shippingRates))}</strong> doprava po celom Slovensku
                  </>
                )}
              </li>
              <li>
                <strong>Boldog</strong> osobný odber pri Senci
              </li>
            </ul>
          </div>

          <ElasticTag className={`${css.heroStage} ${css.rise}`} style={delay(4)}>
            <aside className={`${css.ticket} ${css.dark}`} aria-label="Podmienky nákupu na firmu">
              <span className={css.ticketHole} data-tag-hole="" aria-hidden="true" />
              <p className={css.ticketHead}>
                <span>Podmienky nákupu</span>
                <span className={css.ticketNo}>Len na IČO</span>
              </p>
              <p className={css.ticketModel}>Nákup na firmu</p>
              <ol className={css.ticketList}>
                {terms.map((term, i) => (
                  <li key={term} className={css.rise} style={delay(6 + i)}>
                    <span className={css.ticketBox}>
                      <Check size={16} strokeWidth={3} aria-hidden="true" />
                    </span>
                    {term}
                  </li>
                ))}
              </ol>
              <p className={css.ticketFoot}>
                <span>{settings.companyName} · Boldog</span>
              </p>
              <span className={`${css.stamp} ${css.stampWide}`} aria-hidden="true">
                <span>B2B</span>
                <small>Faktúra s DPH</small>
              </span>
            </aside>
          </ElasticTag>
        </div>

        <div className={css.cautionTape} aria-hidden="true">
          <div className={css.cautionTrack}>
            {Array.from({ length: 2 }).map((_, k) => (
              <span key={k}>
                Stavebné stroje ✕ Elektrické náradie ✕ Ručné náradie ✕ Meracia technika ✕ Ceny bez DPH ✕ Osobný odber pri Senci ✕ Doprava po
                celom Slovensku ✕{" "}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className={css.section} aria-labelledby="cat-title">
        <div className={css.wrap}>
          <div className={css.sectionHead}>
            <span className={css.tape}>01 / Sortiment</span>
            <h2 id="cat-title" className={css.h2}>
              Kategórie
            </h2>
            <Link href="/produkty" className={css.headLink}>
              Celý sortiment <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
          <ul className={css.cats}>
            {categories.map((c, i) => (
              <li key={c.slug} className={css.cat}>
                <Link href={`/kategoria/${c.slug}`}>
                  <span className={css.catIdx}>{String(i + 1).padStart(2, "0")}</span>
                  <span className={css.catName}>{c.name}</span>
                  {subcategories(c.id).length > 1 && <span className={css.catSubs}>{subcategories(c.id).join(" · ")}</span>}
                  <span className={css.catCount}>
                    {c.slug === BLADE_CATEGORY
                      ? count(c.productCount, "kotúč", "kotúče", "kotúčov")
                      : count(c.productCount, "produkt", "produkty", "produktov")}{" "}
                    <ArrowUpRight size={18} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {singleBrand ? (
        <section className={css.section} aria-labelledby="brand-title">
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tape}>02 / Výrobca</span>
              <h2 id="brand-title" className={css.h2}>
                Jeden výrobca, <span>poriadne zázemie</span>
              </h2>
            </div>
            <ul className={`${css.brands} ${css.brandsMaker}`}>
              <li className={`${css.brandTile} ${css.brandHot}`}>
                <Link href={`/produkty?znacka=${singleBrand.slug}`}>
                  <span className={css.catIdx}>01</span>
                  <span className={css.brandName}>{singleBrand.name}</span>
                  <span className={css.brandCats}>{singleBrand.categories.join(" · ")}</span>
                  <span className={css.catCount}>
                    {count(singleBrand.productCount, "produkt", "produkty", "produktov")} <ArrowRight size={18} aria-hidden="true" />
                  </span>
                </Link>
              </li>
              {MAKER_FACTS.map((f, i) => (
                <li key={f.title} className={css.brandFact}>
                  <span className={css.catIdx}>{String(i + 2).padStart(2, "0")}</span>
                  <h3 className={css.brandFactTitle}>{f.title}</h3>
                  <p className={css.brandCats}>{f.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : (
        <section className={css.section} aria-labelledby="brand-title">
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tape}>02 / Značky</span>
              <h2 id="brand-title" className={css.h2}>
                Overené značky
              </h2>
            </div>
            <ul className={`${css.brands} ${css.brandsCompact}`}>
              {brandsFirst(brands).map((b) => (
                <li key={b.slug} className={b.slug === PRIMARY_BRAND ? `${css.brandTile} ${css.brandHot}` : css.brandTile}>
                  <Link href={`/produkty?znacka=${b.slug}`}>
                    <span className={css.brandName}>{b.name}</span>
                    <span className={css.catCount}>
                      {count(b.productCount, "produkt", "produkty", "produktov")}{" "}
                      <ArrowRight size={14} aria-hidden="true" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {collections.map((c) => (
        <section key={c.id} className={css.section} aria-labelledby={`${c.id}-title`} id={c.id}>
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tape}>
                {nextNo()} / {c.label}
              </span>
              <h2 id={`${c.id}-title`} className={css.h2}>
                {c.title}
              </h2>
              <Link href={c.href} className={css.headLink}>
                {c.hrefLabel} <ArrowRight size={18} aria-hidden="true" />
              </Link>
            </div>
            <p className={css.sectionLede}>{c.lede}</p>
            <ProductGrid products={c.products} handlingDays={settings.handlingDays} />
          </div>
        </section>
      ))}

      <section className={css.section} aria-labelledby="services-title">
        <div className={css.wrap}>
          <div className={css.sectionHead}>
            <span className={css.tape}>{nextNo()} / Služby</span>
            <h2 id="services-title" className={css.h2}>
              Stavebné stroje: služby v predajni zadarmo
            </h2>
          </div>
          <ul className={css.services}>
            {SERVICES.map(({ icon: Icon, title, text }) => (
              <li key={title} className={css.service}>
                <span className={css.serviceIcon}>
                  <Icon size={26} aria-hidden="true" />
                </span>
                <span className={css.serviceFree}>Zadarmo</span>
                <h3 className={css.serviceTitle}>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ul>
          <p className={css.servicesNote}>
            Royal Stroje, Recká cesta 182, Boldog pri Senci · ku každému stavebnému stroju z nášho sortimentu, pri kúpe aj pred ňou.
          </p>
        </div>
      </section>

      {sale.length > 0 && (
        <section className={css.section} aria-labelledby="sale-title">
          <div className={css.wrap}>
            <div className={css.sectionHead}>
              <span className={css.tapeHi}>{nextNo()} / Akcia</span>
              <h2 id="sale-title" className={css.h2}>
                Zľavnené stroje
              </h2>
              <Link href="/produkty?akcia=1&zoradit=zlava" className={css.headLink}>
                Všetky akcie <ArrowRight size={18} aria-hidden="true" />
              </Link>
            </div>
            <ProductGrid products={sale} handlingDays={settings.handlingDays} />
          </div>
        </section>
      )}

      <section className={`${css.usps} ${css.dark}`} aria-label="Prečo Royal Shop">
        <ul className={`${css.wrap} ${css.uspGrid}`}>
          {usps.map((u, i) => (
            <li key={u.title} className={css.usp}>
              <span className={css.uspNum}>{String(i + 1).padStart(2, "0")}</span>
              <h3 className={css.uspTitle}>{u.title}</h3>
              <p>{u.text}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
