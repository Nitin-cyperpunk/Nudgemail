import { defineConfig } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";

const validClientId = (value: string | undefined): value is string => Boolean(value && /^[\w-]+\.apps\.googleusercontent\.com$/.test(value));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const clientId = env.VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID?.trim();
  const configuredClientId = validClientId(clientId) ? clientId : "";
  return {
    plugins: [react(), {
      name: "nudgemail-manifest-oauth",
      writeBundle(options) {
        const outputDir = options.dir ?? "dist";
        const manifestPath = path.resolve(outputDir, "manifest.json");
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        const sourceScopes = Array.isArray((manifest.oauth2 as { scopes?: unknown } | undefined)?.scopes)
          ? (manifest.oauth2 as { scopes: unknown[] }).scopes
          : [];
        if (configuredClientId) manifest.oauth2 = { client_id: configuredClientId, scopes: sourceScopes };
        else delete manifest.oauth2;
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      },
    }],
    define: { "import.meta.env.VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID": JSON.stringify(configuredClientId) },
    base: "./",
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: path.resolve(process.cwd(), "index.html"),
          background: path.resolve(process.cwd(), "src/background.ts"),
        },
        output: {
          entryFileNames: (chunk) => chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
        },
      },
    },
  };
});
