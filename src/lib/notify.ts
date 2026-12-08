import "server-only";

// Internal phone notifications for the team (Peter, Rudko) through a Telegram bot posting into one group chat.
// Setup: create a bot with @BotFather (token), add it to a group with the team, read the group's chat id
// (https://api.telegram.org/bot<token>/getUpdates after a message in the group), then set TELEGRAM_BOT_TOKEN and
// TELEGRAM_CHAT_ID in .env.local and Vercel. Without them nothing is sent (local dev, tests).
// Best effort: a failed notification never breaks the order flow, it is only logged.

const TIMEOUT_MS = 4000;

export const notificationsEnabled = () => Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

// Telegram HTML mode: only &, < and > need escaping.
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function notifyTeam(html: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) console.error(`Telegram notification failed: HTTP ${res.status} ${await res.text()}`);
  } catch (err) {
    console.error(`Telegram notification failed: ${(err as Error).message}`);
  }
}

// Link into the admin order detail (admin host ADMIN_HOST, e.g. admin.shop.royalstroje.sk; else the site URL).
export function adminOrderUrl(orderNumber: string): string {
  const host = process.env.ADMIN_HOST;
  const base = (host ? `https://${host}` : (process.env.NEXT_PUBLIC_SITE_URL ?? "")).replace(/\/$/, "");
  return `${base}/admin/objednavky/${encodeURIComponent(orderNumber)}`;
}
