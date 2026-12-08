import { isValidIban } from "./iban";

// Payment by bank transfer (B2B, since 2026-12-07). The customer picks it in the checkout, the order waits in
// "pending_payment" and its page shows our account, the variable symbol and a PAY by square QR code. The money
// goes straight to our bank account (no Stripe, no fee); the admin records it with the step "Zaplatená"
// (provider bank_transfer) after seeing it on the account. No server imports: the checkout form reads this too.

export const PAYMENT_METHODS = ["card", "bank_transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

// How long we keep an unpaid transfer order before cancelling it (by hand in the admin).
export const TRANSFER_DUE_WORKDAYS = 5;

// Variable symbol = the digits of the order number ("OBJ26-00042" -> "2600042"); at most 10 digits.
export const variableSymbol = (orderNumber: string) => orderNumber.replace(/\D/g, "").slice(-10);

export interface BankAccount {
  iban: string; // no spaces
  swift: string | null;
  beneficiary: string;
}

// Our account for transfers, or null when the settings hold no valid IBAN (then transfers are not offered).
export function bankAccountOf(s: { iban: string | null; swift: string | null; companyName: string }): BankAccount | null {
  if (!s.iban || !isValidIban(s.iban)) return null;
  return { iban: s.iban.replace(/\s+/g, "").toUpperCase(), swift: s.swift?.trim() || null, beneficiary: s.companyName };
}
