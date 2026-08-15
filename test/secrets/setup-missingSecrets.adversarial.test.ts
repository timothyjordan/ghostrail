import { describe, expect, it } from "vitest";
import { KNOWN_SECRETS, type SecretSpec, missingSecrets } from "../../src/secrets/setup.js";
import { at } from "../support/at.js";

/**
 * Oracle: the spec for `src/secrets/setup.ts` (TJ-1504) alone.
 *
 * Contract under test (`missingSecrets`):
 *  - `missingSecrets(undefined)` returns all of KNOWN_SECRETS, in KNOWN_SECRETS order.
 *  - Otherwise returns the entries of KNOWN_SECRETS whose key is not in
 *    `mentionedKeys(content)`, preserving KNOWN_SECRETS order.
 *  - Returns an empty array when the content mentions every known secret.
 *  - Unknown keys in the file are ignored entirely.
 *
 * "Mentioned" (spec vocabulary + `mentionedKeys` section): a live assignment
 * (`GH_TOKEN=x`), a live `export GH_TOKEN=x`, or a commented placeholder
 * (`# GH_TOKEN=`, `#GH_TOKEN=`, `#   export GH_TOKEN=`) all count. Surrounding
 * whitespace is ignored. A line with no `=`, or with an empty key, does not count.
 */

const allSpecs: readonly SecretSpec[] = KNOWN_SECRETS;
const allKeys = allSpecs.map((s) => s.key);

/** KNOWN_SECRETS entries at even indices, and at odd indices. */
const evenSpecs = allSpecs.filter((_, i) => i % 2 === 0);
const oddSpecs = allSpecs.filter((_, i) => i % 2 === 1);

function keysOf(specs: readonly SecretSpec[]): string[] {
  return specs.map((s) => s.key);
}

function livePlaceholder(key: string): string {
  return `${key}=some-value-for-${key.toLowerCase()}`;
}

function commentedPlaceholder(key: string): string {
  return `# ${key}=`;
}

