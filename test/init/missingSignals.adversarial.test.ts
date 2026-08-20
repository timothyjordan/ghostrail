import { describe, expect, it } from "vitest";
import { missingSignals } from "../../src/init/drift.js";

/**
 * Oracle: specs/template-update.spec.md, section `missingSignals` (plus the
 * extraction rules it composes from).
 *
 * The decisive claim is DIRECTIONALITY: the result names what `template` has
 * and `current` lacks, and says nothing at all about what `current` carries in
 * addition. A repo that is ahead is not drifting behind.
 */

const p = (name: string) => `Use {{${name}}} in the prompt.`;
const statusLine = (...keys: string[]) =>
  `{ "status": "done", ${keys.map((k) => `"${k}": "..."`).join(", ")} }`;

describe("missingSignals: directionality", () => {
  it("reports a placeholder the template renders and the current file never mentions", () => {
    const current = [p("title"), p("repo")].join("\n");
    const template = [p("title"), p("repo"), p("description")].join("\n");

    expect(missingSignals(current, template)).toEqual({
      placeholders: ["description"],
      fields: [],
    });
  });

  it("says nothing about a placeholder the current file has and the template lacks", () => {
    const current = [p("title"), p("branch"), p("reviewer")].join("\n");
    const template = [p("title")].join("\n");

    expect(missingSignals(current, template)).toEqual({
      placeholders: [],
      fields: [],
    });
  });

  it("reports a result field the template documents and the current file does not", () => {
    const current = statusLine("summary");
    const template = statusLine("summary", "testPlan");

    expect(missingSignals(current, template)).toEqual({
      placeholders: [],
      fields: ["testPlan"],
    });
  });

  it("says nothing about a result field the current file has and the template lacks", () => {
    const current = statusLine("summary", "reviewer", "coverage");
    const template = statusLine("summary");

    expect(missingSignals(current, template)).toEqual({
      placeholders: [],
      fields: [],
    });
  });

  it("reports only the deficit when each side has something the other does not", () => {
    const current = [p("title"), p("branch"), statusLine("summary", "coverage")].join("\n");
    const template = [p("title"), p("description"), statusLine("summary", "testPlan")].join("\n");

    expect(missingSignals(current, template)).toEqual({
      placeholders: ["description"],
      fields: ["testPlan"],
    });
  });
});

describe("missingSignals: the case it was built for", () => {
  it("names exactly `{{description}}` and `testPlan` for the hand port from TJ-1534", () => {
    const template = [
      "# Resolve issue",
      "",
      `Issue: ${p("title")}`,
      `Context: ${p("description")}`,
      `Repo: ${p("repo")}`,
      "",
      "Write a result document:",
      "",
      statusLine("summary", "testPlan"),
      '{ "status": "noop", "reason": "..." }',
    ].join("\n");

    const current = [
      "# Resolve the issue, in our words",
      "",
      `Issue: ${p("title")}`,
      `Repo: ${p("repo")}`,
      "",
      "Finish by writing a result document:",
      "",
      statusLine("summary"),
      '{ "status": "noop", "reason": "..." }',
    ].join("\n");

    expect(missingSignals(current, template)).toEqual({
      placeholders: ["description"],
      fields: ["testPlan"],
    });
  });
});

describe("missingSignals: the quiet cases", () => {
  it("returns two empty lists for identical inputs", () => {
    const text = [p("title"), p("description"), statusLine("summary", "testPlan")].join("\n");

    expect(missingSignals(text, text)).toEqual({ placeholders: [], fields: [] });
  });

  it("returns two empty lists when the current file is a strict superset", () => {
    const template = [p("title"), statusLine("summary")].join("\n");
    const current = [
      p("title"),
      p("description"),
      p("repo"),
      statusLine("summary", "testPlan", "reason"),
    ].join("\n");

    expect(missingSignals(current, template)).toEqual({ placeholders: [], fields: [] });
  });

  it("returns two empty lists when both sides are empty", () => {
    expect(missingSignals("", "")).toEqual({ placeholders: [], fields: [] });
  });

  it("returns two empty lists for an empty template, whatever the current file carries", () => {
    const current = [p("title"), p("description"), statusLine("summary", "testPlan")].join("\n");

    expect(missingSignals(current, "")).toEqual({ placeholders: [], fields: [] });
  });

  it("reports everything the template has when the current file is empty", () => {
    const template = [p("title"), p("description"), statusLine("summary", "testPlan")].join("\n");

    expect(missingSignals("", template)).toEqual({
      placeholders: ["description", "title"],
      fields: ["summary", "testPlan"],
    });
  });
});

