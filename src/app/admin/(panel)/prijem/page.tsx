import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { listIncoming } from "@/lib/admin/receiving-data";
import { LiveOrders } from "@/components/admin/live-orders";
import { ReceiveButton, ReceiveLog } from "@/components/admin/receive-button";
import { fmtDate } from "@/components/admin/badges";
import css from "@/components/admin/admin.module.css";

export const metadata: Metadata = { title: "Príjem tovaru" };

// Built for a phone at the branch: one card per supplier order, the lines to check, one button.
async function Incoming() {
  const suppliers = await listIncoming();
  if (suppliers.length === 0) {
    return (
      <div className={css.panel}>
        <p className={css.empty}>Nič nečakáme. Objednávky u dodávateľov sa tu objavia po kroku „Objednané u dodávateľa“.</p>
      </div>
    );
  }
  return (
    <div className={css.stack}>
      {suppliers.map((s) => (
        <section key={s.id} className={css.panel}>
          <div className={css.panelHead}>
            <h2 className={css.panelTitle}>
              {s.name} <span className={css.muted}>· {s.orders.length}</span>
            </h2>
          </div>
          <ul className={css.incoming}>
            {s.orders.map((o) => (
              <li key={o.id} className={css.incomingItem}>
                <div className={css.incomingHead}>
                  <Link href={`/admin/objednavky/${encodeURIComponent(o.orderNumber)}`} className={css.rowLink}>
                    {o.orderNumber}
                  </Link>
                  <span className={css.wrapCell}>{o.customer}</span>
                </div>
                <p className={`${css.small} ${css.muted}`} style={{ margin: 0 }}>
                  {o.reference ? `u dodávateľa č. ${o.reference} · ` : ""}objednané {fmtDate(o.orderedAt)}
                  {o.expectedAt && ` · očakávané ${fmtDate(`${o.expectedAt}T12:00:00Z`)}`}
                  {o.othersOpen > 0 && ` · čaká sa aj na ${o.othersOpen === 1 ? "ďalšieho dodávateľa" : `${o.othersOpen} ďalších dodávateľov`}`}
                </p>
                <ul className={css.incomingLines}>
                  {o.lines.map((l, i) => (
                    <li key={i}>
                      <strong>{l.quantity}×</strong> {l.sku && <span className={css.mono}>{l.sku}</span>} {l.name}
                    </li>
                  ))}
                </ul>
                <ReceiveButton supplierOrderId={o.id} last={o.othersOpen === 0} label={`${o.orderNumber} · ${s.name}`} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default function IncomingPage() {
  return (
    <>
      <header className={css.head}>
        <div>
          <h1 className={css.title}>Príjem tovaru</h1>
          <p className={css.sub}>
            Keď príde tovar, skontrolujte kusy a ťuknite „Prišlo“. Keď je celá objednávka na pobočke, posunie sa sama a
            tím dostane správu.
          </p>
        </div>
        <LiveOrders />
      </header>
      <ReceiveLog>
        <Suspense fallback={<p className={css.muted}>Načítavam…</p>}>
          <Incoming />
        </Suspense>
      </ReceiveLog>
    </>
  );
}
