# NudgeMail production audit

Audit date: 2026-12-12 (Asia/Kolkata). Scope: current checkout at `D:\NudgeMail`; code review, automated checks, current generated build and package review. Live Google, Chrome Web Store, and production website account checks were not available.

## Phase-by-phase findings

Status describes evidence, not code presence. Mock-based tests support implementation confidence but do not prove live service behavior.

| Area | Status | Evidence and result |
|---|---|---|
| Phase 1 — workspace and foundation | PARTIAL | Root PNPM workspace has only `apps/*`; web and extension are independent workspaces. No `packages/shared` exists. Lockfile install and builds are checked below. Onboarding and local settings are implemented. No live extension UI/Chrome manual check was performed. |
| Phase 2 — Google OAuth | NOT TESTED | `auth/google.ts` uses `chrome.identity.getAuthToken`, validates manifest scope, checks Gmail profile and retries 401 once; mocked tests cover token handling and storage. Production OAuth client and real authorized test account were not available. OAuth consent remains subject to Google verification. |
| Phase 3 — sent discovery | NOT TESTED | `gmail/discovery/scan.ts` paginates and persists bounded progress; client requests metadata and normalizer excludes bodies/snippets. Discovery tests pass with mocked API responses. No live Gmail scan was run. |
| Phase 4 — reply detection | NOT TESTED | `replyDetection/classifier.ts` distinguishes sent/inbound, per-recipient state, automation/bounce signals and `internalDate`; mocked classification tests pass. Alias/forwarding ambiguity remains. No live thread check was run. |
| Phase 5 — reminders | NOT TESTED | Follow-up engine/repository implement per-recipient due state, snooze/close/reopen and one alarm; service re-verifies before notifying. Mocked tests pass. Real alarms/notifications and quiet-hours behavior were not checked in Chrome. |
| Phase 6 — Gemini BYOK | NOT TESTED | `@google/genai` Interactions provider uses `store: false`; background service gates requests on explicit preview approval and retrieves Gmail content only on writer action. Mocked tests pass. A current published model ID replaced the unsupported configured ID; no user key was used, so a real request remains unverified. |
| Phase 7 — Gmail drafts | NOT TESTED | Draft service uses incremental read+compose authorization, validates recipients and thread metadata, constructs plain-text MIME, persists body-free operation metadata, and calls only `drafts.create`. Mock tests pass. No real draft was created. |
| No-send boundary | PASS (source/tests) | Code search and tests show no `drafts.send`, `messages.send`, or Gmail send endpoint in the extension. Gmail `gmail.compose` nevertheless grants send capability at Google’s authorization layer; the no-send guarantee is an application behavior, not a scope restriction. |
| Website and disclosures | PARTIAL | Home, privacy, terms, robots, sitemap, metadata and footer exist. Copy was inconsistent with Phases 6–7 and has been aligned. Limited Use statement added. Website builds/typechecks/lints; no production deployment, link crawl, browser console, mobile viewport, contrast, or assistive-technology review was performed. |
| Chrome Web Store preparation | PARTIAL | Manifest, icons and listing guidance are available. Screenshots/promotional artwork, live listing metadata and actual reviewer approval are not evidenced. No store submission was made. |

## Automated checks

Final verification outcomes from the release audit:

