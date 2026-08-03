import { VERSION } from "../version.js";

/**
 * Render the top-level help text shown by `ghostrail help` and printed
 * alongside the error on unknown input.
 */
export function renderHelp(): string {
  return [
    `ghostrail ${VERSION} — open source software factory for coding agents`,
    "",
    "Usage:",
    "  ghostrail <command> [options]",
    "",
    "Commands:",
    "  help        Show this help",
    "  version     Show the ghostrail version",
    "",
    "Docs: https://ghostrail.dev",
  ].join("\n");
}
