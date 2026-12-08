"use client";

import { createContext, useCallback, useContext, useState, useTransition, type ReactNode } from "react";
import { receiveSupplierOrder, type ReceiveState } from "@/lib/admin/receiving-actions";
import css from "./admin.module.css";

// A received card leaves the list as soon as the page refreshes, so the result of "Prišlo" is shown in a log above
// the list (ReceiveLog stays mounted across refreshes), newest first.

interface Entry {
  id: number;
  label: string;
  state: NonNullable<ReceiveState>;
}

const LogContext = createContext<(label: string, state: NonNullable<ReceiveState>) => void>(() => {});

export function ReceiveLog({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const push = useCallback(
    (label: string, state: NonNullable<ReceiveState>) =>
      setEntries((prev) => [{ id: Date.now() + Math.random(), label, state }, ...prev].slice(0, 5)),
    [],
  );
  return (
    <LogContext.Provider value={push}>
      {entries.length > 0 && (
        <div className={css.stack} aria-live="polite" style={{ marginBottom: 16 }}>
          {entries.map((e) => (
            <p key={e.id} className={css.msg} data-ok={e.state.ok ? "true" : undefined}>
              <strong>{e.label}:</strong> {e.state.message}
            </p>
          ))}
        </div>
      )}
      {children}
    </LogContext.Provider>
  );
}

// "Prišlo" on the Príjem tovaru screen: big enough for a thumb.
export function ReceiveButton({ supplierOrderId, last, label }: { supplierOrderId: string; last: boolean; label: string }) {
  const push = useContext(LogContext);
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);
  const action = (form: FormData) =>
    start(async () => {
      const r = (await receiveSupplierOrder(undefined, form)) ?? { message: "Nepodarilo sa uložiť." };
      if (r.ok) setDone(true);
      push(label, r);
    });
  return (
    <form action={action} className={css.receiveForm}>
      <input type="hidden" name="supplierOrderId" value={supplierOrderId} />
      <button type="submit" className={`${css.btn} ${css.receiveBtn}`} disabled={pending || done}>
        {pending ? "Ukladám…" : done ? "Prijaté" : last ? "Prišlo, objednávka je kompletná" : "Prišlo"}
      </button>
    </form>
  );
}
