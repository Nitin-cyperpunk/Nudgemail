import type { Metadata } from "next";
import Link from "next/link";
import { pageMetadata } from "../../src/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Terms of Service",
  description: "Draft product terms describing NudgeMail, optional Gemini writing, user control, and current availability. These terms are not final.",
  pathname: "/terms",
  noindex: true,
});
export default function TermsPage() {
  return <main className="legal-page"><Link href="/" className="legal-back">← NudgeMail</Link><span className="eyebrow">PRODUCT INFORMATION</span><h1>Terms of service.</h1>
    <p className="legal-intro">These draft terms describe the current NudgeMail product. They are not final terms for a public release.</p><p className="legal-date">PRODUCT DESIGN NOTE · DECEMBER 2026</p>
    <h2>Product and account</h2><p>NudgeMail is a Chrome extension that uses Gmail authorization to discover sent conversations, check replies, and manage local reminders. It does not create a separate NudgeMail account or store a central copy of email data. The website is informational and does not connect to Gmail.</p>
    <h2>Optional Gemini AI</h2><p>AI drafting is optional and requires a key supplied by the user. The extension sends selected Gmail message text directly to Google Gemini only after the user reviews it and approves sharing. Google’s applicable API terms and data-use practices apply. Google currently states that API use is for adults aged 18 or older and professional or business use. Users must review Google’s current terms and data-use details before using Gemini. Generated text should be reviewed. If Gmail draft access is enabled, NudgeMail can create a draft in the original conversation; the user must review and send it manually from Gmail.</p>
    <h2>Your control</h2><p>The user chooses whether to connect Gmail, scan conversations, check replies, share selected content with Gemini, and create a Gmail draft. NudgeMail does not call an email-sending API or send email automatically. Google’s Gmail compose scope technically permits draft management and sending, but NudgeMail uses it only to create drafts. Gmail remains the source of truth and is subject to Google’s terms.</p>
    <h2>Availability and changes</h2><p>The public website may describe features that depend on local extension configuration. An install or update link does not mean the extension is installed, Gmail is authorized, or Google OAuth verification is complete. No price, availability date, or service-level promise has been set.</p>
    <h2>Contact</h2><p>Questions can be sent to <a href="mailto:hello@nudgemail.app">hello@nudgemail.app</a>.</p><Link className="legal-home" href="/">Back to NudgeMail →</Link></main>;
}
