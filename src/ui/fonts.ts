import { readFileSync } from "node:fs";

interface BundledFont {
  family: string;
  weightRange: string;
  file: string;
}

const LATIN_UNICODE_RANGE =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

const BUNDLED_FONTS: readonly BundledFont[] = [
  {
    family: "Bricolage Grotesque",
    weightRange: "400 800",
    file: "bricolage-grotesque-latin.woff2",
  },
  {
    family: "Onest",
    weightRange: "400 700",
    file: "onest-latin.woff2",
  },
  {
    family: "JetBrains Mono",
    weightRange: "400 700",
    file: "jetbrains-mono-latin.woff2",
  },
];

function renderFontFace(font: BundledFont): string {
  const bytes = readFileSync(new URL(`../../assets/fonts/${font.file}`, import.meta.url));
  const encoded = bytes.toString("base64");
  return `@font-face {
  font-family: "${font.family}";
  font-style: normal;
  font-weight: ${font.weightRange};
  font-display: swap;
  src: url("data:font/woff2;base64,${encoded}") format("woff2");
  unicode-range: ${LATIN_UNICODE_RANGE};
}`;
}

/**
 * Self-hosted ghostrail.dev variable fonts embedded as inline data URIs.
 *
 * Loaded once at module initialization from `assets/fonts/` so every local web
 * surface renders the exact Bricolage Grotesque, Onest, and JetBrains Mono
 * typography with zero external network requests and zero extra HTTP routes.
 */
export const FONT_FACE_CSS = BUNDLED_FONTS.map(renderFontFace).join("\n");
