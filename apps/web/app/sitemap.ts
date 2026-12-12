import type { MetadataRoute } from "next";
import { canonicalUrl, isProductionDeployment } from "../src/lib/seo";

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isProductionDeployment()) return [];
  return ["/", "/privacy"].map((pathname) => ({ url: canonicalUrl(pathname) }));
}
