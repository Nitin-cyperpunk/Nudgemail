# Chrome Web Store submission preparation

Submission status: **not submitted**. Do not upload until the OAuth and live integration launch blockers in the release checklist are closed.

## Proposed listing

**Name:** NudgeMail — Gmail Follow-up Assistant

**Short description (draft):** Track selected Gmail conversations, check recipient replies, and manage local follow-up reminders.

**Detailed description (draft):**

NudgeMail helps you keep track of Gmail conversations you choose to follow up on. Connect Gmail through Google’s authorization screen, scan sent conversations, check replies by recipient, and manage follow-up reminders in your browser. Optional Gemini writing uses your own API key and sends only the message context you review and explicitly approve. If enabled, NudgeMail can create an unsent draft in the original Gmail thread. You review and send it yourself in Gmail. NudgeMail does not operate a central mailbox database or send email automatically. Gmail and Gemini access depends on Google authorization, account eligibility and the applicable Google terms. Public access will begin only after required Google and Chrome Web Store reviews.

**Single purpose:** Help users track selected sent Gmail conversations and manage follow-up reminders locally.

**Category:** Productivity (confirm available category in the current publisher console).

**Homepage:** `https://nudgemail.app`

**Privacy policy:** `https://nudgemail.app/privacy`

**Terms:** `https://nudgemail.app/terms`

**Support:** `hello@nudgemail.app` (verify this mailbox is monitored before submission).

## Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Store user preferences, connected-account metadata, selected Gmail thread tracking metadata, reminder state, draft references and optional Gemini BYOK key locally. |
| `identity` | Use Chrome Identity for explicit Google OAuth and managed OAuth tokens to call the Gmail API. |
| `alarms` | Restore and run one next-due follow-up verification alarm after user-configured reminders. It does not run inbox scans or send email. |
| Optional `notifications` | Display privacy-conscious grouped desktop reminders after the user explicitly enables this optional permission. |
| `https://gmail.googleapis.com/*` | Call Gmail profile, sent-thread, metadata, reply-check and draft-create endpoints under OAuth. No Gmail website host permission is requested. |
| `https://generativelanguage.googleapis.com/*` | Send a key test without Gmail context, and send only user-reviewed/affirmatively approved context to Gemini for the optional writer. |
| OAuth `gmail.readonly` | Read profile and the message/thread data required for discovery, reply verification and user-selected writer context. Restricted scope. |
| OAuth `gmail.compose` | Incrementally create an unsent draft in a selected original thread. Google grants draft management and sending capability under this scope; NudgeMail code only calls `drafts.create`. Restricted scope. |

No `tabs`, `identity.email`, `webRequest`, `cookies`, `gmail.send`, `gmail.modify`, or `mail.google.com` is requested.

## Required assets and evidence

- Extension icons (16, 48, 128): present in `apps/extension/public`; verify visual quality after packaging.
- Store screenshots: **not found/created in this audit**. Capture accurate screenshots from the actual extension with non-personal test data.
- Promotional tile/marquee: check current console requirements and create only the required sizes.
- Listing copy: draft above; verify character limits and policy wording in the publisher console.
- Demo video: required for Google restricted-scope verification; create using a dedicated developer test account.
- Privacy disclosure: `/privacy` must remain public, production-accessible, and consistent with actual code and Chrome Web Store Limited Use statement.
- Support contact: confirm the mailbox works and responds.

## Privacy declarations

Declare that the extension handles personal communications, email content (temporarily for an explicitly approved AI request), email metadata, and user-provided Gemini API key. Describe local storage honestly as not encrypted. Disclose direct sharing of selected text with Google Gemini and Vercel website-only analytics. Do not state that no third party receives content. Do not claim legal compliance certification, Google OAuth verification, or end-to-end encryption.

The privacy policy contains the affirmative statement: “The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.” Confirm it remains visible on the production domain.

## Reviewer notes

- Explain that no email is sent by NudgeMail. The user sends manually from Gmail.
- Explain that Google `gmail.compose` itself permits send operations, though the code has no send endpoint.
- Show the user-facing OAuth/AI consent and explain why the exact requested data is required.
- Confirm no remote executable code, no hidden scanning, and no NudgeMail backend.
- Complete Google restricted-scope review and any required CASA security assessment before public release.