- `pnpm install --frozen-lockfile`: passed after override/lockfile update.
- `pnpm --filter @nudgemail/extension typecheck`: passed.
- `pnpm --filter @nudgemail/extension test`: passed, 103 tests, 0 failures after updating expected model fixtures.
- `pnpm --filter @nudgemail/web typecheck`: passed.
- `pnpm --filter @nudgemail/extension lint` and `pnpm --filter @nudgemail/web lint`: passed.
- `pnpm audit --prod`: passed with no known vulnerabilities after PostCSS override.
- Full `pnpm audit`: one low-severity advisory remains in dev-only `minimatch@11.0.9` via TypeScript ESLint tooling; no high/moderate/critical findings remain. It is not in the extension runtime bundle.
- `pnpm --filter @nudgemail/extension build`: passed. Vite reports `background.js` at 502.45 kB, slightly above its 500 kB advisory threshold (97.25 kB gzip).
- `pnpm --filter @nudgemail/web build`: passed; `/`, `/privacy`, `/terms`, `/robots.txt`, and `/sitemap.xml` prerender.
- `pnpm build`: first attempt ended with a Next worker Windows access-violation exit (`3221225477`); one retry passed both workspace builds. This appeared transient but should be watched on the release runner.
- Generated manifest inspected: MV3; OAuth client configured; initial scope `gmail.readonly`; permissions `storage`, `identity`, `alarms`; optional `notifications`; only Gmail/Gemini API host permissions.
- Extension ZIP scan: 9 built files, no `.env`, source maps, key/token/private-key/client-secret signatures, external script references, or send API paths detected. ZIP SHA-256: `FF324D1D3A10DB43BB00AD297A9CA2503A3004843360C1C48287FBFDD2B94B15`.
- Git history signature scan: 13 commits checked for common Google key, OAuth token, private-key, AWS key and client-secret patterns; none detected. `gitleaks` is not installed, so this was not a comprehensive entropy-based secret scan.

## Verified fixes in this audit

1. **PostCSS dependency advisory** — root lock resolution selected vulnerable PostCSS 8.4.31 under Next 15.5.29. Added a root PNPM override to 8.5.34, within the existing PostCSS 8 major; refreshed frozen install, production dependency audit and builds passed.
2. **Unpublished Gemini model ID** — `gemini-4-hydrogen` did not appear in Google’s current published model catalog. Changed the single centralized `AI_MODEL_ID` to `gemini-3.8-flash`, which Google currently documents in its Interactions API getting-started examples. Actual account/key access remains untested.
3. **Stale launch messaging** — README and website terms/feature copy described Gmail draft/AI phases as future work. Updated to describe development-build capability and public-release caveats accurately.
4. **Missing Limited Use statement** — added Google’s affirmative Chrome Web Store User Data Policy statement and linked the current policy in `/privacy`.
5. **Gemini documentation drift** — updated the architecture document to match the configured model and Phase 7 draft capability.

## Outstanding launch blockers

- Google Cloud must have a correct production Chrome extension OAuth client, verified domain/branding, all requested scopes configured, accurate justifications, and approved OAuth verification. Both `gmail.readonly` and `gmail.compose` are restricted scopes.
- Google must determine whether NudgeMail’s client-side local processing and user-approved transmission of Gmail-derived content to the Google Gemini API require the restricted-scope security assessment. No exemption is assumed. Obtain the answer during the OAuth review; budget for the assessment if Google requires it.
- No live account integration has been tested for Gmail OAuth/profile, discovery, replies, alarms/notifications, Gemini, or thread-associated draft creation.
- No public Chrome Web Store listing approval, listing screenshots, or production install link has been confirmed.
- `/terms` explicitly labels itself draft product terms, not final public terms. Finalize the terms and have the product owner approve them before public release.
- Store icons exist, but screenshot and promotional assets were not found in the repository. Capture them from the actual release build.
- One low-severity development dependency advisory remains (`minimatch@11.0.9`). Production dependency audit is clean. Decide whether to accept or patch it before the publisher account’s final security attestation.
- Vite's service worker chunk is 2.45 kB over its 500 kB warning threshold; measure impact and split only if needed.
- A comprehensive secret scanner was unavailable; the redacted signature scan did not identify secrets, but cannot prove history is free of every possible credential format.
- No end-user local-data export/delete flow was found in the extension UI. Disconnect only removes account connection metadata and cached token; it intentionally preserves tracking data. Decide and implement a clear user deletion workflow before public launch, or document the supported browser uninstall/extension storage removal steps.
- No complete production browser/visual/accessibility/link audit was performed in this environment.

## Release decision

**NO-GO for public release at this audit point.** Builds and mocked tests pass, the production dependency audit is clean, and a ZIP was prepared, but there is no live Google integration evidence, restricted-scope approval/security-assessment determination, final Chrome Web Store review, or browser-based accessibility/site verification. Revisit after all checklist items are evidenced.

See [security audit](security-audit.md), [Google OAuth checklist](google-oauth-production-checklist.md), [Chrome Web Store submission](chrome-web-store-submission.md), and [release checklist](release-checklist.md).
