import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBoardServer } from "../../src/board/server.js";
import { FileStore } from "../../src/store/file-store.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/board-port-and-help.spec.md, "Part 1b: binding off loopback
 * (TJ-1509)". The oracle is that section, not the implementation: these tests
 * were written without reading src/board/server.ts or src/cli/commands.ts.
 *
 * Scope is construction-time policy only. `createBoardServer` decides whether a
 * bind address is allowed before anything listens, so nothing here calls
 * `.listen()`: an unlistened server holds no socket and needs no cleanup, and
 * binding real addresses would make this file flaky. Whether a token is
 * actually demanded of a request is a request-level behavior this layer cannot
 * observe.
 */

interface BoardOptions {
  bind?: string;
  token?: string;
  allowNoToken?: boolean;
}

/** Addresses reachable from off this machine: the ones the policy guards. */
const NON_LOOPBACK = ["0.0.0.0", "192.168.1.10"];

/**
 * Addresses the policy leaves alone. `undefined` stands for an omitted `bind`,
 * whose default the spec says is loopback ("loopback never required a token").
 */
const LOOPBACK: (string | undefined)[] = ["127.0.0.1", "::1", "localhost", undefined];

const TOKEN = "s3cret-board-token";

/** Every way a caller can express the token / opt-out pair. */
const CREDENTIALS: { label: string; options: BoardOptions }[] = [
  { label: "no token, no allowNoToken", options: {} },
  { label: "no token, allowNoToken false", options: { allowNoToken: false } },
  { label: "no token, allowNoToken true", options: { allowNoToken: true } },
  { label: "a token, no allowNoToken", options: { token: TOKEN } },
  { label: "a token, allowNoToken false", options: { token: TOKEN, allowNoToken: false } },
  { label: "a token, allowNoToken true", options: { token: TOKEN, allowNoToken: true } },
];

function describeBind(bind: string | undefined): string {
  return bind === undefined ? "the default bind" : bind;
}

describe("board server bind policy", () => {
  let dir: string;
  let store: FileStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-no-token-"));
    store = new FileStore(dir);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Builds a server and asserts only that construction produced one. Nothing
   * listens; the returned object is dropped for the collector.
   */
  function build(bind: string | undefined, credentials: BoardOptions): void {
    const options: BoardOptions = { ...credentials };
    if (bind !== undefined) options.bind = bind;

    const server = createBoardServer(store, options);

    expect(server).toBeTruthy();
    expect(typeof server).toBe("object");
  }

  describe("off loopback with no token", () => {
    for (const bind of NON_LOOPBACK) {
      it(`refuses ${bind} when neither a token nor allowNoToken is given`, () => {
        expect(() => createBoardServer(store, { bind })).toThrow();
      });

      it(`points at --no-token when it refuses ${bind}`, () => {
        // The spec asks for the way out to be findable from the refusal itself.
        expect(() => createBoardServer(store, { bind })).toThrow(/--no-token/);
      });

      it(`treats allowNoToken false on ${bind} the same as omitting it`, () => {
        expect(() => createBoardServer(store, { bind, allowNoToken: false })).toThrow(/--no-token/);
      });
    }

    it("names --no-token in the refusal it hands back", () => {
      const bind = at(NON_LOOPBACK, 0);
      let caught: unknown;
      try {
        createBoardServer(store, { bind });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = caught instanceof Error ? caught.message : String(caught);
      expect(message).toContain("--no-token");
    });
  });

  describe("off loopback with the opt-out or a token", () => {
    for (const bind of NON_LOOPBACK) {
      it(`allows ${bind} with allowNoToken and no token`, () => {
        build(bind, { allowNoToken: true });
      });

      it(`allows ${bind} with a token and no allowNoToken`, () => {
        build(bind, { token: TOKEN });
      });

      it(`allows ${bind} with both a token and allowNoToken`, () => {
        // The spec resolves the contradiction in favor of the token, so the
        // pair is a valid command line rather than an error. Whether the token
        // is then demanded of a request is not visible at construction time.
        build(bind, { token: TOKEN, allowNoToken: true });
      });
    }
  });

  describe("loopback", () => {
    for (const bind of LOOPBACK) {
      for (const credential of CREDENTIALS) {
        it(`builds on ${describeBind(bind)} with ${credential.label}`, () => {
          build(bind, credential.options);
        });
      }
    }
  });

  /**
   * Added after the spec gained its empty-token rule. An empty token is the
   * worst case available: it satisfies the guard, and then every request
   * presents "" and matches, so the board serves everyone while looking
   * authenticated. `GHOSTRAIL_BOARD_TOKEN=` left blank in a profile reaches it.
   */
  describe("an empty or whitespace-only token is no token", () => {
    const BLANK = ["", " ", "\t", "\n", "   \t "];

    for (const bind of NON_LOOPBACK) {
      for (const token of BLANK) {
        it(`refuses ${bind} with a blank token ${JSON.stringify(token)}`, () => {
          expect(() => build(bind, { token })).toThrow(/--no-token/);
        });
      }

      it(`allows ${bind} with a blank token when allowNoToken is set`, () => {
        build(bind, { token: "", allowNoToken: true });
      });

      it(`still allows ${bind} with a real token that has surrounding space`, () => {
        build(bind, { token: "  real-token  " });
      });
    }

    for (const token of BLANK) {
      it(`leaves loopback alone with a blank token ${JSON.stringify(token)}`, () => {
        build("127.0.0.1", { token });
      });
    }
  });
});
