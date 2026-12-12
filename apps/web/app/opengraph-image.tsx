import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { seoConfig } from "../src/lib/seo";

export const runtime = "nodejs";
export const alt = seoConfig.socialImageAlt;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OpenGraphImage() {
  const logo = await readFile(join(process.cwd(), "public", "brand-mark.png"), "base64");
  const logoDataUrl = `data:image/png;base64,${logo}`;

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        padding: "72px",
        background: "#f6f5f1",
        color: "#20221f",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <div style={{ width: 760, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, marginBottom: 54 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse requires image data for generated artwork. */}
          <img src={logoDataUrl} width="64" height="64" alt="" />
          <span style={{ fontSize: 32, fontWeight: 700 }}>NudgeMail</span>
          <span
            style={{
              marginLeft: 18,
              border: "1px solid #d8d2f7",
              borderRadius: 999,
              padding: "8px 16px",
              color: "#5145b8",
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: 1,
            }}
          >
            COMING SOON
          </span>
        </div>
        <div style={{ fontSize: 60, lineHeight: 1.08, fontWeight: 700, letterSpacing: -2 }}>
          Never let a conversation go cold.
        </div>
        <div style={{ marginTop: 28, color: "#5a5d58", fontSize: 27, lineHeight: 1.35 }}>
          Gmail follow-up reminders, reply tracking and AI-assisted drafts.
        </div>
      </div>
      <div
        style={{
          width: 260,
          height: 260,
          marginLeft: 34,
          borderRadius: 44,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(145deg, #ece9ff, #ffffff)",
          boxShadow: "0 20px 60px rgba(76, 63, 180, 0.16)",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse requires image data for generated artwork. */}
        <img src={logoDataUrl} width="220" height="220" alt="" />
      </div>
    </div>,
    size,
  );
}
