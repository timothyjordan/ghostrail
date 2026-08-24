import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, parse, validate } from "graphql";
import { describe, expect, it } from "vitest";
import { LINEAR_DOCUMENTS } from "../../src/source/linear.js";

/**
 * Oracle: Linear's own schema, snapshotted into
 * `test/fixtures/linear-schema.graphql` by `scripts/linear-schema-snapshot.mjs`.
 *
 * Every other Linear test fakes the requester, so a document is only ever
 * checked against a payload we wrote to match it. That is circular, and it hid
 * a real one: `ELIGIBLE_ISSUES_QUERY` passed `filter` to `inverseRelations`,
 * which takes no such argument, so every tick failed with `Linear HTTP 400` for
 * two releases while the suite stayed green (TJ-1660).
 *
 * These tests are the non-circular half: the documents we actually send, put in
 * front of a schema we did not write.
 */

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "linear-schema.graphql",
);
const schema = buildSchema(readFileSync(FIXTURE, "utf8"));

describe("Linear documents against Linear's schema", () => {
  it.each(Object.keys(LINEAR_DOCUMENTS))("%s is valid", (name) => {
    const errors = validate(schema, parse(LINEAR_DOCUMENTS[name] as string));
    expect(errors.map((error) => error.message)).toEqual([]);
  });

  it("ships at least one document, so an empty registry cannot pass vacuously", () => {
    expect(Object.keys(LINEAR_DOCUMENTS).length).toBeGreaterThan(0);
  });

  it("names every document after the operation it declares", () => {
    // A document filed under the wrong key is still validated, but the failure
    // message would point at the wrong query. Cheap to keep honest.
    for (const [name, source] of Object.entries(LINEAR_DOCUMENTS)) {
      const operations = parse(source).definitions.filter((d) => d.kind === "OperationDefinition");
      expect(operations).toHaveLength(1);
      expect(operations[0]?.name?.value).toBe(name);
    }
  });
});

describe("the snapshot is a real schema, not an empty one", () => {
  // Guards the guard: a fixture that failed to generate, or one pruned down to
  // nothing, would validate every document trivially and assert nothing at all.
  it("defines the fields the eligible-issues query depends on", () => {
    const issue = schema.getType("Issue");
    expect(issue).toBeDefined();
    const fields = (issue as { getFields(): Record<string, unknown> }).getFields();
    expect(Object.keys(fields)).toEqual(expect.arrayContaining(["inverseRelations", "children"]));
  });

  it("rejects a field Linear does not have", () => {
    const errors = validate(schema, parse("query Probe { issues { nodes { notARealField } } }"));
    expect(errors.length).toBeGreaterThan(0);
  });

  it("rejects the exact argument that broke the eligible-issues query", () => {
    // The regression, pinned: `Issue.inverseRelations` takes paging arguments
    // and no filter. If a future snapshot ever accepts this, the snapshot is
    // wrong, not Linear.
    const errors = validate(
      schema,
      parse(`query Probe {
        issues { nodes { inverseRelations(filter: { type: { eq: blocks } }) { nodes { type } } } }
      }`),
    );
    expect(errors.map((error) => error.message).join(" ")).toContain("filter");
  });
});
