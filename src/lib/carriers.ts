// Carriers we dispatch with and their public tracking pages (research 2026-12-08, docs/dopravcovia). None of them
// pushes delivery events, so the admin enters the parcel number and the customer gets the link. The SPS link is
// undocumented (seen on their site), the GLS and Geis ones are published.

export const CARRIERS = ["GLS", "SPS", "Geis"] as const;

const TRACKING: Record<string, (n: string) => string> = {
  gls: (n) => `https://gls-group.com/SK/sk/sledovanie-zasielok/?match=${n}`,
  sps: (n) => `https://www.sps-sro.sk/moja-zasielka?shipment_id=${n}`,
  geis: (n) => `https://www.geis-group.sk/sk/detail-zasielky?packNumber=${n}`,
};

// Tracking page for a parcel number, or null for a carrier we do not know (the admin can paste a link by hand).
export function trackingUrlFor(carrier: string, trackingNumber: string): string | null {
  const number = trackingNumber.trim();
  const link = TRACKING[carrier.trim().toLowerCase().split(/\s+/)[0] ?? ""];
  if (!link || !/^[A-Za-z0-9-]{4,40}$/.test(number)) return null;
  return link(encodeURIComponent(number));
}
