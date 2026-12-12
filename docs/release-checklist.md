# NudgeMail release checklist

Status snapshot: 2026-12-12. No public release or Google approval is asserted.

## Build and automated checks

- [x] `pnpm install --frozen-lockfile` succeeded before the PostCSS override.
- [x] Extension typecheck passed.
- [x] Extension test suite passed: 103 tests, 0 failures.
- [x] Web typecheck passed.
- [x] Re-run frozen install after override.
- [x] Re-run `pnpm audit --prod`; no known production vulnerabilities. Full audit has one low-severity dev-only minimatch advisory.
- [x] Run extension production build and inspect generated manifest/package. The background chunk is 502.45 kB, just over Vite's warning threshold.
- [x] Run web production build.
- [x] Run root `pnpm build`; first run had a transient Next.js worker exit, retry succeeded.
- [x] Run lint scripts; both workspace lint commands pass.
- [x] Scan production ZIP for common secrets, `.env` files, source maps, remote scripts, and prohibited Gmail send endpoints. No findings; scanner limitation described in audit.
- [x] Prepare ZIP from the actual `apps/extension/dist` contents only: `release/NudgeMail-chrome-extension-0.1.0.zip` (9 files; SHA-256 `FF324D1D3A10DB43BB00AD297A9CA2503A3004843360C1C48287FBFDD2B94B15`). No upload performed.

## Live integration evidence

- [ ] Install the exact release build in Chrome using a developer-controlled test account.
- [ ] OAuth read-only consent → Gmail profile verification succeeds.
- [ ] Discovery uses metadata, paginates, persists and resumes.
- [ ] Reply checks correctly distinguish recipients.
- [ ] Alarm restart and optional notifications work in Chrome; test denied permission and quiet hours.
- [ ] Gemini key test succeeds with no Gmail context; test Interactions API using configured `gemini-3.8-flash` and a valid user key.
- [ ] Context preview makes no Gemini request; explicit approval sends the reviewed context only.
- [ ] Create a real draft using compose grant; confirm it is in the original Gmail thread and only the selected recipient is in To.
- [ ] Confirm manually that NudgeMail does not send. No send endpoint exists in code.
- [ ] Exercise revoked OAuth, offline, 401/403/429, quota failure, popup reopen and service-worker restart.
- [ ] Decide/implement and test local tracking export/deletion. Disconnect currently preserves local records.

## Google Cloud and legal

- [ ] Separate development and production Google Cloud projects.
- [ ] Production Chrome Extension OAuth client matches the final extension ID.
- [ ] Production consent branding, homepage, privacy, terms, support contact and domain verification are correct.
- [ ] Gmail API enabled; exact `gmail.readonly` and incremental `gmail.compose` scopes selected and justified.
- [ ] Testing users limited to developer-approved accounts during Testing.
- [ ] Submit production OAuth verification with screenshots/demo, privacy URL and scope justifications.
- [ ] Obtain written Google determination whether direct, user-approved Gemini sharing requires CASA/security assessment; complete any required annual review.
- [ ] Do not claim the unverified app/testing 403 is resolved until public authorized account flow has been proven.
- [ ] Confirm production privacy/terms accurately reflect extension code and Vercel Analytics.
- [ ] Replace the draft Terms page with owner-approved public terms before release.

## Chrome Web Store

- [ ] Confirm publisher account 2-step verification and current policy compliance.
- [ ] Final name, description, single purpose and category reviewed.
- [ ] Create required screenshots/promotional assets from actual build; no fake inbox data presented as real.
- [ ] Complete privacy practices/data declarations and permission justifications.
- [ ] Verify support email is monitored.
- [ ] Upload manually only after all preceding gates pass; submit for review; do not advertise availability before approval.

## Decision rule

**Current recommendation: NO-GO for public release.** A source build and mocked tests are not evidence of live Gmail/Gemini/notification behavior. The restricted Google scopes, Google review, live end-to-end integration, final security/dependency checks, listing assets and deletion route are not yet evidenced. Re-evaluate after every unchecked launch gate is completed and results are recorded.
