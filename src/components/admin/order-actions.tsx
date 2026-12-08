"use client";

import { useActionState, useState, useTransition } from "react";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/order-state";
import {
  advanceOrder,
  cancelOrder,
  issueInvoiceNow,
  renderInvoicePdfAgain,
  saveAdminNote,
  type ActionState,
} from "@/lib/admin/order-actions";
import { B2B_ONLY } from "@/lib/shop-mode";
import { CARRIERS } from "@/lib/carriers";
import css from "./admin.module.css";

// What each next step means for the person clicking it. Steps in PASS_THROUGH_STATUSES ("confirmed", "tested")
// are never offered on their own: they run with the click that follows them (order-state.ts adminNextSteps).
const STEP_HINT: Partial<Record<OrderStatus, string>> = {
  pending_payment:
    "Dohodli ste sa so zákazníkom na platbe kartou na diaľku. Pošlite mu odkaz na objednávku (vyššie v tomto paneli), zaplatí na nej. Spotrebiteľ potom môže odstúpiť do 14 dní.",
  paid: "Zákazník zaplatil celú sumu mimo platobnej brány (v predajni alebo prevodom). Pri predaji v predajni vytlačte kúpnu zmluvu (Doklady na tlač) a dajte ju podpísať.",
  ordered_from_supplier: "Tovar je objednaný u dodávateľa.",
  received_at_branch:
    "Prišiel všetok tovar. Po jednotlivých dodávateľoch ho zapíšete v module Príjem tovaru (aj z mobilu), objednávka sa potom posunie sama.",
  shipped: "Tovar je skontrolovaný, zabalený a odovzdaný kuriérovi. Zákazník dostane e-mail s číslom zásielky.",
  out_for_delivery: "Tovar je skontrolovaný, zabalený a vezieme ho vlastným rozvozom. Zákazník dostane e-mail.",
  ready_for_pickup: "Tovar je skontrolovaný a pripravený na odber. Zákazník dostane e-mail.",
  delivered: B2B_ONLY
    ? "Zákazník tovar prevzal."
    : "Zákazník tovar prevzal. Spotrebiteľovi od tohto dňa plynie 14-dňová lehota na odstúpenie.",
  completed: "Objednávka je uzavretá.",
};

// Ordering from the suppliers also confirms the order (from "Zaplatená" in one click).
const ORDER_CONFIRMS_HINT =
  "Objednali ste tovar u dodávateľov a tí ho potvrdili. Týmto krokom objednávku zároveň potvrdzujete: vystaví sa faktúra a zákazník dostane e-mail „Potvrdenie objednávky“ s faktúrou.";

export interface StepSupplier {
  id: string;
  name: string;
}

function Message({ state }: { state: ActionState }) {
  if (!state?.message) return null;
  return (
    <p className={css.msg} data-ok={state.ok ? "true" : undefined} role={state.ok ? "status" : "alert"}>
      {state.message}
    </p>
  );
}

const todayBratislava = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bratislava", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

