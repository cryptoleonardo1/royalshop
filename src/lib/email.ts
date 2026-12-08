import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Transactional e-mail through the Resend HTTP API (no SDK). RESEND_API_KEY + EMAIL_FROM (a sender on a domain
// verified in Resend, e.g. "Royal Shop <shop@royalstroje.sk>"). Without them nothing is sent and the attempt is
// logged as skipped. Every attempt goes to notifications_log. Best effort: a failed e-mail never breaks the
// order flow; the admin sees it in the log.

export interface Attachment {
  filename: string;
  content: Buffer;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Attachment[];
  replyTo?: string | null;
  template: string; // for notifications_log
  orderId?: string | null;
}

export const emailEnabled = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

export async function sendEmail(db: SupabaseClient, mail: OutgoingEmail): Promise<boolean> {
  const log = (status: string, error: string | null = null) =>
    db.from("notifications_log").insert({
      channel: "email",
      recipient: mail.to,
      template: mail.template,
      order_id: mail.orderId ?? null,
      status,
      error,
    });

  if (!emailEnabled()) {
    await log("skipped", "RESEND_API_KEY / EMAIL_FROM not set");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [mail.to],
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
        ...(mail.attachments?.length
          ? { attachments: mail.attachments.map((a) => ({ filename: a.filename, content: a.content.toString("base64") })) }
          : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text();
      await log("failed", `HTTP ${res.status}: ${body.slice(0, 500)}`);
      return false;
    }
    await log("sent");
    return true;
  } catch (err) {
    await log("failed", (err as Error).message);
    return false;
  }
}
