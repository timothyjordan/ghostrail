import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://ghostrail.dev",
  output: "static",
  build: {
    format: "directory",
    inlineStylesheets: "always",
  },
});
