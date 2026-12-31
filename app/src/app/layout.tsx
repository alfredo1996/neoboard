import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import {
  PRODUCT_NAME,
  PRODUCT_PITCH,
  PRODUCT_DESCRIPTION,
} from "@/lib/branding";
import "./globals.css";
import { withBase } from "@/lib/base-path";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXTAUTH_URL ?? "http://localhost:3000"),
  title: PRODUCT_NAME,
  description: PRODUCT_DESCRIPTION,
  icons: {
    icon: withBase("/logo.svg"),
    apple: withBase("/logo.svg"),
  },
  manifest: withBase("/site.webmanifest"),
  openGraph: {
    title: PRODUCT_NAME,
    description: PRODUCT_PITCH,
    images: [{ url: withBase("/og-image.svg"), width: 1200, height: 630 }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: PRODUCT_NAME,
    description: PRODUCT_PITCH,
    images: [withBase("/og-image.svg")],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=localStorage.getItem("neoboard-theme");var d=(p==="dark")||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.classList.add("dark")}catch(e){}})()`,
          }}
        />
      </head>
      {/* No font className here — the design system's self-hosted IBM Plex Sans is
          applied to `body` via the `font-body` token in globals.css, so we
          don't pull a second copy of the font from Google Fonts (#1059). */}
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