function joinLines(lines: string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

describe("missingSecrets: no file yet", () => {
  it("has a non-empty KNOWN_SECRETS list to be missing in the first place", () => {
    expect(Array.isArray(KNOWN_SECRETS)).toBe(true);
    expect(KNOWN_SECRETS.length).toBeGreaterThan(0);
  });

  it("returns every known secret, in KNOWN_SECRETS order, for undefined content", () => {
    const result = missingSecrets(undefined);

    expect(result).toEqual([...KNOWN_SECRETS]);
    expect(keysOf(result)).toEqual(allKeys);
  });

  it("returns the full spec objects, not bare key names or trimmed shapes", () => {
    const result = missingSecrets(undefined);

    result.forEach((entry, i) => {
      expect(typeof entry).toBe("object");
      expect(entry).toEqual(KNOWN_SECRETS[i]);
      expect(entry.key).toBe(at(KNOWN_SECRETS, i).key);
      expect(entry.description).toBe(at(KNOWN_SECRETS, i).description);
      expect(entry.description.length).toBeGreaterThan(0);
    });
  });

  it("treats empty content the same as a file full of nothing: everything is missing", () => {
    expect(missingSecrets("")).toEqual([...KNOWN_SECRETS]);
  });

  it("treats whitespace-only content as mentioning nothing", () => {
    expect(missingSecrets("\n\n   \n\t\n  \r\n")).toEqual([...KNOWN_SECRETS]);
  });
});

describe("missingSecrets: everything mentioned", () => {
  it("returns an empty array when every known secret is a live assignment", () => {
    const content = joinLines(allKeys.map(livePlaceholder));

    expect(missingSecrets(content)).toEqual([]);
  });

  it("returns an empty array when every known secret is only a commented placeholder", () => {
    const content = joinLines(allKeys.map(commentedPlaceholder));

    expect(missingSecrets(content)).toEqual([]);
  });

  it("returns an empty array when the mentions are in reverse file order and mixed styles", () => {
    const reversed = [...allKeys].reverse();
    const content = joinLines(
      reversed.map((key, i) =>
        i % 3 === 0 ? `export ${key}=x` : i % 3 === 1 ? `#${key}=` : `   ${key}   =   value   `,
      ),
    );

    expect(missingSecrets(content)).toEqual([]);
  });
});

describe("missingSecrets: what counts as a mention", () => {
  it("counts a commented placeholder exactly as a live assignment does", () => {
    const live = joinLines(keysOf(evenSpecs).map(livePlaceholder));
    const commented = joinLines(keysOf(evenSpecs).map(commentedPlaceholder));

    expect(missingSecrets(commented)).toEqual(missingSecrets(live));
    expect(missingSecrets(commented)).toEqual(oddSpecs);
  });

  it("counts a tight comment with no space (`#KEY=`)", () => {
    const key = allKeys[0];
    const result = missingSecrets(`#${key}=\n`);

    expect(keysOf(result)).not.toContain(key);
    expect(result).toEqual(allSpecs.filter((s) => s.key !== key));
  });

  it("counts a commented export placeholder (`#   export KEY=`)", () => {
    const key = allKeys[0];
    const result = missingSecrets(`#   export ${key}=\n`);

    expect(keysOf(result)).not.toContain(key);
  });

  it("counts a live export assignment (`export KEY=x`)", () => {
    const key = allKeys[0];
    const result = missingSecrets(`export ${key}=x\n`);

    expect(keysOf(result)).not.toContain(key);
  });

  it("ignores whitespace around the line and around the key", () => {
    const key = allKeys[0];
    const result = missingSecrets(`   \t ${key} \t = padded value  \n`);

    expect(keysOf(result)).not.toContain(key);
  });

  it("does not count a prose comment that merely names a variable (no `=`)", () => {
    const key = allKeys[0];
    const content = `# set ${key} before running\n# remember to configure ${key}\n`;

    expect(missingSecrets(content)).toEqual([...KNOWN_SECRETS]);
  });

  it("does not count a bare key on its own line with no `=`", () => {
    const key = allKeys[0];

    expect(missingSecrets(`${key}\n`)).toEqual([...KNOWN_SECRETS]);
    expect(keysOf(missingSecrets(`${key}\n`))).toContain(key);
  });

  it("does not count lines whose key is empty", () => {
    const content = "=value\n# =value\n   =   \n#=\n";

    expect(missingSecrets(content)).toEqual([...KNOWN_SECRETS]);
  });
});

describe("missingSecrets: unknown keys are ignored entirely", () => {
  it("reports everything missing when the file only carries names ghostrail does not read", () => {
    const content = joinLines([
      "SOME_UNRELATED_TOKEN=abc",
      "# ANOTHER_UNRELATED=",
      "export THIRD_UNRELATED=xyz",
    ]);

    expect(missingSecrets(content)).toEqual([...KNOWN_SECRETS]);
  });

  it("never puts an unknown key into the result", () => {
    const content = joinLines([
      "UNKNOWN_ONE=1",
      ...keysOf(evenSpecs).map(livePlaceholder),
      "# UNKNOWN_TWO=",
    ]);
    const result = missingSecrets(content);

    for (const entry of result) {
      expect(allKeys).toContain(entry.key);
      expect(KNOWN_SECRETS).toContainEqual(entry);
    }
    expect(result).toEqual(oddSpecs);
  });

  it("does not treat a longer name containing a known key as a mention of it", () => {
    const key = allKeys[0];
    const prefixed = `MY_${key}`;
    const suffixed = `${key}_EXTRA`;

    // Precondition: these near-miss names are not themselves known secrets.
    expect(allKeys).not.toContain(prefixed);
    expect(allKeys).not.toContain(suffixed);

    const content = joinLines([`${prefixed}=x`, `# ${suffixed}=`]);
    const result = missingSecrets(content);

    expect(keysOf(result)).toContain(key);
    expect(result).toEqual([...KNOWN_SECRETS]);
  });

  it("does not treat a known key appearing only inside a value as a mention", () => {
    const key = allKeys[0];
    const content = joinLines([`SOME_UNRELATED=${key}=leaked`]);
    const result = missingSecrets(content);

    expect(keysOf(result)).toContain(key);
  });
});

describe("missingSecrets: ordering is KNOWN_SECRETS order", () => {
  it("keeps KNOWN_SECRETS order, not the order keys appear in the file", () => {
    // Mention the odd-index keys, listed in reverse; the even-index ones remain
    // missing and must come back in KNOWN_SECRETS order.
    const content = joinLines([...keysOf(oddSpecs)].reverse().map(livePlaceholder));

    expect(missingSecrets(content)).toEqual(evenSpecs);
    expect(keysOf(missingSecrets(content))).toEqual(keysOf(evenSpecs));
  });

  it("returns a strictly increasing subsequence of KNOWN_SECRETS indices", () => {
    const content = joinLines([...keysOf(evenSpecs)].reverse().map(commentedPlaceholder));
    const indices = missingSecrets(content).map((entry) => allKeys.indexOf(entry.key));

    expect(indices).not.toContain(-1);
    for (let i = 1; i < indices.length; i += 1) {
      expect(at(indices, i)).toBeGreaterThan(at(indices, i - 1));
    }
  });

  it("is not alphabetically sorted when KNOWN_SECRETS itself is not", () => {
    const sorted = [...allKeys].sort();
    const isAlreadySorted = allKeys.every((key, i) => key === sorted[i]);
    const result = keysOf(missingSecrets(undefined));

    if (isAlreadySorted) {
      // KNOWN_SECRETS order and alphabetical order coincide; nothing to distinguish.
      expect(result).toEqual(allKeys);
    } else {
      expect(result).toEqual(allKeys);
      expect(result).not.toEqual(sorted);
    }
  });

  it("keeps KNOWN_SECRETS order when the file interleaves unknown keys with known ones", () => {
    const lines: string[] = [];
    [...keysOf(oddSpecs)].reverse().forEach((key, i) => {
      lines.push(`UNRELATED_${i}=noise`);
      lines.push(livePlaceholder(key));
    });
    lines.push("# TRAILING_UNRELATED=");

    expect(missingSecrets(joinLines(lines))).toEqual(evenSpecs);
  });
});

describe("missingSecrets: never surfaces a value, never mutates KNOWN_SECRETS", () => {
  it("returns nothing derived from the values in the file", () => {
    const lines = [
      ...keysOf(evenSpecs).map((key) => `${key}=SENTINEL_VALUE_${key}`),
      "UNRELATED_KEY=SENTINEL_VALUE_UNRELATED",
      `# ${allKeys[0]}=SENTINEL_VALUE_COMMENTED`,
    ];
    const serialized = JSON.stringify(missingSecrets(joinLines(lines)));

    expect(serialized).not.toContain("SENTINEL_VALUE");
  });

  it("leaves KNOWN_SECRETS untouched across calls", () => {
    const before = KNOWN_SECRETS.map((s) => ({ ...s }));

    missingSecrets(undefined);
    missingSecrets("");
    missingSecrets(joinLines(allKeys.map(livePlaceholder)));
    missingSecrets(joinLines(keysOf(evenSpecs).map(commentedPlaceholder)));

    expect(KNOWN_SECRETS.map((s) => ({ ...s }))).toEqual(before);
    expect(KNOWN_SECRETS).toHaveLength(before.length);
  });

  it("does not hand back KNOWN_SECRETS itself for the caller to mutate", () => {
    const lengthBefore = KNOWN_SECRETS.length;
    const result = missingSecrets(undefined);
    result.push({ key: "INJECTED_BY_TEST", description: "injected" });

    try {
      expect(KNOWN_SECRETS).toHaveLength(lengthBefore);
      expect(KNOWN_SECRETS.map((s) => s.key)).not.toContain("INJECTED_BY_TEST");
    } finally {
      // Undo any aliasing damage so later tests see a clean list.
      const mutable = KNOWN_SECRETS as SecretSpec[];
      const injected = mutable.findIndex((s) => s.key === "INJECTED_BY_TEST");
      if (injected >= 0) mutable.splice(injected, 1);
    }
  });

  it("is deterministic: the same content always yields the same result", () => {
    const content = joinLines([...keysOf(evenSpecs).map(commentedPlaceholder), "UNRELATED=1"]);

    expect(missingSecrets(content)).toEqual(missingSecrets(content));
    expect(missingSecrets(undefined)).toEqual([...KNOWN_SECRETS]);
  });
});

describe("KNOWN_SECRETS entries the result is made of", () => {
  it("carries plausible environment variable names, with no duplicates", () => {
    for (const key of allKeys) {
      expect(key).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
    expect(new Set(allKeys).size).toBe(allKeys.length);
  });

  it("carries a non-empty, single-line description for every key", () => {
    for (const spec of KNOWN_SECRETS) {
      expect(spec.description.trim().length).toBeGreaterThan(0);
      expect(spec.description).not.toContain("\n");
    }
  });
});
