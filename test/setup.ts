import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

/**
 * Point the global store at a throwaway directory for the whole suite.
 *
 * Commands default `env` to `process.env`, and `resolveGlobalDir` honours
 * `GHOSTRAIL_HOME`, so without this a test that calls `cmdInit` writes into the
 * developer's real `~/.config/ghostrail/`. That is exactly what happened the
 * first time `init` learned to register a ghostrail: a suite run left twenty
 * `/tmp` paths in a live registry.
 *
 * Set here rather than per file so a test written later cannot reintroduce it
 * by forgetting to pass an env.
 */
process.env.GHOSTRAIL_HOME = mkdtempSync(join(tmpdir(), "ghostrail-test-home-"));
