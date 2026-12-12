import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const nextCli = join(appRoot, "node_modules", "next", "dist", "bin", "next");
const previewExpected = process.argv.includes("--preview");
const productionUrl = "https://nudgemail.vercel.app";
const routes = [
  { path: "/", indexable: true },
  { path: "/privacy", indexable: true },
  { path: "/terms", indexable: false },
];

function attributes(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((match) => [match[1], match[2]]),
  );
}

function metas(html) {
  return [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => attributes(tag));
}

function headLinks(html) {
  return [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => attributes(tag));
}

function anchors(html) {
  return [...html.matchAll(/<a\b[^>]*>/gi)].map(([tag]) => attributes(tag));
}

function metaContent(list, key, value) {
  return list.find((meta) => meta[key] === value)?.content;
}

async function getFreePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return address.port;
}

const port = await getFreePort();
const server = spawn(process.execPath, [nextCli, "start", "-p", String(port)], {
  cwd: appRoot,
  env: {
    ...process.env,
    VERCEL_ENV: previewExpected ? "preview" : "production",
  },
  stdio: "ignore",
});
const origin = `http://127.0.0.1:${port}`;

async function waitUntilReady() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Next.js server exited with ${server.exitCode}`);
    try {
      await fetch(origin);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("Timed out waiting for the built website to start");
}

async function get(pathname, expectedStatus = 200) {
  const response = await fetch(new URL(pathname, origin));
  assert.equal(response.status, expectedStatus, `${pathname} returned ${response.status}`);
  return response;
}

try {
  await waitUntilReady();

  const titles = new Set();
  const descriptions = new Set();
  let homeHtml = "";
  for (const route of routes) {
    const response = await get(route.path);
    const html = await response.text();
    if (route.path === "/") homeHtml = html;
    const tags = metas(html);
    const pageTitle = html.match(/<title>(.*?)<\/title>/i)?.[1];
    const description = metaContent(tags, "name", "description");
    const canonical = headLinks(html).filter((link) => link.rel === "canonical");

    assert(pageTitle, `${route.path} is missing a title`);
    assert(description?.trim(), `${route.path} is missing a description`);
    assert.equal(canonical.length, 1, `${route.path} must have one canonical URL`);
    assert.equal(
      new URL(canonical[0].href).toString(),
      new URL(route.path, productionUrl).toString(),
      `${route.path} canonical must point at the production URL`,
    );
    assert(!titles.has(pageTitle), `Duplicate title on ${route.path}`);
    assert(!descriptions.has(description), `Duplicate description on ${route.path}`);
    titles.add(pageTitle);
    descriptions.add(description);

    const expectedIndex = !previewExpected && route.indexable;
    const robots = metaContent(tags, "name", "robots") ?? "";
    assert.equal(/\bnoindex\b/.test(robots), !expectedIndex, `Unexpected robots directive on ${route.path}`);
    assert.equal(metaContent(tags, "property", "og:url"), canonical[0].href);
    assert.equal(metaContent(tags, "property", "og:title"), pageTitle);
    assert.equal(metaContent(tags, "property", "og:description"), description);
    assert.equal(metaContent(tags, "property", "og:type"), "website");
    assert.equal(metaContent(tags, "property", "og:site_name"), "NudgeMail");
    assert(metaContent(tags, "property", "og:image:alt"), `${route.path} is missing social image alt text`);
    assert.equal(metaContent(tags, "name", "twitter:card"), "summary_large_image");
    assert.equal(metaContent(tags, "name", "twitter:title"), pageTitle);
    assert.equal(metaContent(tags, "name", "twitter:description"), description);

    const socialImage = metaContent(tags, "property", "og:image");
    const socialImageUrl = new URL(socialImage);
    assert.equal(socialImageUrl.origin, productionUrl);
    assert.equal(socialImageUrl.pathname, "/opengraph-image");
    const imageResponse = await get(`${socialImageUrl.pathname}${socialImageUrl.search}`);
    assert.match(imageResponse.headers.get("content-type") ?? "", /^image\/png/);
    const png = Buffer.from(await imageResponse.arrayBuffer());
    assert.equal(png.readUInt32BE(16), 1200, "Open Graph image width must be 1200px");
    assert.equal(png.readUInt32BE(20), 630, "Open Graph image height must be 630px");

    const structuredData = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
    assert.equal(structuredData.length, 1, "Expected one JSON-LD block");
    const jsonLd = JSON.parse(structuredData[0][1]);
    assert.equal(jsonLd["@type"], "WebSite");
    assert.equal(jsonLd.url, new URL("/", productionUrl).toString());

    const imageTags = [...html.matchAll(/<img\b[^>]*>/gi)].map(([tag]) => attributes(tag));
    for (const image of imageTags) {
      assert("alt" in image, `${route.path} has an image without an alt attribute`);
      assert(image.width && image.height, `${route.path} has an image without dimensions`);
    }
  }

  const ids = new Set([...homeHtml.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const anchor of anchors(homeHtml)) {
    if (!anchor.href) continue;
    const href = new URL(anchor.href, origin);
    if (href.origin !== origin) continue;
    if (href.hash) assert(ids.has(decodeURIComponent(href.hash.slice(1))), `Broken homepage anchor ${href.hash}`);
    if (href.pathname.startsWith("/") && href.pathname !== "/") await get(`${href.pathname}${href.search}`);
  }

  const notFound = await fetch(new URL("/__seo-audit-not-found__", origin));
  assert.equal(notFound.status, 404, "Unknown route should return 404");

  const sitemapResponse = await get("/sitemap.xml");
  const sitemapXml = await sitemapResponse.text();
  assert.match(sitemapXml, /^<\?xml/);
  assert.match(sitemapXml, /<urlset[\s>]/);
  const sitemapUrls = [...sitemapXml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
  if (previewExpected) {
    assert.equal(sitemapUrls.length, 0, "Preview sitemap must not list production URLs");
  } else {
    assert.deepEqual(new Set(sitemapUrls), new Set([new URL("/", productionUrl).toString(), new URL("/privacy", productionUrl).toString()]));
    assert(sitemapUrls.every((url) => url.startsWith("https://")));
    assert(!sitemapXml.includes("<lastmod>"), "Do not emit unsupported last-modified dates");
  }

  const robotsResponse = await get("/robots.txt");
  const robotsTxt = await robotsResponse.text();
  assert.match(robotsTxt, /User-Agent:\s*\*/i);
  assert.match(robotsTxt, /Allow:\s*\//i);
  assert.doesNotMatch(robotsTxt, /Disallow:\s*\/\s*(?:\r?\n|$)/i);
  if (previewExpected) {
    assert.doesNotMatch(robotsTxt, /Sitemap:/i);
  } else {
    assert.match(robotsTxt, /Sitemap:\s*https:\/\/nudgemail\.vercel\.app\/sitemap\.xml/i);
  }

  const iconResponse = await get("/icon.png");
  assert.match(iconResponse.headers.get("content-type") ?? "", /^image\/png/);
  const appleIcon = headLinks(homeHtml).find((link) => link.rel?.includes("apple-touch-icon"));
  assert(appleIcon?.href, "Apple touch icon link is missing");
  const appleIconUrl = new URL(appleIcon.href, origin);
  const appleIconResponse = await get(`${appleIconUrl.pathname}${appleIconUrl.search}`);
  assert.match(appleIconResponse.headers.get("content-type") ?? "", /^image\/png/);

  const expectedVerification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  const homeTags = metas(homeHtml);
  const verificationTag = homeTags.find((tag) => tag.name === "google-site-verification")?.content;
  assert.equal(Boolean(verificationTag), Boolean(expectedVerification));
  if (expectedVerification) assert.equal(verificationTag, expectedVerification);

  console.log(`SEO checks passed for ${routes.length} routes (${previewExpected ? "preview" : "production"} expectation).`);
} finally {
  server.kill();
}
