# NudgeMail security audit

Audit date: 2026-12-12. This is a source/configuration review plus automated tests, not a penetration test, external code review, or live-account assessment.

## Findings

| Area | Status | Evidence |
|---|---|---|
| OAuth token storage | PASS (source/tests) | Tokens are acquired and invalidated through Chrome Identity. Account metadata is kept in settings; tests assert tokens are not written to ordinary settings storage. Live Chrome behavior remains untested. |
| Gemini key storage | PARTIAL | Key is in dedicated `chrome.storage.local` or `chrome.storage.session` fields, not environment variables. Local storage is not encrypted. The key is sent to Google for a no-Gmail-data connection test and after explicit generation consent. No actual key was inspected or used. |
| Gmail message bodies | PASS (source/tests) | Discovery/reply API uses metadata. Full thread content is fetched only for explicit writer context preparation; the preview supports message selection before generation. Body content is held in memory for that workflow and not stored in tracking records. Automated tests cover no body/snippet in discovery output. Live network inspection not performed. |
| Draft message storage | PASS (source/tests) | NudgeMail stores draft IDs/status/recipient/thread and operation key, not the body. Gmail itself holds the created draft. |
| External extension hosts | PASS (source review) | `gmail.googleapis.com` for Gmail API; `generativelanguage.googleapis.com` for Gemini API. Google authorization UI/token handling uses Chrome Identity. No NudgeMail backend host or extension telemetry endpoint was found. |
| Website analytics | PARTIAL | Website includes Vercel Web Analytics for page-view measurement, disclosed in `/privacy`. It is separate from the extension and does not receive Gmail information through the inspected code. Production network capture was not performed. |
| Manifest permissions | PASS (source and generated manifest review) | Required: `storage`, `identity`, `alarms`; optional: `notifications`; hosts limited to Gmail and Gemini APIs. Compose is requested incrementally and is not in initial manifest scopes. |
| Remote executable code | PASS (source and ZIP review) | Extension executes bundled Vite assets. No remote script or runtime-loaded executable source was found in source or the generated ZIP. |
| Email sending | PASS (source/tests) | Search found only draft creation; no Gmail send endpoint or `drafts.send`/`messages.send` invocation. `gmail.compose` itself technically authorizes sending; implementation-level constraint must remain tested. |
| Secrets in Git/bundle | PARTIAL | `.gitignore` excludes `.env*` except `.env.example`. Tracked-file filename scan showed only `.env.example`. A redacted signature scan of 13 Git commits and the final ZIP found no common Google key, OAuth token, private-key, AWS key, or client-secret signatures. No dedicated entropy-based secret scanner is installed; OAuth client ID is a public identifier, not a secret. |
| Local data deletion | PARTIAL | Disconnect preserves tracking records and Gemini settings by design. No extension UI export/delete operation was found. Uninstall/storage removal is browser-controlled and should be explained; implement a user-initiated deletion path before launch if policy/review requires it. |
| Storage quota/recovery | PARTIAL | Versioned/account-scoped repositories and safe failures exist; tests cover failures. Real quota exhaustion/recovery was not exercised. |

## External hosts

| Host | Caller | Purpose | Data sent |
|---|---|---|---|
| `gmail.googleapis.com` | Extension Gmail client | Profile verification, sent-thread discovery, reply checks, full message context only for the user-initiated writer, and draft creation | OAuth bearer token; query/thread identifiers; metadata requests; full Gmail thread response to extension only for context path; draft body to Gmail only after final user confirmation |
| `generativelanguage.googleapis.com` | Bundled `@google/genai` provider in extension background context | Key validation test and user-approved AI generation via Gemini Interactions API | User API key; no Gmail content for connection test; selected exact approved context and writing options for generation; `store: false` requested |
| Vercel Analytics endpoint(s) | Public website component only | Aggregate page views/visitor analytics | Website request/page-view metadata as described in privacy notice; no Gmail data or extension events identified |
| Google authorization/account pages | Opened by Chrome Identity or explicit external link | OAuth consent and user grant revocation | Managed by Google/Chrome; no custom NudgeMail login form |

Website outbound links also include Google Gemini policy/pricing, Google Account connections, GitHub, and developer contact. These are navigation links, not extension API hosts.

## Security limitations

- `chrome.storage.local` does not encrypt a BYOK key against someone with access to the browser profile. Session storage reduces persistence but is not a hardware secret store.
- The Gmail read scope can authorize broad mailbox reading at Google’s layer even though the code requests targeted calls. `gmail.compose` technically grants draft management and sending. Neither permission can be narrowed to only the implemented API call.
- `store: false` does not mean Google cannot process or retain data under its current API/tier terms. User-facing disclosures warn against sensitive/confidential content and link Google terms/pricing.
- A source audit cannot prove data-flow behavior in a production Chrome profile. Capture network requests with a controlled test account before release.
- Before publishing, inspect Chrome logs, browser console output and crash reports during live-account tests. The source/ZIP signature scans and 13-commit history scan found no common token/key patterns, but no entropy-based secret scanner is installed.

## Required next checks

1. Run comprehensive secret scanning across all refs using an approved local scanner; the pattern scan here is not a substitute. Remediate any finding and rotate exposed credentials.
2. Scan the exact release ZIP and built extension bundle for `.env`, key patterns, source maps, and remote code.
3. Exercise the user flows with dedicated developer-controlled Gmail and Gemini test accounts; record only redacted evidence.
4. Obtain Google’s OAuth scope/security-assessment determination and approval for both restricted scopes.
5. Add a clear local tracking-data delete/export control or document the user-operable deletion route and confirm it satisfies Google/CWS expectations.
