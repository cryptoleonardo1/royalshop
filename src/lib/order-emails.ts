import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import QRCode from "qrcode";
import { formatEur } from "./money";
import { bankAccountOf, TRANSFER_DUE_WORKDAYS, variableSymbol, type BankAccount } from "./bank-transfer";
import { formatIban } from "./iban";
import { getShopSettings, type ShopSettings } from "./catalog";
import { ORDER_DETAIL_SELECT, toOrderDetail, type OrderDetail } from "./order-detail";
import { payBySquareString } from "./pay-by-square";
import { DELIVERY_MAX_WORKDAYS } from "./legal";
import { sendEmail, type Attachment } from "./email";

// E-mails to the customer along the order (B2B, payment by bank transfer):
//   created     order received + payment details (QR code as an attachment)
//   paid        payment received, availability being confirmed
//   confirmed   order confirmed = contract, invoice PDF attached
//   shipped     handed to the carrier (tracking) / out_for_delivery / ready_for_pickup
//   cancelled   cancelled, refund note
export type OrderEmailKind = "created" | "paid" | "confirmed" | "shipped" | "own_delivery" | "ready_for_pickup" | "cancelled";

export interface EmailContext {
  order: OrderDetail;
  settings: Pick<ShopSettings, "companyName" | "email" | "phone" | "pickupAddress" | "pickupHours">;
  bank: BankAccount | null;
  orderUrl: string;
}

const h = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function itemsTable(o: OrderDetail): string {
  const rows = o.items
    .map(
      (i) =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #ddd">${i.quantity}× ${h(i.name)}${i.sku ? `<br><span style="color:#666;font-size:12px">kód ${h(i.sku)}</span>` : ""}</td><td style="padding:6px 0;border-bottom:1px solid #ddd;text-align:right;white-space:nowrap">${formatEur(i.lineGrossCents)}</td></tr>`,
    )
    .join("");
  const ship = `<tr><td style="padding:6px 0">Doprava</td><td style="padding:6px 0;text-align:right">${o.shippingPriceCents === 0 ? "zdarma" : formatEur(o.shippingPriceCents)}</td></tr>`;
  const total = `<tr><td style="padding:6px 0"><b>Spolu s DPH</b></td><td style="padding:6px 0;text-align:right"><b>${formatEur(o.totalGrossCents)}</b></td></tr>`;
  return `<table style="width:100%;border-collapse:collapse;font-size:14px">${rows}${ship}${total}</table>`;
}

