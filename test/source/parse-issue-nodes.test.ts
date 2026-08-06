import { describe, expect, it } from "vitest";
import { parseIssueNodes } from "../../src/source/linear.js";

/**
 * Oracle derived from the SPEC of parseIssueNodes, not its implementation.
 *
 * parseIssueNodes(data) reads data.issues.nodes (an array). For each node it
 * requires the IDENTIFYING fields id/identifier/title to all be strings; url is
 * DISPLAY-ONLY and OPTIONAL. Nodes missing any identifying field (or non-string
 * there), and non-object nodes, are dropped. Order is preserved. Missing or
 * non-array nodes yields [].
 */

const validNode = (over: Record<string, unknown> = {}) => ({
  id: "id-1",
  identifier: "ENG-1",
  title: "A title",
  ...over,
});

const wrap = (nodes: unknown) => ({ issues: { nodes } });

describe("parseIssueNodes", () => {
  it("keeps a node WITHOUT a url and leaves url undefined", () => {
    const result = parseIssueNodes(
      wrap([{ id: "id-9", identifier: "ENG-9", title: "No url here" }]),
    );
    const found = result.find((n) => n.identifier === "ENG-9");
    expect(found).toBeDefined();
    expect(found?.url).toBeUndefined();
  });

  it("keeps the url when it is a string", () => {
    const result = parseIssueNodes(
      wrap([validNode({ identifier: "ENG-2", url: "https://linear.app/x/ENG-2" })]),
    );
    const found = result.find((n) => n.identifier === "ENG-2");
    expect(found).toBeDefined();
    expect(found?.url).toBe("https://linear.app/x/ENG-2");
  });

  it("keeps a node with a non-string url, leaving url undefined", () => {
    const result = parseIssueNodes(wrap([validNode({ identifier: "ENG-3", url: 123 })]));
    const found = result.find((n) => n.identifier === "ENG-3");
    expect(found).toBeDefined();
    expect(found?.url).toBeUndefined();
  });

  it("drops a node missing title", () => {
    const result = parseIssueNodes(wrap([{ id: "id-4", identifier: "ENG-4" }]));
    expect(result.find((n) => n.identifier === "ENG-4")).toBeUndefined();
    expect(result).toEqual([]);
  });

  it("drops a node missing identifier", () => {
    const result = parseIssueNodes(wrap([{ id: "id-5", title: "Missing identifier" }]));
    expect(result).toEqual([]);
  });

  it("drops a node missing id", () => {
    const result = parseIssueNodes(wrap([{ identifier: "ENG-6", title: "Missing id" }]));
    expect(result.find((n) => n.identifier === "ENG-6")).toBeUndefined();
    expect(result).toEqual([]);
  });

  it("drops a node whose identifying field is a non-string", () => {
    const result = parseIssueNodes(wrap([validNode({ identifier: 42 })]));
    expect(result).toEqual([]);
  });

  it("skips non-object nodes (null, string)", () => {
    const result = parseIssueNodes(
      wrap([
        null,
        "not-an-object",
        validNode({ id: "id-keep", identifier: "ENG-KEEP", title: "Keep me" }),
      ]),
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.identifier).toBe("ENG-KEEP");
  });

  it("returns [] when nodes is missing", () => {
    expect(parseIssueNodes({ issues: {} })).toEqual([]);
    expect(parseIssueNodes({})).toEqual([]);
  });

  it("returns [] when nodes is not an array", () => {
    expect(parseIssueNodes(wrap("nope"))).toEqual([]);
    expect(parseIssueNodes(wrap({ 0: validNode() }))).toEqual([]);
    expect(parseIssueNodes(wrap(null))).toEqual([]);
  });

  it("preserves order across a mix of valid and dropped nodes", () => {
    const result = parseIssueNodes(
      wrap([
        validNode({ id: "a", identifier: "ENG-A", title: "First" }),
        { id: "bad", title: "dropped (no identifier)" },
        null,
        validNode({ id: "b", identifier: "ENG-B", title: "Second", url: "https://l/ENG-B" }),
        validNode({ id: "c", identifier: "ENG-C", title: "Third" }),
      ]),
    );
    expect(result.map((n) => n.identifier)).toEqual(["ENG-A", "ENG-B", "ENG-C"]);
  });

  it("returns the documented shape { id, identifier, title, url? }", () => {
    const [node] = parseIssueNodes(
      wrap([validNode({ id: "id-x", identifier: "ENG-X", title: "Shape", url: "https://l/x" })]),
    );
    expect(node).toEqual({
      id: "id-x",
      identifier: "ENG-X",
      title: "Shape",
      url: "https://l/x",
    });
  });
});
