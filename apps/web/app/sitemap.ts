import type { MetadataRoute } from "next";
export default function sitemap(): MetadataRoute.Sitemap { return ["", "/privacy", "/terms"].map((path) => ({ url: `https://nudgemail.app${path}`, lastModified: new Date(), changeFrequency: "monthly", priority: path === "" ? 1 : 0.5 })); }
