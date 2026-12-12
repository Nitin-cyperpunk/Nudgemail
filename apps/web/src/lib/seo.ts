import type { Metadata } from "next";

const PRODUCTION_SITE_URL = "https://nudgemail.vercel.app";
const PRODUCTION_HOST = new URL(PRODUCTION_SITE_URL).hostname;

function getSiteUrl(): URL {
  const configuredUrl = process.env.SITE_URL?.trim();
  if (!configuredUrl) return new URL(PRODUCTION_SITE_URL);

  try {
    const parsed = new URL(configuredUrl);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname === PRODUCTION_HOST &&
      parsed.pathname === "/" &&
      !parsed.search &&
      !parsed.hash
    ) {
      return new URL(parsed.origin);
    }
  } catch {
    // A malformed or preview URL must never become the site's canonical host.
  }

  return new URL(PRODUCTION_SITE_URL);
}

export const seoConfig = {
  siteUrl: getSiteUrl(),
  siteName: "NudgeMail",
  brandDescription:
    "A privacy-first Gmail follow-up assistant for conversations you choose to track.",
  homeTitle: "NudgeMail — Gmail Follow-Up Reminders & Email Tracking",
  homeDescription:
    "Keep track of unanswered Gmail conversations, get timely follow-up reminders, and write personalized follow-ups with AI. Privacy-first and local-first.",
  socialImagePath: "/opengraph-image",
  socialImageAlt:
    "NudgeMail — Never let a conversation go cold. Gmail follow-up reminders, reply tracking and AI-assisted drafts.",
} as const;

export function canonicalUrl(pathname: string): string {
  return new URL(pathname.replace(/^\//, ""), `${seoConfig.siteUrl.toString().replace(/\/$/, "")}/`).toString();
}

export function isProductionDeployment(): boolean {
  return process.env.VERCEL_ENV === "production";
}

export function robotsMetadata(indexable = true): Metadata["robots"] {
  const allowIndexing = indexable && isProductionDeployment();
  return {
    index: allowIndexing,
    follow: true,
    googleBot: { index: allowIndexing, follow: true },
  };
}

export function pageMetadata({
  title,
  description,
  pathname,
  noindex = false,
  absoluteTitle = false,
}: {
  title: string;
  description: string;
  pathname: string;
  noindex?: boolean;
  absoluteTitle?: boolean;
}): Metadata {
  const url = canonicalUrl(pathname);
  const displayTitle = absoluteTitle ? title : `${title} | ${seoConfig.siteName}`;
  const image = {
    url: seoConfig.socialImagePath,
    width: 1200,
    height: 630,
    alt: seoConfig.socialImageAlt,
  };

  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: url },
    robots: robotsMetadata(!noindex),
    openGraph: {
      title: displayTitle,
      description,
      url,
      type: "website",
      siteName: seoConfig.siteName,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title: displayTitle,
      description,
      images: [image],
    },
  };
}

export function googleSiteVerification(): Metadata["verification"] | undefined {
  if (!isProductionDeployment()) return undefined;
  const token = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  return token ? { google: token } : undefined;
}

export const websiteStructuredData = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: seoConfig.siteName,
  url: canonicalUrl("/"),
  description: seoConfig.brandDescription,
};
