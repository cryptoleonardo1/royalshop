import type { Metadata } from "next";
import "./globals.css";

const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Royal Shop – stavebné stroje a náradie pre profesionálov",
    template: "%s | Royal Shop",
  },
  description:
    "Stavebné stroje, elektrické a ručné náradie a meracia technika od overených značiek. E-shop pre firmy a živnostníkov, ceny bez DPH, osobný odber v Boldogu pri Senci.",
  // Demo phase: keep the whole site out of search engines until launch.
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="sk" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
