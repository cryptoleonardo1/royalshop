import { useId } from "react";
import Image from "next/image";
import Link from "next/link";
import type { ProductSummary } from "@/lib/catalog";
import { formatSpecValue } from "@/lib/format";
import { formatEur, netFromGross } from "@/lib/money";
import { AddToCartButton } from "./cart-buttons";
import { Placeholder } from "./placeholder";
import css from "./shop.module.css";

// Spec keys that tell the customer what an add-on is: a blade's material and size, a tripod's height, a staff's length.
const PICK_SPECS = ["material", "diameter_mm", "bore_mm", "pracovna_vyska", "dlzka"];

// Add-ons next to the buy box (and as the cart reminder): blades by the material they cut, or the parts and
// tripods the supplier names for this model.
export function AccessoryPicker({
  items,
  note,
  title = "Vyberte si diamantový kotúč",
}: {
  items: ProductSummary[];
  note: string;
  title?: string;
}) {
  const titleId = useId();
  return (
    <section className={css.picker} aria-labelledby={titleId}>
      <h2 id={titleId} className={css.pickerTitle}>
        {title}
      </h2>
      <p className={css.pickerNote}>{note}</p>
      <ul className={css.pickerList}>
        {items.map((a) => {
          const specs = PICK_SPECS.map((k) => a.specs.find((s) => s.key === k)).filter((s) => s != null);
          return (
            <li key={a.slug} className={css.pickerItem}>
              <Link href={`/produkt/${a.slug}`} className={css.pickerMedia} tabIndex={-1} aria-hidden="true">
                {a.image ? (
                  <Image src={a.image.path} alt="" fill sizes="96px" className={css.productImg} />
                ) : (
                  <Placeholder sku={a.sku} name={a.name} categorySlug={a.category.slug} />
                )}
              </Link>
              <div className={css.pickerBody}>
                <Link href={`/produkt/${a.slug}`} className={css.pickerName}>
                  {a.name}
                </Link>
                {specs.length > 0 && (
                  <p className={css.pickerSpecs}>{specs.map((s) => formatSpecValue(s.value, s.unit)).join(" · ")}</p>
                )}
              </div>
              <div className={css.pickerBuy}>
                <p className={css.pickerPrice}>{formatEur(netFromGross(a.priceGrossCents, a.vatRate))} bez DPH</p>
                <AddToCartButton
                  item={{ slug: a.slug, name: a.name, sku: a.sku, priceGrossCents: a.priceGrossCents, image: a.image?.path ?? null }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
