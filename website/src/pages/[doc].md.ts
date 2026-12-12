import type { APIRoute, GetStaticPaths } from "astro";
import { DOC_DEFINITIONS, readRepoFile } from "../lib/docs";

export const getStaticPaths: GetStaticPaths = () => {
  return DOC_DEFINITIONS.map((d) => ({
    params: { doc: d.mdEndpoint.replace(/^\//, "").replace(/\.md$/, "") },
    props: { relativePath: d.relativePath },
  }));
};

export const GET: APIRoute = ({ props }) => {
  const relativePath = (props as { relativePath: string }).relativePath;
  const { content, lastUpdated } = readRepoFile(relativePath);
  const header = `<!-- canonical: https://ghostrail.dev/${relativePath.replace(/^docs\//, "")} | last_updated: ${lastUpdated} -->\n\n`;
  return new Response(header + content, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
};
