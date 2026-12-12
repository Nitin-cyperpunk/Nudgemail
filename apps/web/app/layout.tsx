import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/react";
import "aos/dist/aos.css";
import "./styles.css";
import ScrollEffects from "./ScrollEffects";
import {
  canonicalUrl,
  googleSiteVerification,
  pageMetadata,
  robotsMetadata,
  seoConfig,
  websiteStructuredData,
} from "../src/lib/seo";

const verification = googleSiteVerification();

export const metadata: Metadata = {
  ...pageMetadata({
    title: seoConfig.homeTitle,
    description: seoConfig.homeDescription,
    pathname: "/",
    absoluteTitle: true,
  }),
  metadataBase: seoConfig.siteUrl,
  title: { default: seoConfig.homeTitle, template: "%s | NudgeMail" },
  alternates: { canonical: canonicalUrl("/") },
  robots: robotsMetadata(),
  ...(verification ? { verification } : {}),
  icons: {
    icon: "/icon.png",
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
  },
};

const structuredDataJson = JSON.stringify(websiteStructuredData).replace(/</g, "\\u003c");

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" suppressHydrationWarning><body>{children}<ScrollEffects /><Analytics framework="next" /><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredDataJson }} /></body></html>;
}
