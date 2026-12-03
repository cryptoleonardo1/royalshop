import type { ReactNode } from "react";
import Link from "next/link";
import Form from "next/form";
import { ArrowRight, Clock, Mail, Phone, Search, Store, Truck, Undo2, User } from "lucide-react";
import { getNavCategories, getSaleProducts, getShopSettings } from "@/lib/catalog";
import { formatEur } from "@/lib/money";
import { cheapestRateCents } from "@/lib/shipping";
import { B2B_ONLY } from "@/lib/shop-mode";
import { fontVariables } from "./fonts";
import { CartLink } from "./cart-buttons";
import { StickyHeader } from "./sticky-header";
import css from "./shop.module.css";

// Social profiles in the footer: a network appears once its address is filled in here.
const SOCIAL_LINKS = [
  { label: "Facebook", url: "" },
  { label: "Instagram", url: "" },
  { label: "TikTok", url: "" },
].filter((s) => s.url);

export async function ShopShell({ children }: { children: ReactNode }) {
  const [settings, categories, sale] = await Promise.all([getShopSettings(), getNavCategories(), getSaleProducts(1)]);
  const hasSale = sale.length > 0;
  const tel = settings.phone?.replace(/\s+/g, "");

  return (
    <div id="top" className={`${fontVariables} ${css.root}`}>
      <a href="#obsah" className={css.skip}>
        Preskočiť na obsah
      </a>

      <div className={`${css.topbar} ${css.dark}`}>
        <div className={css.wrap}>
          <ul className={css.topList}>
            <li>
              <Truck size={14} aria-hidden="true" />{" "}
              {settings.freeShippingThresholdCents != null
                ? `Doprava zdarma od ${formatEur(settings.freeShippingThresholdCents)}`
                : `Doprava po SR od ${formatEur(cheapestRateCents(settings.shippingRates))}`}
            </li>
            <li>
              <Store size={14} aria-hidden="true" /> Osobný odber Boldog pri Senci
            </li>
            {settings.phone && (
              <li>
                <Phone size={14} aria-hidden="true" /> <a href={`tel:${tel}`}>{settings.phone}</a>
              </li>
            )}
          </ul>
          {settings.pickupHours && (
            <span className={css.topHours}>
              <Clock size={14} aria-hidden="true" /> {settings.pickupHours}
            </span>
          )}
        </div>
      </div>

      <StickyHeader>
        <div className={`${css.wrap} ${css.headerGrid}`}>
          <Link href="/" className={css.logo} aria-label="Royal Shop – úvod">
            <span className={css.logoRoyal}>Royal</span>
            <span className={css.logoShop}>Shop</span>
          </Link>

          <Form action="/hladat" role="search" className={css.search}>
            <label htmlFor="site-search" className={css.srOnly}>
              Hľadať v obchode
            </label>
            <input
              id="site-search"
              type="search"
              name="q"
              placeholder="Hľadať model, kód alebo EAN"
              autoComplete="off"
              enterKeyHint="search"
              required
            />
            <button type="submit" aria-label="Hľadať">
              <Search size={20} aria-hidden="true" />
            </button>
          </Form>

          <nav aria-label="Používateľ" className={css.userNav}>
            <Link href="/ucet">
              <User size={20} aria-hidden="true" />
              <span>Účet</span>
            </Link>
            <CartLink />
          </nav>
        </div>

        <nav aria-label="Kategórie" className={css.catNav} data-cat-nav>
          <ul className={css.wrap}>
            {categories.map((c) => (
              <li key={c.slug}>
                <Link href={`/kategoria/${c.slug}`} prefetch>
                  {c.name}
                </Link>
              </li>
            ))}
            {hasSale && (
              <li>
                <Link href="/produkty?akcia=1" className={css.catNavHot}>
                  Akcie
                </Link>
              </li>
            )}
          </ul>
        </nav>
      </StickyHeader>

      <main id="obsah">{children}</main>

      {(settings.phone || settings.email) && (
        <section className={css.ask} aria-labelledby="ask-title">
          <div className={`${css.wrap} ${css.askGrid}`}>
            <div>
              <h2 id="ask-title" className={css.askTitle}>
                Nenašli ste stroj, ktorý hľadáte?
              </h2>
              <p className={css.askText}>Zavolajte nám a dohodneme sa. Stroj vám radi zoženieme aj mimo ponuky e-shopu.</p>
            </div>
            <div className={css.askActions}>
              {settings.phone && (
                <a href={`tel:${tel}`} className={css.askCall}>
                  <Phone size={22} aria-hidden="true" /> {settings.phone}
                </a>
              )}
              {settings.email && (
                <a href={`mailto:${settings.email}`} className={css.askMail}>
                  <Mail size={18} aria-hidden="true" /> {settings.email}
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      <footer className={`${css.footer} ${css.dark}`}>
        <div className={css.wrap}>
          <p className={css.footMark} aria-hidden="true">
            Royal <span>Shop</span>
          </p>

          <div className={css.footGrid}>
            <div className={css.footCol}>
              <p className={css.footHead}>Prevádzkovateľ</p>
              <address>
                {settings.companyName}
                {(settings.street || settings.city) && (
                  <>
                    <br />
                    {[settings.street, [settings.zip, settings.city].filter(Boolean).join(" ")]
                      .filter(Boolean)
                      .join(", ")}
                  </>
                )}
                <br />
                IČO: {settings.ico ?? "[doplniť]"} · DIČ: {settings.dic ?? "[doplniť]"}
                <br />
                IČ DPH: {settings.icDph ?? "[doplniť]"}
                <br />
                {settings.registerInfo ?? "Zapísaná v OR [súd, oddiel, vložka]"}
                {settings.email && (
                  <>
                    <br />
                    <a href={`mailto:${settings.email}`}>{settings.email}</a>
                  </>
                )}
              </address>
            </div>

            <nav className={css.footCol} aria-label="Informácie pre zákazníkov">
              <p className={css.footHead}>Nákup</p>
              <ul className={css.footLinks}>
                <li>
                  <Link href="/obchodne-podmienky">Obchodné podmienky</Link>
                </li>
                <li>
                  <Link href="/reklamacny-poriadok">Reklamačný poriadok</Link>
                </li>
                <li>
                  <Link href="/ochrana-osobnych-udajov">Ochrana osobných údajov</Link>
                </li>
                {!B2B_ONLY && (
                  <li>
                    <Link href="/odstupenie-od-zmluvy">Odstúpenie od zmluvy</Link>
                  </li>
                )}
                <li>
                  <Link href="/doprava-a-platba">Doprava a platba</Link>
                </li>
                <li>
                  <Link href="/cookies">Cookies</Link>
                </li>
                <li>
                  <Link href="/kontakt">Kontakt</Link>
                </li>
              </ul>
            </nav>

            {/* Withdrawal is a consumer right: while the shop sells to companies only, the column holds the
                shop's contact details instead. */}
            {B2B_ONLY ? (
              <div className={css.footCol}>
                <p className={css.footHead}>Predajňa a kontakt</p>
                <div className={css.footContact}>
                  {settings.phone && (
                    <a href={`tel:${tel}`} className={css.footCall}>
                      <Phone size={24} aria-hidden="true" /> {settings.phone}
                    </a>
                  )}
                  <ul className={css.footFacts}>
                    {settings.pickupAddress && (
                      <li>
                        <Store size={16} aria-hidden="true" />
                        <span>{settings.pickupAddress}</span>
                      </li>
                    )}
                    {settings.pickupHours && (
                      <li>
                        <Clock size={16} aria-hidden="true" />
                        <span>{settings.pickupHours}</span>
                      </li>
                    )}
                    {settings.email && (
                      <li>
                        <Mail size={16} aria-hidden="true" />
                        <a href={`mailto:${settings.email}`}>{settings.email}</a>
                      </li>
                    )}
                  </ul>
                  {SOCIAL_LINKS.length > 0 && (
                    <ul className={css.footSocial} aria-label="Sociálne siete">
                      {SOCIAL_LINKS.map((s) => (
                        <li key={s.label}>
                          <a href={s.url} target="_blank" rel="noopener noreferrer">
                            {s.label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : (
              <div className={css.footCol}>
                <Link href="/odstupenie-od-zmluvy#formular" className={css.withdraw}>
                  <span className={css.withdrawInner}>
                    <Undo2 size={22} aria-hidden="true" />
                    <span>
                      Odstúpiť od zmluvy tu
                      <small>Do 14 dní od prevzatia, online formulár</small>
                    </span>
                    <ArrowRight size={22} aria-hidden="true" />
                  </span>
                </Link>
              </div>
            )}
          </div>

          <p className={css.footBottom}>
            <span>© 2026 {settings.companyName}</span>
            <span>{B2B_ONLY ? "Predaj firmám a živnostníkom · ceny bez DPH aj s DPH" : "Ceny vrátane DPH"} · demo verzia</span>
          </p>
          {/* The brand owner is not the shop operator. When Gölz is shown again (HIDDEN_BRANDS), its trademark
              guideline (point 2) requires this back in front: "GÖLZ® je registrovaná ochranná známka spoločnosti
              Gölz GmbH." */}
          <p className={css.footNote}>
            Honda je ochranná známka spoločnosti Honda Motor Co., Ltd. Prevádzkovateľom e-shopu je {settings.companyName}, nie výrobcovia uvedených značiek.
          </p>
        </div>
      </footer>
    </div>
  );
}
