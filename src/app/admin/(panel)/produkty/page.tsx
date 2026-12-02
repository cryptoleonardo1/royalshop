import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { listProducts, supplierProductUrl, type AdminProductRow } from "@/lib/admin/products-data";
import { formatEur, netFromGross } from "@/lib/money";
import css from "@/components/admin/admin.module.css";

export const metadata: Metadata = { title: "Produkty" };

const SHOP_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const HIDDEN_LABEL: Record<NonNullable<AdminProductRow["hidden"]>, string> = {
  archived: "Archivovaný",
  draft: "Koncept",
  not_in_assortment: "Mimo sortimentu",
  unlisted: "Skrytý (nie je skladom)",
};

function Stock({ value }: { value: boolean | null }) {
  if (value == null) return <span className={css.muted}>na objednávku</span>;
  return (
    <span className={css.badge} data-tone={value ? "green" : "red"}>
      {value ? "Skladom" : "Nie je skladom"}
    </span>
  );
}

async function Products({ searchParams }: PageProps<"/admin/produkty">) {
  const sp = await searchParams;
  const q = first(sp.q).slice(0, 100);
  const supplier = first(sp.dodavatel);
  const shown = first(sp.web) === "1";
  const page = Number.parseInt(first(sp.strana), 10) || 1;
  const list = await listProducts({ q, supplier, shown, page });

  const href = (n: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (supplier) params.set("dodavatel", supplier);
    if (shown) params.set("web", "1");
    if (n > 1) params.set("strana", String(n));
    const s = params.toString();
    return s ? `/admin/produkty?${s}` : "/admin/produkty";
  };

  return (
    <>
      <form className={css.filters} action="/admin/produkty">
        <label className={css.field}>
          Hľadať
          <input className={css.input} name="q" defaultValue={q} placeholder="názov, kód u dodávateľa, EAN" size={32} />
        </label>
        <label className={css.field}>
          Dodávateľ
          <select className={css.select} name="dodavatel" defaultValue={supplier}>
            <option value="">Všetci</option>
            {list.suppliers.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className={css.field}>
          Zobrazenie
          <select className={css.select} name="web" defaultValue={shown ? "1" : ""}>
            <option value="">Všetky produkty</option>
            <option value="1">Len zobrazené na webe</option>
          </select>
        </label>
        <button type="submit" className={css.btn}>
          Filtrovať
        </button>
        {(q || supplier || shown) && (
          <Link href="/admin/produkty" className={`${css.btn} ${css.btnGhost}`}>
            Zrušiť filtre
          </Link>
        )}
      </form>

      <p className={`${css.muted} ${css.small}`}>
        {list.total} produktov · strana {list.page} z {list.pageCount}
      </p>

      {list.rows.length === 0 ? (
        <div className={css.panel}>
          <p className={css.empty}>Žiadne produkty pre tento filter.</p>
        </div>
      ) : (
        <div className={css.tableWrap}>
          <table className={css.table}>
            <thead>
              <tr>
                <th>Produkt</th>
                <th>Dodávateľ</th>
                <th>Kód u dodávateľa</th>
                <th>EAN</th>
                <th className={css.num}>Cena bez DPH</th>
                <th className={css.num}>Cena s DPH</th>
                <th>Sklad</th>
                <th>Na webe</th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((p) => {
                const supplierUrl = supplierProductUrl(p.supplierSlug, p.slug);
                return (
                  <tr key={p.id}>
                    <td className={css.wrapCell}>
                      {p.hidden == null ? (
                        // the storefront may live on another host than the admin (ADMIN_HOST)
                        <a href={`${SHOP_URL}/produkt/${p.slug}`} className={css.rowLink} target="_blank" rel="noopener">
                          {p.name}
                        </a>
                      ) : (
                        p.name
                      )}
                      <div className={`${css.muted} ${css.small}`}>{p.brand}</div>
                    </td>
                    <td>{p.supplier}</td>
                    <td>
                      {p.sku ?? <span className={css.muted}>–</span>}
                      {supplierUrl && (
                        <div className={css.small}>
                          <a href={supplierUrl} target="_blank" rel="noopener">
                            u dodávateľa
                          </a>
                        </div>
                      )}
                    </td>
                    <td>{p.ean ?? <span className={css.muted}>–</span>}</td>
                    <td className={css.num}>
                      {p.priceOnRequest ? "–" : formatEur(netFromGross(p.priceGrossCents, p.vatRate))}
                    </td>
                    <td className={css.num}>{p.priceOnRequest ? "na požiadanie" : formatEur(p.priceGrossCents)}</td>
                    <td>
                      <Stock value={p.inStock} />
                    </td>
                    <td>
                      {p.hidden == null ? (
                        <span className={css.badge} data-tone="green">
                          Zobrazený
                        </span>
                      ) : (
                        <span className={css.badge} data-tone={p.hidden === "unlisted" ? "amber" : undefined}>
                          {HIDDEN_LABEL[p.hidden]}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {list.pageCount > 1 && (
        <div className={css.chips} role="navigation" aria-label="Stránkovanie">
          {list.page > 1 && (
            <Link href={href(list.page - 1)} className={css.chip}>
              ← Predchádzajúca
            </Link>
          )}
          <span className={css.chip} aria-current="true">
            {list.page} / {list.pageCount}
          </span>
          {list.page < list.pageCount && (
            <Link href={href(list.page + 1)} className={css.chip}>
              Ďalšia →
            </Link>
          )}
        </div>
      )}
    </>
  );
}

export default function ProductsPage(props: PageProps<"/admin/produkty">) {
  return (
    <>
      <header className={css.head}>
        <div>
          <h1 className={css.title}>Produkty</h1>
          <p className={css.sub}>
            Všetky produkty v databáze s dodávateľom a kódom, pod ktorým ich dodávateľ vedie (CEG: kód položky, AG
            náradie: interný kód). Na webe sa zobrazujú len aktívne produkty značiek zo sortimentu.
          </p>
        </div>
      </header>
      <Suspense fallback={<p className={css.muted}>Načítavam produkty…</p>}>
        <Products {...props} />
      </Suspense>
    </>
  );
}
