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
const testHome = mkdtempSync(join(tmpdir(), "ghostrail-test-home-"));
process.env.GHOSTRAIL_HOME = testHome;

/**
 * Belt and braces for the same class of mistake, one layer down.
 *
 * `systemdUnitDir` falls back to the real `~/.config` when XDG_CONFIG_HOME is
 * unset, so a command that installs a unit would write into the developer's
 * live systemd directory. That happened: an early version of the start/stop
 * tests left four enabled units crash-looping against deleted temp dirs. The
 * real fix is the injectable ServiceManager, so a test never reaches systemctl
 * at all; this makes the fallback harmless even if one slips through.
 */
process.env.XDG_CONFIG_HOME = testHome;

/**
 * Keep usage telemetry disabled during the unit test suite unless a test
 * explicitly passes its own `env` object to telemetry helpers.
 */
process.env.GHOSTRAIL_TELEMETRY = "0";
