import type { APIRoute } from "astro";
import { loadDocPages } from "../lib/docs";

export const GET: APIRoute = () => {
  const docs = loadDocPages();

  const lines = [
    "# Ghostrail Sitemap (Agent-Readable)",
    "",
    "Canonical site: https://ghostrail.dev",
    "",
    "## Core Pages",
    "- [Home](https://ghostrail.dev/)",
    "- [Documentation](https://ghostrail.dev/docs)",
    "- [Privacy Policy](https://ghostrail.dev/privacy)",
    "- [Terms of Use](https://ghostrail.dev/terms)",
    "- [llms.txt](https://ghostrail.dev/llms.txt)",
    "",
    "## Documentation (HTML & Raw Markdown)",
    ...docs.map((doc) => {
      const htmlUrl = doc.slug
        ? `https://ghostrail.dev/docs/${doc.slug}`
        : "https://ghostrail.dev/docs";
      const mdUrl = `https://ghostrail.dev${doc.mdEndpoint}`;
      return `- [${doc.navTitle}](${htmlUrl}), raw: [${doc.mdEndpoint}](${mdUrl}) (last_updated: ${doc.lastUpdated})`;
    }),
    "",
  ];

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
};
