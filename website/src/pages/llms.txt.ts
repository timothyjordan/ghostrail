import type { APIRoute } from "astro";
import { readRepoFile } from "../lib/docs";

export const GET: APIRoute = () => {
  const { content } = readRepoFile("docs/llms.txt");
  return new Response(content, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
};
