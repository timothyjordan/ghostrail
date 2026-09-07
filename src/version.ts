import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Read the ghostrail version from the package manifest at runtime so the CLI
 * output and the published package can never drift. Falls back to "0.0.0" if
 * the manifest cannot be read (e.g. an unusual install layout).
 */
function readVersion(): string {
  try {
    const pkgUrl = new URL("../package.json", import.meta.url);
    const raw = readFileSync(fileURLToPath(pkgUrl), "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** The resolved ghostrail version string. */
export const VERSION: string = readVersion();

/**
 * The one sentence that says this is not finished software. Defined once and
 * reused everywhere it is said (`install`, `init`, the board, the dashboard),
 * so the wording never drifts between surfaces.
 */
export const STABILITY_NOTICE: string =
  "ghostrail is pre-alpha: it is under active testing and can break, including breaking itself.";
