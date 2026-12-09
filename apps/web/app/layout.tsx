import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/react";
import "aos/dist/aos.css";
import "./styles.css";
import ScrollEffects from "./ScrollEffects";

export const metadata: Metadata = {
  metadataBase: new URL("https://nudgemail.app"),
  title: { default: "NudgeMail — Never let a conversation go cold", template: "%s — NudgeMail" },
  description: "A thoughtful way to keep track of important emails waiting for a reply.",
  openGraph: { title: "NudgeMail — Never let a conversation go cold", description: "Some conversations deserve a follow-up.", siteName: "NudgeMail", type: "website" },
  twitter: { card: "summary_large_image", title: "NudgeMail", description: "Some conversations deserve a follow-up." },
  icons: { icon: "/icon.png" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" suppressHydrationWarning><body>{children}<ScrollEffects /><Analytics framework="next" /></body></html>;
}