function paymentBlock(o: OrderDetail, bank: BankAccount): { html: string; text: string } {
  const vs = variableSymbol(o.orderNumber);
  const rows: [string, string][] = [
    ["Príjemca", bank.beneficiary],
    ["IBAN", formatIban(bank.iban)],
    ...(bank.swift ? ([["BIC / SWIFT", bank.swift]] as [string, string][]) : []),
    ["Suma", formatEur(o.totalGrossCents)],
    ["Variabilný symbol", vs],
  ];
  return {
    html: `<table style="border-collapse:collapse;font-size:15px;margin:12px 0">${rows
      .map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;color:#666">${k}</td><td style="padding:3px 0"><b>${h(v)}</b></td></tr>`)
      .join("")}</table>`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"),
  };
}

// Subject + body of one e-mail. Pure (no I/O), so it is tested directly.
export function orderEmailContent(kind: OrderEmailKind, ctx: EmailContext): { subject: string; html: string; text: string } {
  const { order: o, settings: s, bank, orderUrl } = ctx;
  const n = o.orderNumber;
  const contact = [s.phone, s.email].filter(Boolean).join(", ");
  const paras: string[] = [];
  let subject = "";
  let extraHtml = "";
  let extraText = "";

  switch (kind) {
    case "created": {
      subject = `Objednávka ${n}: údaje na platbu`;
      paras.push(`Ďakujeme za objednávku ${n}. Prijali sme ju a čaká na platbu prevodom.`);
      if (bank) {
        const pay = paymentBlock(o, bank);
        extraHtml = pay.html;
        extraText = pay.text;
        paras.push(
          "QR kód v prílohe naskenujete v bankovej aplikácii a údaje sa vyplnia samy. Zvoľte okamžitú platbu, pripíše sa do niekoľkých sekúnd.",
          `Po pripísaní platby overíme dostupnosť u dodávateľa, objednávku potvrdíme a pošleme faktúru. Neuhradenú objednávku po ${TRANSFER_DUE_WORKDAYS} pracovných dňoch zrušíme.`,
        );
      }
      paras.push("Tento e-mail je potvrdením o doručení objednávky, nie jej prijatím. Kúpna zmluva vzniká až e-mailom „Potvrdenie objednávky“.");
      break;
    }
    case "paid":
      subject = `Objednávka ${n}: platbu sme prijali`;
      paras.push(
        `Platbu ${formatEur(o.totalGrossCents)} za objednávku ${n} sme prijali. Teraz overujeme dostupnosť u dodávateľa, zvyčajne do 1 pracovného dňa. Ak tovar dostupný nebude, celú sumu vám vrátime na účet.`,
      );
      break;
    case "confirmed":
      subject = `Potvrdenie objednávky ${n}`;
      paras.push(
        `Objednávku ${n} potvrdzujeme. Týmto e-mailom vzniká kúpna zmluva podľa obchodných podmienok, ktoré ste prijali pri objednávke. Faktúru (daňový doklad) nájdete v prílohe.`,
        `Tovar sme objednali u dodávateľa. Doručíme ho najneskôr do ${DELIVERY_MAX_WORKDAYS} pracovných dní od potvrdenia objednávky${o.estimatedDeliveryDate ? `, predpokladane ${new Date(`${o.estimatedDeliveryDate}T12:00:00Z`).toLocaleDateString("sk-SK")}` : ""}. O odoslaní vám dáme vedieť.`,
      );
      break;
    case "shipped": {
      subject = `Objednávka ${n} je na ceste`;
      const sh = o.shipments[0];
      paras.push(
        `Objednávku ${n} sme odovzdali dopravcovi${sh ? ` ${sh.carrier}` : ""}.${sh?.trackingNumber ? ` Číslo zásielky: ${sh.trackingNumber}.` : ""}`,
      );
      if (sh?.trackingUrl) {
        extraHtml = `<p><a href="${h(sh.trackingUrl)}">Sledovať zásielku</a></p>`;
        extraText = `Sledovanie: ${sh.trackingUrl}`;
      }
      paras.push("Pri prevzatí prosím skontrolujte obal. Zjavné poškodenie zapíšte do dokladu dopravcu a dajte nám vedieť najneskôr do 2 pracovných dní.");
      break;
    }
    case "own_delivery":
      subject = `Objednávka ${n} je na ceste`;
      paras.push(`Objednávku ${n} vezieme vlastným autom. Vodič vám pred príchodom zavolá.`);
      break;
    case "ready_for_pickup":
      subject = `Objednávka ${n} je pripravená na odber`;
      paras.push(
        `Objednávku ${n} si môžete vyzdvihnúť${s.pickupAddress ? ` na adrese ${s.pickupAddress}` : " v našej predajni"}${s.pickupHours ? `, ${s.pickupHours}` : ""}. Uveďte číslo objednávky.`,
      );
      break;
    case "cancelled":
      subject = `Objednávka ${n} je zrušená`;
      paras.push(
        o.paid
          ? `Objednávku ${n} sme zrušili. Zaplatenú sumu vám vrátime prevodom na účet, z ktorého ste platili, do 2 pracovných dní.`
          : `Objednávku ${n} sme zrušili. Nič neplatíte.`,
      );
      break;
  }

  if (contact) paras.push(`Otázky? Odpovedzte na tento e-mail alebo volajte ${contact}.`);
  const showItems = kind === "created" || kind === "confirmed";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#161614;max-width:600px;line-height:1.5">
<p style="font-size:13px;color:#666;margin:0 0 8px">${h(s.companyName)} · objednávka ${h(n)}</p>
<h1 style="font-size:20px;margin:0 0 16px">${h(subject)}</h1>
<p>${h(paras[0])}</p>
${extraHtml}
${paras
  .slice(1)
  .map((p) => `<p>${h(p)}</p>`)
  .join("\n")}
${showItems ? itemsTable(o) : ""}
<p style="margin-top:20px"><a href="${h(orderUrl)}" style="background:#161614;color:#fff;padding:10px 16px;text-decoration:none;display:inline-block">Stav objednávky</a></p>
</div>`;
  const text = [subject, "", paras[0], ...(extraText ? ["", extraText] : []), "", ...paras.slice(1), "", `Stav objednávky: ${orderUrl}`].join("\n");
  return { subject, html, text };
}

async function invoiceAttachment(db: SupabaseClient, orderId: string): Promise<Attachment | null> {
  const { data: inv } = await db
    .from("invoices")
    .select("invoice_number, pdf_path")
    .eq("order_id", orderId)
    .eq("type", "invoice")
    .neq("status", "draft")
    .not("pdf_path", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!inv?.pdf_path) return null;
  const { data: file } = await db.storage.from("documents").download(inv.pdf_path);
  if (!file) return null;
  return { filename: `faktura-${inv.invoice_number}.pdf`, content: Buffer.from(await file.arrayBuffer()) };
}

export async function sendOrderEmail(db: SupabaseClient, orderId: string, kind: OrderEmailKind): Promise<boolean> {
  try {
    const [{ data, error }, settings] = await Promise.all([
      db.from("orders").select(ORDER_DETAIL_SELECT).eq("id", orderId).maybeSingle(),
      getShopSettings(),
    ]);
    if (error || !data) throw new Error(error?.message ?? "order not found");
    const order = toOrderDetail(data);
    const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
    const bank = bankAccountOf(settings);
    const content = orderEmailContent(kind, {
      order,
      settings,
      bank,
      orderUrl: `${site}/objednavka/${encodeURIComponent(order.orderNumber)}?t=${order.accessToken}`,
    });
    const attachments: Attachment[] = [];
    if (kind === "created" && bank) {
      const qr = payBySquareString({
        account: bank,
        amountCents: order.totalGrossCents,
        variableSymbol: variableSymbol(order.orderNumber),
        note: `Objednavka ${order.orderNumber}`,
      });
      attachments.push({ filename: `platba-${order.orderNumber}.png`, content: await QRCode.toBuffer(qr, { type: "png", width: 480, margin: 2 }) });
    }
    if (kind === "confirmed") {
      const pdf = await invoiceAttachment(db, orderId);
      if (pdf) attachments.push(pdf);
    }
    return await sendEmail(db, {
      to: order.email,
      ...content,
      attachments,
      replyTo: settings.email,
      template: `order_${kind}`,
      orderId,
    });
  } catch (err) {
    console.error(`Order e-mail ${kind} for ${orderId} failed: ${(err as Error).message}`);
    return false;
  }
}
