import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { extractPlaceholders, extractResultFields, missingSignals } from "../../src/init/drift.js";

/**
 * Oracle: specs/template-update.spec.md, section `missingSignals`.
 *
 * "The placeholders and fields present in `template` and absent from `current`.
 * Set difference in that direction only... Both lists sorted and deduplicated...
 * Never throws. Deterministic. Neither argument is mutated."
 */

// Names are lowercase here on purpose: the spec says "sorted" without naming a
// comparator, and every reasonable comparator agrees on lowercase ASCII.
const nameArb = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz".split("")), {
    minLength: 1,
    maxLength: 8,
  })
  .map((cs) => cs.join(""));

const namesArb = (max = 6) => fc.uniqueArray(nameArb, { maxLength: max });
// `status` is the discriminator and is never itself a reported field.
const fieldNamesArb = (max = 6) =>
  fc.uniqueArray(
    nameArb.filter((n) => n !== "status"),
    { maxLength: max },
  );

const textArb = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc
    .array(
      fc.oneof(
        fc.constantFrom(
          "{{",
          "}}",
          "{{}}",
          "{{ name }}",
          "{{id}}",
          "{{{id}}}",
          '"status":',
          '"testPlan":',
          '"reason":',
          "\n",
          " ",
        ),
        fc.string({ maxLength: 6 }),
      ),
      { maxLength: 30 },
    )
    .map((parts) => parts.join("")),
);

const placeholderText = (names: string[]) => names.map((n) => `Use {{${n}}} here.`).join("\n");
const fieldText = (names: string[]) =>
  names.map((n) => `{ "status": "done", "${n}": "..." }`).join("\n");
const doc = (placeholders: string[], fields: string[]) =>
  ["# prompt", placeholderText(placeholders), "", "Result document:", fieldText(fields)].join("\n");

const diff = (template: string[], current: string[]) =>
  [...new Set(template.filter((n) => !current.includes(n)))].sort();

describe("missingSignals: properties", () => {
  it("never throws, and always returns two string arrays", () => {
    fc.assert(
      fc.property(textArb, textArb, (current, template) => {
        const signals = missingSignals(current, template);
        expect(Array.isArray(signals.placeholders)).toBe(true);
        expect(Array.isArray(signals.fields)).toBe(true);
        for (const value of [...signals.placeholders, ...signals.fields]) {
          expect(typeof value).toBe("string");
        }
      }),
    );
  });

  it("returns both lists sorted and free of duplicates", () => {
    fc.assert(
      fc.property(textArb, textArb, (current, template) => {
        const signals = missingSignals(current, template);
        for (const list of [signals.placeholders, signals.fields]) {
          expect(new Set(list).size).toBe(list.length);
          expect(list).toEqual([...list].sort());
        }
      }),
    );
  });

  it("reports nothing when the two files are identical", () => {
    fc.assert(
      fc.property(textArb, (text) => {
        expect(missingSignals(text, text)).toEqual({ placeholders: [], fields: [] });
      }),
    );
  });

  it("reports exactly the placeholders the template has and the current file lacks", () => {
    fc.assert(
      fc.property(
        namesArb(),
        namesArb(),
        fieldNamesArb(),
        (currentNames, templateNames, shared) => {
          const signals = missingSignals(doc(currentNames, shared), doc(templateNames, shared));
          expect(signals.placeholders).toEqual(diff(templateNames, currentNames));
        },
      ),
    );
  });

  it("reports exactly the result fields the template has and the current file lacks", () => {
    fc.assert(
      fc.property(
        fieldNamesArb(),
        fieldNamesArb(),
        namesArb(),
        (currentFields, templateFields, shared) => {
          const signals = missingSignals(doc(shared, currentFields), doc(shared, templateFields));
          expect(signals.fields).toEqual(diff(templateFields, currentFields));
        },
      ),
    );
  });

  it("ignores whatever extra signals the current file carries beyond the template", () => {
    fc.assert(
      fc.property(
        namesArb(),
        fieldNamesArb(),
        namesArb(),
        fieldNamesArb(),
        namesArb(4),
        fieldNamesArb(4),
        (currentNames, currentFields, templateNames, templateFields, extraNames, extraFields) => {
          const template = doc(templateNames, templateFields);
          const plain = missingSignals(doc(currentNames, currentFields), template);
          const withExtras = missingSignals(
            doc(
              [...currentNames, ...extraNames.filter((n) => !templateNames.includes(n))],
              [...currentFields, ...extraFields.filter((f) => !templateFields.includes(f))],
            ),
            template,
          );
          expect(withExtras).toEqual(plain);
        },
      ),
    );
  });

  it("reports nothing when the current file is a superset of the template", () => {
    fc.assert(
      fc.property(
        namesArb(),
        fieldNamesArb(),
        namesArb(4),
        fieldNamesArb(4),
        (templateNames, templateFields, extraNames, extraFields) => {
          const signals = missingSignals(
            doc([...templateNames, ...extraNames], [...templateFields, ...extraFields]),
            doc(templateNames, templateFields),
          );
          expect(signals).toEqual({ placeholders: [], fields: [] });
        },
      ),
    );
  });

  it("reports nothing when the template is empty", () => {
    fc.assert(
      fc.property(textArb, (current) => {
        expect(missingSignals(current, "")).toEqual({ placeholders: [], fields: [] });
      }),
    );
  });

  it("reports the whole template when the current file is empty", () => {
    fc.assert(
      fc.property(namesArb(), fieldNamesArb(), (names, fields) => {
        expect(missingSignals("", doc(names, fields))).toEqual({
          placeholders: [...names].sort(),
          fields: [...fields].sort(),
        });
      }),
    );
  });

  it("only ever reports signals the template actually has", () => {
    fc.assert(
      fc.property(textArb, textArb, (current, template) => {
        const signals = missingSignals(current, template);
        const templatePlaceholders = extractPlaceholders(template);
        const templateFields = extractResultFields(template);
        for (const name of signals.placeholders) expect(templatePlaceholders).toContain(name);
        for (const field of signals.fields) expect(templateFields).toContain(field);
      }),
    );
  });

  it("never reports a signal the current file already has", () => {
    fc.assert(
      fc.property(textArb, textArb, (current, template) => {
        const signals = missingSignals(current, template);
        const currentPlaceholders = extractPlaceholders(current);
        const currentFields = extractResultFields(current);
        for (const name of signals.placeholders) expect(currentPlaceholders).not.toContain(name);
        for (const field of signals.fields) expect(currentFields).not.toContain(field);
      }),
    );
  });

  it("is deterministic and leaves both arguments unchanged", () => {
    fc.assert(
      fc.property(textArb, textArb, (current, template) => {
        const currentBefore = String(current);
        const templateBefore = String(template);

        const first = missingSignals(current, template);
        first.placeholders.push("injected-by-caller");
        first.fields.push("injected-by-caller");
        const second = missingSignals(current, template);

        expect(current).toBe(currentBefore);
        expect(template).toBe(templateBefore);
        expect(second.placeholders).not.toContain("injected-by-caller");
        expect(second.fields).not.toContain("injected-by-caller");
        expect(second).toEqual(missingSignals(currentBefore, templateBefore));
      }),
    );
  });
});
