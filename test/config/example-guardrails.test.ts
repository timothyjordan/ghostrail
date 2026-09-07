import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_GUARDRAILS, parseConfig } from "../../src/config/index.js";

const EXAMPLE = "ghostrail.example.toml";

/**
 * `[guardrails]` in the example config says "all optional; defaults shown", and
 * for a while it was not true: `concurrency` was missing, so a working feature
 * went unmentioned in the one file people actually read, and every factory ran
 * one item at a time without anything saying that was a choice (TJ-1571).
 *
 * A promise a file makes about itself is worth testing.
 */
describe("the example config's guardrails block", () => {
  const source = readFileSync(EXAMPLE, "utf8");

  it("parses as written, so `copy to ghostrail.toml` actually works", () => {
    // Its own header promises this, and it was not true: `source.team` is
    // required for linear and the file omitted it, so a copied example failed
    // to load with an error about a key the example never mentioned.
    const parsed = parseConfig(source);
    const errors = parsed.ok ? [] : parsed.errors;
    expect(errors, `${EXAMPLE} does not load as written`).toEqual([]);
  });

  it("names every guardrail, so none can be quietly omitted", () => {
    // By key name in the text, not by parsed value: an omitted key parses to
    // its default and would pass a value check while still being undocumented,
    // which is exactly the failure this guards.
    const keys = Object.keys(DEFAULT_GUARDRAILS).map(toTomlKey);
    const missing = keys.filter((key) => !new RegExp(`^\\s*${key}\\s*=`, "m").test(source));
    expect(missing, `${EXAMPLE} does not document: ${missing.join(", ")}`).toEqual([]);
  });

  it("shows the real defaults, so the comment stays true", () => {
    const parsed = parseConfig(source);
    if (!parsed.ok) throw new Error(`${EXAMPLE} does not parse: ${JSON.stringify(parsed.errors)}`);
    // Deep equality covers the duration keys too, where the file's "30m" and
    // the default's milliseconds cannot be compared as written.
    expect(parsed.value.guardrails).toEqual(DEFAULT_GUARDRAILS);
  });
});

/** `maxItemsPerRun` -> `max_items_per_run`, with the two duration keys named. */
function toTomlKey(key: string): string {
  const durations: Record<string, string> = {
    timeoutMs: "timeout",
    claimTtlMs: "claim_ttl",
    retryBackoffMs: "retry_backoff",
    retryBackoffCapMs: "retry_backoff_cap",
  };
  return durations[key] ?? key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}
