import { describe, expect, it } from "vitest";
import { splitStream } from "../../src/backend/proc.js";

describe("splitStream (adversarial, spec-derived)", () => {
  it("no newline in combined: lines [] and pending is the combined text", () => {
    expect(splitStream("", "abc")).toEqual({ lines: [], pending: "abc" });
  });

  it("no newline: combines pending + chunk into pending", () => {
    expect(splitStream("ab", "c")).toEqual({ lines: [], pending: "abc" });
  });

  it("carries pending across chunks", () => {
    expect(splitStream("ab", "c\nd")).toEqual({ lines: ["abc"], pending: "d" });
  });

  it("single line: one terminated line, rest is pending", () => {
    expect(splitStream("", "a\nb")).toEqual({ lines: ["a"], pending: "b" });
  });

  it("CRLF: \\r\\n delimits and the \\r is stripped, trailing newline empties pending", () => {
    expect(splitStream("", "a\r\nb\r\n")).toEqual({
      lines: ["a", "b"],
      pending: "",
    });
  });

  it("trailing newline empties pending", () => {
    expect(splitStream("x", "\n")).toEqual({ lines: ["x"], pending: "" });
  });

  it("empty chunk returns pending unchanged and no lines", () => {
    expect(splitStream("x", "")).toEqual({ lines: [], pending: "x" });
  });

  it("empty both strings: no lines, empty pending", () => {
    expect(splitStream("", "")).toEqual({ lines: [], pending: "" });
  });

  it("lone \\r is not a delimiter and is not stripped", () => {
    expect(splitStream("", "a\rb")).toEqual({ lines: [], pending: "a\rb" });
  });

  it("only a \\r immediately before a \\n is stripped, a lone \\r in a line is kept", () => {
    expect(splitStream("", "a\rb\nc")).toEqual({
      lines: ["a\rb"],
      pending: "c",
    });
  });

  it("multiple newlines produce multiple lines with empty pending", () => {
    expect(splitStream("", "a\nb\nc\n")).toEqual({
      lines: ["a", "b", "c"],
      pending: "",
    });
  });

  it("consecutive \\n\\n yields an empty line between", () => {
    expect(splitStream("", "a\n\nb")).toEqual({
      lines: ["a", ""],
      pending: "b",
    });
  });

  it("leading newline yields a leading empty line", () => {
    expect(splitStream("", "\nab")).toEqual({ lines: [""], pending: "ab" });
  });

  it("CRLF before an empty line: \\r stripped, empty line preserved", () => {
    expect(splitStream("", "a\r\n\r\n")).toEqual({
      lines: ["a", ""],
      pending: "",
    });
  });

  it("mixed \\n and \\r\\n delimiters in one chunk", () => {
    expect(splitStream("", "a\nb\r\nc\n")).toEqual({
      lines: ["a", "b", "c"],
      pending: "",
    });
  });

  it("pending that already ends in \\r keeps the \\r until a \\n arrives (no newline case)", () => {
    expect(splitStream("a\r", "")).toEqual({ lines: [], pending: "a\r" });
  });

  it("a \\r split across the pending/chunk boundary before \\n is stripped", () => {
    expect(splitStream("a\r", "\nb")).toEqual({ lines: ["a"], pending: "b" });
  });

  it("reconstruction invariant: lines re-terminated with \\n plus pending equals combined with \\r-before-\\n dropped", () => {
    const pending = "pre\r";
    const chunk = "fix\r\nmid\nend\rtail";
    const result = splitStream(pending, chunk);
    const rebuilt = result.lines.map((l) => `${l}\n`).join("") + result.pending;
    const combined = pending + chunk;
    const expected = combined.replace(/\r\n/g, "\n");
    expect(rebuilt).toBe(expected);
  });

  it("return shape: lines is always a string[] and pending is a string", () => {
    const result = splitStream("", "no-newline-here");
    expect(Array.isArray(result.lines)).toBe(true);
    expect(result.lines.every((l) => typeof l === "string")).toBe(true);
    expect(typeof result.pending).toBe("string");
  });
});
