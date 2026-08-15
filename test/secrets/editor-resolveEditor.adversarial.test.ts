import { describe, expect, it } from "vitest";

import { resolveEditor } from "../../src/secrets/editor.js";

/**
 * Oracle: the `resolveEditor` section of the secrets-setup spec.
 *
 *  - Prefers `VISUAL`, then `EDITOR`.
 *  - Splits the chosen value on whitespace so `code -w` works, dropping empty
 *    segments.
 *  - A variable that is unset, empty, or only whitespace does not count as
 *    chosen: `VISUAL=""` with `EDITOR=vim` resolves to `["vim"]`, not
 *    `undefined`.
 *  - Returns `undefined` only when neither variable yields a non-empty segment.
 *
 * Nothing below was derived from the implementation.
 */
describe("resolveEditor", () => {
  describe("preference order", () => {
    it("prefers VISUAL over EDITOR when both are usable", () => {
      expect(resolveEditor({ VISUAL: "nvim", EDITOR: "vim" })).toEqual(["nvim"]);
    });

    it("prefers a multi-word VISUAL over a usable EDITOR", () => {
      expect(resolveEditor({ VISUAL: "code -w", EDITOR: "vim" })).toEqual(["code", "-w"]);
    });

    it("uses EDITOR when VISUAL is absent from the env object", () => {
      expect(resolveEditor({ EDITOR: "vim" })).toEqual(["vim"]);
    });

    it("uses VISUAL when EDITOR is absent from the env object", () => {
      expect(resolveEditor({ VISUAL: "nvim" })).toEqual(["nvim"]);
    });

    it("does not merge the two variables: only the chosen one is returned", () => {
      const argv = resolveEditor({ VISUAL: "code -w", EDITOR: "vim" });
      expect(argv).not.toContain("vim");
    });
  });

  describe("splitting on whitespace", () => {
    it("splits a two-word command into segments", () => {
      expect(resolveEditor({ VISUAL: "code -w" })).toEqual(["code", "-w"]);
    });

    it("splits emacsclient -nw into segments", () => {
      expect(resolveEditor({ EDITOR: "emacsclient -nw" })).toEqual(["emacsclient", "-nw"]);
    });

    it("splits a command with more than two segments", () => {
      expect(resolveEditor({ VISUAL: "code --wait --new-window" })).toEqual([
        "code",
        "--wait",
        "--new-window",
      ]);
    });

    it("returns a single-element array for a single-word command", () => {
      expect(resolveEditor({ EDITOR: "vim" })).toEqual(["vim"]);
    });

    it("keeps a path with no whitespace as one segment", () => {
      expect(resolveEditor({ EDITOR: "/usr/local/bin/nvim" })).toEqual(["/usr/local/bin/nvim"]);
    });
  });

  describe("irregular whitespace produces no empty segments", () => {
    it("collapses multiple spaces between segments", () => {
      expect(resolveEditor({ VISUAL: "code    -w" })).toEqual(["code", "-w"]);
    });

    it("drops empty segments from repeated interior whitespace", () => {
      const argv = resolveEditor({ VISUAL: "code     -w" });
      expect(argv).toBeDefined();
      expect(argv).not.toContain("");
    });

    it("ignores leading whitespace", () => {
      expect(resolveEditor({ EDITOR: "   vim" })).toEqual(["vim"]);
    });

    it("ignores trailing whitespace", () => {
      expect(resolveEditor({ EDITOR: "vim   " })).toEqual(["vim"]);
    });

    it("ignores both leading and trailing whitespace around a multi-word value", () => {
      expect(resolveEditor({ VISUAL: "  code   -w  " })).toEqual(["code", "-w"]);
    });

    it("produces no empty first or last segment from surrounding whitespace", () => {
      const argv = resolveEditor({ VISUAL: "  code -w  " });
      expect(argv).toBeDefined();
      const segments = argv ?? [];
      expect(segments[0]).toBe("code");
      expect(segments[segments.length - 1]).toBe("-w");
    });

    it("splits on whitespace generally, not on the space character alone", () => {
      expect(resolveEditor({ EDITOR: "code\t-w" })).toEqual(["code", "-w"]);
    });

    it("treats a newline between segments as whitespace", () => {
      expect(resolveEditor({ EDITOR: "code\n-w" })).toEqual(["code", "-w"]);
    });
  });

  describe("fall-through: an unusable VISUAL does not shadow EDITOR", () => {
    it('VISUAL="" with EDITOR=vim resolves to ["vim"] (the spec\'s worked example)', () => {
      expect(resolveEditor({ VISUAL: "", EDITOR: "vim" })).toEqual(["vim"]);
    });

    it('VISUAL="" with EDITOR=vim is not undefined', () => {
      // Guards the nullish-coalescing mistake (`env.VISUAL ?? env.EDITOR`),
      // which picks the empty string and never reaches EDITOR.
      expect(resolveEditor({ VISUAL: "", EDITOR: "vim" })).not.toBeUndefined();
    });

    it("a whitespace-only VISUAL falls through to EDITOR", () => {
      expect(resolveEditor({ VISUAL: "   ", EDITOR: "vim" })).toEqual(["vim"]);
    });

    it("a tab-only VISUAL falls through to EDITOR", () => {
      expect(resolveEditor({ VISUAL: "\t", EDITOR: "vim" })).toEqual(["vim"]);
    });

    it("an explicitly undefined VISUAL falls through to EDITOR", () => {
      expect(resolveEditor({ VISUAL: undefined, EDITOR: "vim" })).toEqual(["vim"]);
    });

    it('VISUAL="" falls through to a multi-word EDITOR and still splits it', () => {
      expect(resolveEditor({ VISUAL: "", EDITOR: "code -w" })).toEqual(["code", "-w"]);
    });

    it("a whitespace-only VISUAL falls through to an EDITOR with surrounding whitespace", () => {
      expect(resolveEditor({ VISUAL: "  ", EDITOR: "  vim  " })).toEqual(["vim"]);
    });
  });

  describe("undefined only when neither variable yields a segment", () => {
    it("returns undefined for an empty env", () => {
      expect(resolveEditor({})).toBeUndefined();
    });

    it("returns undefined when an env has only unrelated keys", () => {
      expect(
        resolveEditor({
          PATH: "/usr/bin",
          HOME: "/home/tj",
          GHOSTRAIL_HOME: "/home/tj/.config/ghostrail",
          GH_TOKEN: "ghp_example",
        }),
      ).toBeUndefined();
    });

    it("does not fall back to an unrelated key that looks editor-ish", () => {
      expect(resolveEditor({ GIT_EDITOR: "vim" })).toBeUndefined();
    });

    it("returns undefined when both variables are empty strings", () => {
      expect(resolveEditor({ VISUAL: "", EDITOR: "" })).toBeUndefined();
    });

    it("returns undefined when both variables are whitespace only", () => {
      expect(resolveEditor({ VISUAL: "   ", EDITOR: "\t  " })).toBeUndefined();
    });

    it("returns undefined when both variables are explicitly undefined", () => {
      expect(resolveEditor({ VISUAL: undefined, EDITOR: undefined })).toBeUndefined();
    });

    it("returns undefined when VISUAL is unusable and EDITOR is unset", () => {
      expect(resolveEditor({ VISUAL: "  " })).toBeUndefined();
    });

    it("returns undefined when EDITOR is unusable and VISUAL is unset", () => {
      expect(resolveEditor({ EDITOR: "" })).toBeUndefined();
    });

    it("returns undefined rather than an empty array when nothing resolves", () => {
      // "Returns undefined only when neither variable yields a non-empty
      // segment" - the empty result is undefined, not [].
      expect(resolveEditor({ VISUAL: " ", EDITOR: " " })).not.toEqual([]);
      expect(resolveEditor({ VISUAL: " ", EDITOR: " " })).toBeUndefined();
    });
  });

  describe("shape of the result", () => {
    it("never returns an array containing an empty segment", () => {
      const cases = [
        { VISUAL: "  code   -w  " },
        { EDITOR: " vim " },
        { VISUAL: "", EDITOR: "  emacsclient   -nw " },
        { VISUAL: "code\t\t-w" },
      ];
      for (const env of cases) {
        const argv = resolveEditor(env);
        expect(argv, JSON.stringify(env)).toBeDefined();
        expect(argv, JSON.stringify(env)).not.toContain("");
        for (const segment of argv ?? []) {
          expect(segment.length, JSON.stringify(env)).toBeGreaterThan(0);
        }
      }
    });

    it("returns the segments in their original order", () => {
      expect(resolveEditor({ VISUAL: "code -w --new-window" })).toEqual([
        "code",
        "-w",
        "--new-window",
      ]);
    });

    it("does not mutate the env object it is given", () => {
      const env: Record<string, string | undefined> = {
        VISUAL: "  code   -w  ",
        EDITOR: "vim",
      };
      resolveEditor(env);
      expect(env).toEqual({ VISUAL: "  code   -w  ", EDITOR: "vim" });
    });

    it("does not lowercase, quote-strip, or otherwise rewrite a segment", () => {
      expect(resolveEditor({ EDITOR: "Code.exe --Wait" })).toEqual(["Code.exe", "--Wait"]);
    });
  });
});