function StepForm({
  orderId,
  from,
  to,
  blocked,
  person,
  transfer,
  suppliers,
  onResult,
}: {
  orderId: string;
  from: OrderStatus;
  to: OrderStatus;
  blocked?: string;
  person: boolean;
  // the customer chose payment by bank transfer in the checkout
  transfer?: boolean;
  suppliers: StepSupplier[];
  onResult: (r: ActionState) => void;
}) {
  // A successful step re-renders the page with the next status and this form unmounts with it, so a success
  // message (invoice issued, order complete) is reported up to NextSteps, which stays mounted. Errors stay here.
  const [error, setError] = useState<ActionState>();
  const [pending, start] = useTransition();
  const action = (form: FormData) =>
    start(async () => {
      const r = await advanceOrder(undefined, form);
      setError(r?.ok ? undefined : r);
      onResult(r?.ok ? r : undefined);
    });
  return (
    <form action={action} className={css.form}>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
      <p className={`${css.small} ${css.muted}`} style={{ margin: 0 }}>
        {to === "ordered_from_supplier" && from === "paid" ? ORDER_CONFIRMS_HINT : STEP_HINT[to]}
      </p>
      {to === "paid" && (
        <>
          <label className={css.field}>
            Spôsob platby
            <select className={css.input} name="provider" required defaultValue={transfer ? "bank_transfer" : ""}>
              <option value="" disabled>
                Vyberte…
              </option>
              <option value="card_terminal">Karta v predajni (terminál)</option>
              <option value="cash">Hotovosť v predajni</option>
              <option value="bank_transfer">Bankový prevod</option>
            </select>
          </label>
          {person && (
            <label className={css.check}>
              <input type="checkbox" name="onPremises" />
              <span>
                Kúpnu zmluvu zákazník uzavrel osobne v predajni (podpísal ju tu). Zákonné odstúpenie do 14 dní sa potom
                nevzťahuje. Nezaškrtávajte, ak sa kúpa dohodla len telefonicky alebo e-mailom.
              </span>
            </label>
          )}
          <label className={css.field}>
            Dohodnutý termín odovzdania (ak stroj nie je skladom)
            <input className={css.input} type="date" name="handoverDate" min={todayBratislava()} />
          </label>
        </>
      )}
      {to === "ordered_from_supplier" && (
        <>
          {/* one reference per supplier: the Príjem tovaru screen shows it next to the goods */}
          {(suppliers.length ? suppliers : [{ id: "", name: "" }]).map((s) => (
            <label key={s.id || "one"} className={css.field}>
              {s.name ? `Číslo objednávky u dodávateľa ${s.name}` : "Číslo objednávky u dodávateľa"}
              <input className={css.input} name={s.id ? `reference:${s.id}` : "reference"} />
            </label>
          ))}
          <label className={css.field}>
            Očakávané dodanie na pobočku
            <input className={css.input} type="date" name="expectedAt" min={todayBratislava()} />
          </label>
        </>
      )}
      {to === "shipped" && (
        <div className={css.formRow}>
          <label className={css.field}>
            Dopravca
            <input className={css.input} name="carrier" required list="carriers" placeholder="GLS, SPS, Geis…" />
            <datalist id="carriers">
              {CARRIERS.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <label className={css.field}>
            Číslo zásielky
            <input className={css.input} name="trackingNumber" />
          </label>
          <label className={css.field}>
            Odkaz na sledovanie (pri GLS, SPS a Geis sa doplní sám)
            <input className={css.input} type="url" name="trackingUrl" />
          </label>
        </div>
      )}
      {to === "delivered" && (
        <label className={css.field}>
          Dátum prevzatia zákazníkom
          <input className={css.input} type="date" name="deliveredAt" defaultValue={todayBratislava()} max={todayBratislava()} required />
        </label>
      )}
      <label className={css.field}>
        Poznámka do histórie (nepovinná)
        <input className={css.input} name="note" />
      </label>
      <Message state={error} />
      <button type="submit" className={css.btn} disabled={pending || Boolean(blocked)} title={blocked}>
        {pending ? "Ukladám…" : `→ ${ORDER_STATUS_LABELS[to]}`}
      </button>
      {blocked && <p className={`${css.small} ${css.muted}`} style={{ margin: 0 }}>{blocked}</p>}
    </form>
  );
}

export function NextSteps({
  orderId,
  status,
  next,
  completeBlocked,
  person,
  transfer,
  suppliers,
}: {
  orderId: string;
  status: OrderStatus;
  next: OrderStatus[];
  completeBlocked?: string;
  person: boolean;
  transfer?: boolean;
  suppliers: StepSupplier[];
}) {
  const [done, setDone] = useState<ActionState>();
  const steps = next.filter((s) => s !== "cancelled");
  return (
    <div className={css.stack}>
      {done?.message && <Message state={done} />}
      {steps.length === 0 && <p className={`${css.muted} ${css.small}`} style={{ margin: 0 }}>Žiadny ďalší krok.</p>}
      {steps.map((to) => (
        <StepForm
          key={to}
          orderId={orderId}
          from={status}
          to={to}
          person={person}
          transfer={transfer}
          suppliers={suppliers}
          onResult={setDone}
          blocked={to === "completed" ? completeBlocked : undefined}
        />
      ))}
    </div>
  );
}

export function CancelOrder({ orderId, status, refundText }: { orderId: string; status: OrderStatus; refundText: string }) {
  const [state, action, pending] = useActionState(cancelOrder, undefined);
  return (
    <details className={css.danger}>
      <summary>Zrušiť objednávku</summary>
      <form action={action} className={css.form} style={{ marginTop: 10 }}>
        <input type="hidden" name="orderId" value={orderId} />
        <input type="hidden" name="from" value={status} />
        <label className={css.field}>
          Dôvod (uloží sa do histórie)
          <input className={css.input} name="reason" required placeholder="napr. dodávateľ nemá stroj na sklade" />
        </label>
        <label className={css.check}>
          <input type="checkbox" name="confirm" required />
          <span>{refundText}</span>
        </label>
        <Message state={state} />
        <button type="submit" className={`${css.btn} ${css.btnDanger}`} disabled={pending}>
          {pending ? "Ruším…" : "Zrušiť objednávku"}
        </button>
      </form>
    </details>
  );
}

export function AdminNote({ orderId, note }: { orderId: string; note: string | null }) {
  const [state, action, pending] = useActionState(saveAdminNote, undefined);
  return (
    <form action={action} className={css.form}>
      <input type="hidden" name="orderId" value={orderId} />
      <textarea className={css.textarea} name="adminNote" defaultValue={note ?? ""} aria-label="Interná poznámka" placeholder="Vidí ju iba administrácia." />
      <Message state={state} />
      <button type="submit" className={`${css.btn} ${css.btnGhost}`} disabled={pending}>
        {pending ? "Ukladám…" : "Uložiť poznámku"}
      </button>
    </form>
  );
}

export function IssueInvoice({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(issueInvoiceNow, undefined);
  return (
    <form action={action} className={css.form}>
      <input type="hidden" name="orderId" value={orderId} />
      <Message state={state} />
      <button type="submit" className={`${css.btn} ${css.btnGhost}`} disabled={pending}>
        {pending ? "Vystavujem…" : "Vystaviť faktúru"}
      </button>
    </form>
  );
}

export function RetryInvoicePdf({ invoiceId }: { invoiceId: string }) {
  const [state, action, pending] = useActionState(renderInvoicePdfAgain, undefined);
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <button type="submit" className={`${css.btn} ${css.btnGhost}`} disabled={pending}>
        {pending ? "Vytváram…" : "Vytvoriť PDF"}
      </button>
      <Message state={state} />
    </form>
  );
}
