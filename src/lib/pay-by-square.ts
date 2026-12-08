import "server-only";
import { CurrencyCode, encode, PaymentOptions } from "bysquare/pay";
import QRCode from "qrcode";
import type { BankAccount } from "./bank-transfer";

// PAY by square (Slovak Banking Association standard): the QR code every Slovak banking app scans into a
// filled-in payment order.

export interface TransferPayment {
  account: BankAccount;
  amountCents: number;
  variableSymbol: string;
  note: string;
}

// The text the QR code carries.
export function payBySquareString(p: TransferPayment): string {
  return encode({
    payments: [
      {
        type: PaymentOptions.PaymentOrder,
        amount: p.amountCents / 100,
        currencyCode: CurrencyCode.EUR,
        variableSymbol: p.variableSymbol,
        paymentNote: p.note,
        beneficiary: { name: p.account.beneficiary },
        bankAccounts: [{ iban: p.account.iban, ...(p.account.swift ? { bic: p.account.swift } : {}) }],
      },
    ],
  });
}

// The QR code as an inline SVG.
export async function payBySquareSvg(p: TransferPayment): Promise<string> {
  return QRCode.toString(payBySquareString(p), { type: "svg", errorCorrectionLevel: "M", margin: 2 });
}
