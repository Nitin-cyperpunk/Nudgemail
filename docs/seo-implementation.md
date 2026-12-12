# Website SEO implementation

## Production URL and route inventory

The canonical production origin is `https://nudgemail.vercel.app`. The public App Router pages are `/`, `/privacy`, and `/terms`. Features, How It Works, Pricing, FAQ, and Contact are homepage sections or links; they are not separate routes. `/terms` explicitly says its terms are draft content, so it is `noindex, follow` and is not in the sitemap until finalized.

Only the homepage and Privacy Policy are currently included in the production sitemap. Metadata routes such as `/robots.txt`, `/sitemap.xml`, and the generated icons/social image are not HTML pages and are not sitemap entries.

## Metadata and canonicals

`apps/web/src/lib/seo.ts` centralizes the production origin, brand defaults, canonical URL helper, page metadata, robots directives, and website structured data. Public canonicals are built from the fixed production host, never from an incoming request host. `SITE_URL` is accepted only when it is an HTTPS root URL on `nudgemail.vercel.app`; invalid, preview, and arbitrary host values fall back to the production origin.

The root layout sets `metadataBase`, shared brand metadata, icon metadata, and one `WebSite` JSON-LD block. Each HTML page has a unique title, description, canonical, Open Graph data, and Twitter large-image card. The production homepage and privacy page are indexable. The draft Terms page remains followable but not indexable. Preview builds emit `noindex` metadata and an empty sitemap.

## Social image and icons

`apps/web/app/opengraph-image.tsx` generates a branded 1200 × 630 PNG using the existing NudgeMail brand mark. It uses the requested headline and product explanation and says “Coming soon”; it contains no invented customer metrics or testimonials. `apps/web/app/apple-icon.tsx` generates a 180 × 180 Apple touch icon from the same existing brand artwork. The existing `app/icon.png` remains the browser icon.

## Sitemap and robots

Next.js serves:

- `https://nudgemail.vercel.app/sitemap.xml` — the production homepage and Privacy Policy only, with no fabricated `lastModified` values.
- `https://nudgemail.vercel.app/robots.txt` — permits crawling of public paths and references the production sitemap.

Preview deployments do not publish production sitemap URLs. Robots rules are crawl guidance, not access control; preview deployments should also use Vercel deployment protection if they must remain private.

## Search Console verification

Set `GOOGLE_SITE_VERIFICATION` as a server-side Vercel environment variable for **Production** only. Its value is the verification token content provided by Search Console, not the entire HTML tag. It is omitted from metadata when unset, and is not included in client-side code or this repository. Redeploy production after setting or changing it.

Manual setup:

1. Open [Google Search Console](https://search.google.com/search-console/) and add the URL-prefix property `https://nudgemail.vercel.app`.
2. Choose HTML tag verification and copy only the `content` token value.
3. In Vercel, open the NudgeMail project’s **Settings → Environment Variables**. Add `GOOGLE_SITE_VERIFICATION` with that value for the **Production** environment. Keep the value private.
4. Confirm `SITE_URL` is `https://nudgemail.vercel.app` for the production deployment (the code also defaults safely to this canonical origin).
5. Redeploy the production site, then use Search Console’s **Verify** action.
6. After ownership is verified, submit `https://nudgemail.vercel.app/sitemap.xml` in Search Console’s Sitemaps section.
7. Check the URL Inspection report and indexing status later. Verification and sitemap submission do not guarantee indexing or rankings.

This repository does not create a Search Console property, verify ownership, submit a sitemap, or claim indexing has occurred.

## Local and Vercel configuration

See `apps/web/.env.example` for the two server-side variables. For local development, `SITE_URL` may remain set to the production origin for stable canonical tags; local/non-production output is marked `noindex`. Leave `GOOGLE_SITE_VERIFICATION` empty locally. Do not put the verification token in `NEXT_PUBLIC_*` variables.

In Vercel, set `SITE_URL=https://nudgemail.vercel.app` for production. Preview deployments are identified using Vercel’s `VERCEL_ENV` and receive `noindex` metadata plus an empty sitemap regardless of canonical settings. Configure deployment protection separately if preview URLs should not be publicly accessible.

## Structured data

The root layout emits one `WebSite` JSON-LD object with the site name, canonical URL, and product description. It does not assert ratings, pricing, download counts, public availability, addresses, or unsupported organization details. Validate the rendered data with Google’s [Rich Results Test](https://search.google.com/test/rich-results) and [Schema Markup Validator](https://validator.schema.org/) after deployment.

## Checks

Run from the repository root:

```bash
pnpm --filter @nudgemail/web typecheck
pnpm --filter @nudgemail/web lint
pnpm --filter @nudgemail/web build
pnpm --filter @nudgemail/web seo:check
```

`seo:check` serves the built site locally and checks rendered title/description uniqueness, canonical host, indexing directives, social metadata and image response dimensions, JSON-LD, internal homepage links, 404 behavior, sitemap, robots, and icons. After building with `VERCEL_ENV=preview`, run `pnpm --filter @nudgemail/web seo:check -- --preview` to verify preview expectations.

## Remaining editorial and production work

- Finalize and review the draft Terms of Service before making `/terms` indexable.
- Search Console verification and sitemap submission are manual deployment tasks.
- Confirm the deployed domain, page rendering, links, mobile layout, contrast, accessibility, and performance in production; a local production build cannot establish those live-site results.
- Add real product screenshots only when release-ready screenshots are available. Do not use generated Open Graph artwork as a product screenshot.
- Search indexing and rank are determined by search engines and cannot be guaranteed by metadata alone.
