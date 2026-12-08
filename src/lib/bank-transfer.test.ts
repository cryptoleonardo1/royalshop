import { describe, expect, it, vi } from "vitest";
import { decode } from "bysquare/pay";
import { bankAccountOf, variableSymbol } from "./bank-transfer";
import { formatIban, isValidIban } from "./iban";
import { parseCheckout } from "./checkout-schema";

vi.mock("server-only", () => ({}));

const IBAN = "SK9611000000002918599669";

describe("payment by bank transfer", () => {
  it("takes the variable symbol from the digits of the order number", () => {
    expect(variableSymbol("OBJ26-00042")).toBe("2600042");
    expect(variableSymbol("OBJ26-00042")).toMatch(/^\d{1,10}$/);
  });

  it("offers a transfer only with a valid IBAN in the settings", () => {
    expect(bankAccountOf({ iban: null, swift: null, companyName: "Royal Stroje s. r. o." })).toBeNull();
    expect(bankAccountOf({ iban: "SK00 0900 0000 0000 0000 0000", swift: null, companyName: "X" })).toBeNull();
    expect(bankAccountOf({ iban: "SK96 1100 0000 0029 1859 9669", swift: " TATRSKBX ", companyName: "Royal Stroje s. r. o." })).toEqual({
      iban: IBAN,
      swift: "TATRSKBX",
      beneficiary: "Royal Stroje s. r. o.",
    });
    expect(isValidIban(IBAN)).toBe(true);
    expect(formatIban(IBAN)).toBe("SK96 1100 0000 0029 1859 9669");
  });

  it("encodes a PAY by square code that decodes back to the same payment", async () => {
    const { payBySquareSvg, payBySquareString } = await import("./pay-by-square");
    const payment = {
      account: { iban: IBAN, swift: "TATRSKBX", beneficiary: "Royal Stroje s. r. o." },
      amountCents: 61500,
      variableSymbol: "2600042",
      note: "Objednavka OBJ26-00042",
    };
    const model = decode(payBySquareString(payment));
    const p = model.payments[0];
    expect(p.amount).toBe(615);
    expect(p.currencyCode).toBe("EUR");
    expect(p.variableSymbol).toBe("2600042");
    expect(p.bankAccounts[0].iban).toBe(IBAN);
    expect(p.beneficiary?.name).toBe("Royal Stroje s. r. o.");
    expect(await payBySquareSvg(payment)).toMatch(/^<svg/);
  });

  it("defaults the checkout to card and accepts a transfer", () => {
    const form = (extra: Record<string, string>) => {
      const f = new FormData();
      const base: Record<string, string> = {
        customerType: "company", firstName: "Ján", lastName: "Novák", email: "jan@firma.sk", phone: "+421 900 123 456",
        street: "Hlavná 1", city: "Senec", zip: "90301", companyName: "Firma s. r. o.", ico: "12345678", dic: "1234567890",
        shippingMethod: "courier", terms: "on", lines: JSON.stringify([{ slug: "x", quantity: 1 }]),
      };
      for (const [k, v] of Object.entries({ ...base, ...extra })) f.set(k, v);
      return f;
    };
    const card = parseCheckout(form({}));
    expect(card.ok && card.data.paymentMethod).toBe("card");
    const transfer = parseCheckout(form({ paymentMethod: "bank_transfer" }));
    expect(transfer.ok && transfer.data.paymentMethod).toBe("bank_transfer");
    expect(parseCheckout(form({ paymentMethod: "cash" })).ok).toBe(false);
  });
});
