import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import Script from "next/script";
import "./globals.css";
// TEMP: Toaster commented out - testing if it causes webpack error (Session 5)
// import { Toaster } from "@/components/ui/toaster";
// HeaderNew: Full-featured header with dropdown menus (lucide-react migration complete)
import { HeaderNew } from "@/components/layout/HeaderNew";
import { Footer } from "@/components/layout/Footer";
import { generateHomepageMetadata } from "@/lib/seo/metadata";

// IPODhan Typography System (docs/design-system.md): IBM Plex Sans for text and headings,
// IBM Plex Mono for tickers and codes. The only place fonts are loaded.
const plexSans = IBM_Plex_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  preload: true,
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
  preload: false,
});

const homepageMetadata = generateHomepageMetadata();

export const metadata: Metadata = {
  ...homepageMetadata,
  // A page that sets no `alternates` of its own used to inherit the HOME page as its canonical
  // (A42, measured 14 Dec 2026 on about 20 pages). './' resolves against metadataBase and the
  // page's own path, so every page defaults to a canonical (and og:url) of itself.
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com'),
  alternates: { canonical: './' },
  openGraph: { ...homepageMetadata.openGraph, url: './' },
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'IPO Dhan',
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Get GA4 Measurement ID from environment variable
  const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;

  return (
    <html lang="en" suppressHydrationWarning>
      {GA_MEASUREMENT_ID && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
            strategy="afterInteractive"
          />
          <Script id="google-analytics" strategy="afterInteractive">
            {`
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('js', new Date());
              gtag('config', '${GA_MEASUREMENT_ID}', {
                page_path: window.location.pathname,
              });
            `}
          </Script>
        </>
      )}
      <body className={`${plexSans.variable} ${plexMono.variable} font-sans antialiased`}>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-md focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
        >
          Skip to main content
        </a>
        <div className="flex min-h-screen flex-col">
          {/* HeaderNew: Full dropdown menus for Mainboard IPOs, SME IPOs, Tools */}
          <HeaderNew />
          <main id="main-content" className="flex-1">
             {children}
          </main>
          <Footer />
        </div>
        {/* TEMP: Toaster commented out - testing if it causes webpack error (Session 5) */}
        {/* <Toaster /> */}
      </body>
    </html>
  );
}