describe("missingSignals: shape of the two lists", () => {
  it("returns both lists sorted", () => {
    const template = [
      p("zebra"),
      p("apple"),
      p("mango"),
      statusLine("zulu", "alpha", "mango"),
    ].join("\n");

    expect(missingSignals("", template)).toEqual({
      placeholders: ["apple", "mango", "zebra"],
      fields: ["alpha", "mango", "zulu"],
    });
  });

  it("deduplicates repeats on either side", () => {
    const template = [
      p("alpha"),
      p("alpha"),
      p("alpha"),
      statusLine("beta"),
      statusLine("beta", "beta"),
    ].join("\n");

    expect(missingSignals("", template)).toEqual({
      placeholders: ["alpha"],
      fields: ["beta"],
    });
  });
});

describe("missingSignals: what counts as a placeholder", () => {
  it("ignores `{{ name }}` with inner spaces, which the renderer never substitutes", () => {
    const template = ["{{ description }}", "{{ description}}", "{{description }}"].join("\n");

    expect(missingSignals("", template)).toEqual({ placeholders: [], fields: [] });
  });

  it("ignores `{{}}`", () => {
    expect(missingSignals("", "{{}} and {{}} again")).toEqual({
      placeholders: [],
      fields: [],
    });
  });

  it("reads a nested run `{{{id}}}` as the placeholder `{{id}}` it contains", () => {
    expect(missingSignals("", "value: {{{id}}}")).toEqual({
      placeholders: ["id"],
      fields: [],
    });
  });

  it("matches case-sensitively, so a differently-cased name does not satisfy the template", () => {
    // The renderer substitutes an exact name; `{{issueid}}` is not `{{issueId}}`.
    expect(missingSignals(p("issueid"), p("issueId"))).toEqual({
      placeholders: ["issueId"],
      fields: [],
    });
  });

  it("counts a placeholder mentioned anywhere in the current file as present", () => {
    const current = "Prose that happens to mention {{description}} in passing.";
    const template = [p("description"), p("title")].join("\n");

    expect(missingSignals(current, template)).toEqual({
      placeholders: ["title"],
      fields: [],
    });
  });

  // The spec says name is "one or more ASCII letters, digits, or underscores" (so
  // `ID` qualifies) but explains case-significance with "`{{ID}}` is not a
  // placeholder the renderer knows", which could also be read as excluding an
  // all-uppercase name outright. Undetermined.
  // The spec now pins this: extraction is syntactic, so `{{ID}}` yields `ID`
  // even though the renderer would not substitute it.
  it("extracts an all-uppercase `{{ID}}` as the name `ID`", () => {
    expect(missingSignals("", "{{ID}} and {{id}}")).toEqual({
      placeholders: ["ID", "id"],
      fields: [],
    });
  });
});

describe("missingSignals: what counts as a result field", () => {
  it('ignores a key on a line that does not mention "status"', () => {
    const template = ['{ "testPlan": "..." }', 'The prompt should mention a "reason": here.'].join(
      "\n",
    );

    expect(missingSignals("", template)).toEqual({ placeholders: [], fields: [] });
  });

  it("never reports `status` itself, the discriminator every example carries", () => {
    const template = statusLine("testPlan");

    expect(missingSignals("", template)).toEqual({
      placeholders: [],
      fields: ["testPlan"],
    });
  });

  it("does not credit the current file for a key that appears outside a status line", () => {
    // Both sides are scanned by the same rule: prose elsewhere cannot contribute
    // a field, so a `testPlan` mentioned only in prose is still missing.
    const current = [
      '{ "status": "done", "summary": "..." }',
      'Also write a "testPlan": value.',
    ].join("\n");
    const template = statusLine("summary", "testPlan");

    expect(missingSignals(current, template)).toEqual({
      placeholders: [],
      fields: ["testPlan"],
    });
  });

  it("scopes each line separately, so several examples all contribute", () => {
    const template = [
      '{ "status": "done", "testPlan": "..." }',
      '{ "status": "noop", "reason": "..." }',
    ].join("\n");

    expect(missingSignals("", template)).toEqual({
      placeholders: [],
      fields: ["reason", "testPlan"],
    });
  });
});

describe("missingSignals: purity", () => {
  it("leaves both arguments unchanged", () => {
    const current = [p("title"), statusLine("summary")].join("\n");
    const template = [p("title"), p("description"), statusLine("summary", "testPlan")].join("\n");
    const currentBefore = String(current);
    const templateBefore = String(template);

    missingSignals(current, template);

    expect(current).toBe(currentBefore);
    expect(template).toBe(templateBefore);
  });

  it("is deterministic, and a caller mutating one result cannot affect the next", () => {
    const current = p("title");
    const template = [p("title"), p("description"), statusLine("testPlan")].join("\n");

    const first = missingSignals(current, template);
    expect(first).toEqual({ placeholders: ["description"], fields: ["testPlan"] });

    first.placeholders.push("injected");
    first.fields.length = 0;

    expect(missingSignals(current, template)).toEqual({
      placeholders: ["description"],
      fields: ["testPlan"],
    });
  });
});
