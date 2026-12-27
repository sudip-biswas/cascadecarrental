import type { MetadataRoute } from "next";
import { INDEXABLE, SITE_URL } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  if (!INDEXABLE) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/auth/", "/host", "/trips", "/messages", "/profile", "/cars/*/checkout"],
      },
      // OAI-AdsBot: OpenAI's ad measurement crawler — explicit allow for conversion tracking.
      // GPTBot, OAI-SearchBot, ChatGPT-User are covered by the wildcard above.
      { userAgent: "OAI-AdsBot", allow: "/" },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
