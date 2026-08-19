import { describe, it, expect } from 'vitest';
import { describeSilentRun, NO_OUTPUT_REASON } from "../../src/agent/failure.js";

/**
 * Adversarial tests for `describeSilentRun(stdout, stderr)`.
 *
 * Oracle: the TJ-1528 spec only (plus the exported `NO_OUTPUT_REASON` constant
 * from the declaration facade). The implementation was never read.
 *
 * Spec rules under test, in the order the spec states them:
 *   1. a non-empty string `result` field mined from stdout wins. Two shapes,
 *      tried in this order: the whole of stdout as one JSON object, then its
 *      last non-empty line as one JSON object.
 *   2. else a non-empty trimmed stderr
 *   3. else a non-empty trimmed stdout, as raw text
 *   4. else fixed text stating both facts. Never empty, never truncated.
 *  Plus: a reason longer than 500 chars is truncated to 500 with a trailing
 *  ellipsis; never throws; deterministic and pure.
 *
 * SPEC AMBIGUITIES deliberately left unasserted (noted again at each site):
 *   a) whether the trailing ellipsis counts toward the 500 (final length 500)
 *      or is appended after 500 kept chars (final length 501)
 *   b) the exact wording of the rule-4 fallback, beyond it containing
 *      NO_OUTPUT_REASON and stating both facts
 *   c) whether a line of only spaces counts as "non-empty" when locating the
 *      last non-empty line
 *   d) whether the 500 bound counts UTF-16 code units or code points
 */

const ELLIPSIS = '…';

/** Assert a reason was truncated per the spec, without pinning ambiguity (a). */
function expectTruncatedFrom(reason: string, original: string): void {
  expect(reason.endsWith(ELLIPSIS)).toBe(true);
  const kept = reason.slice(0, -1);
  // "truncated to 500 with a trailing ellipsis": the kept text is at most 500,
  // and the whole string is 500 or 501 depending on ambiguity (a).
  expect(kept.length).toBeLessThanOrEqual(500);
  expect(reason.length).toBeGreaterThanOrEqual(500);
  expect(reason.length).toBeLessThanOrEqual(501);
  // What survives must be a genuine prefix of the reason it came from.
  expect(original.startsWith(kept)).toBe(true);
}

describe('describeSilentRun: rule 1, the envelope result field', () => {
  it('uses the `result` field of a whole-stdout JSON envelope', () => {
    expect(describeSilentRun('{"result":"nothing needed changing"}', '')).toBe(
      'nothing needed changing',
    );
  });

  it('trims the `result` field before returning it', () => {
    expect(describeSilentRun('{"result":"   already up to date  \\n"}', '')).toBe(
      'already up to date',
    );
  });

  it('still parses the whole envelope when it has a trailing newline', () => {
    expect(describeSilentRun('{"result":"clean tree"}\n', '')).toBe('clean tree');
  });

  it('reads the `result` off the last non-empty line of stream-json output', () => {
    const stdout = [
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":"thinking"}}',
      '{"type":"result","result":"the branch already had the fix"}',
    ].join('\n');
    expect(describeSilentRun(stdout, '')).toBe('the branch already had the fix');
  });

  it('uses the LAST line envelope, not an earlier line that also has a result', () => {
    const stdout = [
      '{"type":"user","result":"stale early result"}',
      '{"type":"result","result":"final closing statement"}',
    ].join('\n');
    expect(describeSilentRun(stdout, '')).toBe('final closing statement');
  });

  it('finds the envelope past trailing blank lines', () => {
    const stdout = '{"type":"result","result":"nothing to do"}\n\n\n';
    expect(describeSilentRun(stdout, '')).toBe('nothing to do');
  });

  it('prefers the whole-text parse even when the last non-empty line is not JSON', () => {
    // Pretty-printed `--output-format json`: the whole text parses, while the
    // last non-empty line is a bare "}". Rule 1 tries the whole text first.
    const stdout = '{\n  "type": "result",\n  "result": "no work remained"\n}';
    expect(describeSilentRun(stdout, '')).toBe('no work remained');
  });

  it('does NOT scan earlier lines when the last non-empty line is an object without a result', () => {
    // An implementation that searches every line would wrongly surface the
    // buried result. The spec says: the last non-empty line.
    const stdout = [
      '{"type":"assistant","result":"buried and must not be used"}',
      '{"type":"result","is_error":false}',
    ].join('\n');
    expect(describeSilentRun(stdout, 'stderr had the only text')).toBe('stderr had the only text');
  });
});

describe('describeSilentRun: precedence between the three sources', () => {
  it('prefers the envelope result over a non-empty stderr (the inversion of describeAgentFailure)', () => {
    const reason = describeSilentRun(
      '{"result":"I reviewed the diff and found nothing to change"}',
      'warning: node deprecation notice\n',
    );
    expect(reason).toBe('I reviewed the diff and found nothing to change');
  });

  it('prefers a stream-json envelope result over a non-empty stderr', () => {
    const stdout = '{"type":"init"}\n{"type":"result","result":"already applied"}';
    expect(describeSilentRun(stdout, 'npm warn deprecated foo@1.0.0')).toBe('already applied');
  });

  it('prefers the envelope result even when stderr is long and loud', () => {
    const stderr = 'W'.repeat(4000);
    expect(describeSilentRun('{"result":"quiet success"}', stderr)).toBe('quiet success');
  });

  it('prefers stderr over raw non-JSON stdout', () => {
    expect(describeSilentRun('some plain chatter on stdout', '  the real note  ')).toBe(
      'the real note',
    );
  });

  it('falls to raw stdout only when stderr is empty', () => {
    expect(describeSilentRun('  plain chatter on stdout  ', '')).toBe('plain chatter on stdout');
  });

  it('falls to raw stdout when stderr is whitespace only', () => {
    expect(describeSilentRun('plain chatter', '   \n\t  ')).toBe('plain chatter');
  });

  it('returns the whole trimmed stdout as raw text, not just its last line', () => {
    const stdout = '\n  first line of chatter\nsecond line of chatter  \n';
    expect(describeSilentRun(stdout, '')).toBe('first line of chatter\nsecond line of chatter');
  });
});

describe('describeSilentRun: rule 1 fall-throughs (robustness)', () => {
  it('falls through when `result` is an empty string', () => {
    expect(describeSilentRun('{"result":""}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through when `result` is whitespace only', () => {
    expect(describeSilentRun('{"result":"   \\t "}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through to raw stdout when `result` is whitespace only and stderr is empty', () => {
    const stdout = '{"result":"   "}';
    expect(describeSilentRun(stdout, '')).toBe(stdout);
  });

  it('falls through when `result` is a number', () => {
    expect(describeSilentRun('{"result":42}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through when `result` is null', () => {
    expect(describeSilentRun('{"result":null}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through when `result` is a boolean', () => {
    expect(describeSilentRun('{"result":true}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through when `result` is an object', () => {
    expect(describeSilentRun('{"result":{"text":"nested"}}', 'stderr wins here')).toBe(
      'stderr wins here',
    );
  });

  it('falls through when `result` is an array of strings', () => {
    expect(describeSilentRun('{"result":["a","b"]}', 'stderr wins here')).toBe('stderr wins here');
  });

  it('falls through when the envelope has no `result` key at all', () => {
    expect(describeSilentRun('{"type":"result","is_error":false}', 'stderr wins here')).toBe(
      'stderr wins here',
    );
  });

  it('falls through on JSON `null`, using the raw text instead', () => {
    expect(describeSilentRun('null', '')).toBe('null');
  });

  it('falls through on a top-level JSON array', () => {
    expect(describeSilentRun('[{"result":"in an array"}]', 'stderr wins here')).toBe(
      'stderr wins here',
    );
  });

  it('falls through on a top-level JSON array when stderr is empty, keeping the raw text', () => {
    const stdout = '[{"result":"in an array"}]';
    expect(describeSilentRun(stdout, '')).toBe(stdout);
  });

  it('falls through on a top-level JSON string', () => {
    expect(describeSilentRun('"just a json string"', '')).toBe('"just a json string"');
  });

  it('falls through on a top-level JSON number', () => {
    expect(describeSilentRun('12345', '')).toBe('12345');
  });

  it('falls through on truncated JSON, keeping the raw text', () => {
    const stdout = '{"type":"result","result":"the process was killed mid';
    expect(describeSilentRun(stdout, '')).toBe(stdout);
  });

  it('falls through on malformed JSON with a trailing comma', () => {
    expect(describeSilentRun('{"result":"almost valid",}', 'stderr wins here')).toBe(
      'stderr wins here',
    );
  });

  it('falls through on JSONL whose last non-empty line is truncated', () => {
    const stdout = '{"type":"init"}\n{"type":"result","result":"cut off';
    expect(describeSilentRun(stdout, 'stderr wins here')).toBe('stderr wins here');
  });
});

describe('describeSilentRun: the 500 character bound', () => {
  it('leaves a stderr reason of exactly 500 characters untouched', () => {
    const exactly500 = 'a'.repeat(500);
    const reason = describeSilentRun('', exactly500);
    expect(reason).toBe(exactly500);
    expect(reason).toHaveLength(500);
    expect(reason.endsWith(ELLIPSIS)).toBe(false);
  });

  it('truncates a stderr reason of 501 characters', () => {
    const overBy1 = 'b'.repeat(501);
    const reason = describeSilentRun('', overBy1);
    expect(reason).not.toBe(overBy1);
    expectTruncatedFrom(reason, overBy1);
  });

  it('leaves an envelope result of exactly 500 characters untouched', () => {
    const exactly500 = 'c'.repeat(500);
    expect(describeSilentRun(JSON.stringify({ result: exactly500 }), '')).toBe(exactly500);
  });

  it('truncates an envelope result of 501 characters', () => {
    const overBy1 = 'd'.repeat(501);
    expectTruncatedFrom(describeSilentRun(JSON.stringify({ result: overBy1 }), ''), overBy1);
  });

  it('truncates a long stream-json envelope result', () => {
    const long = 'e'.repeat(2000);
    const stdout = '{"type":"init"}\n' + JSON.stringify({ type: 'result', result: long });
    expectTruncatedFrom(describeSilentRun(stdout, ''), long);
  });

  it('truncates a long raw stdout reason', () => {
    const long = 'not json at all. ' + 'f'.repeat(2000);
    expectTruncatedFrom(describeSilentRun(long, ''), long);
  });

  it('measures the bound after trimming, not before', () => {
    // Rule 1 takes the trimmed result, so padding must not eat into the 500.
    const body = 'g'.repeat(600);
    const reason = describeSilentRun(JSON.stringify({ result: `\n\n   ${body}   \n` }), '');
    expect(reason.startsWith('g')).toBe(true);
    expectTruncatedFrom(reason, body);
  });

  it('never returns more than 501 characters, whatever the source', () => {
    const huge = 'h'.repeat(10000);
    const cases: Array<[string, string]> = [
      [JSON.stringify({ result: huge }), ''],
      [JSON.stringify({ result: huge }), huge],
      ['', huge],
      [huge, ''],
      [huge, huge],
      ['{"type":"init"}\n' + JSON.stringify({ result: huge }), huge],
    ];
    for (const [stdout, stderr] of cases) {
      expect(describeSilentRun(stdout, stderr).length).toBeLessThanOrEqual(501);
    }
  });
});

describe('describeSilentRun: rule 4, the fixed fallback', () => {
  it('returns a non-empty reason when both streams are empty', () => {
    expect(describeSilentRun('', '').length).toBeGreaterThan(0);
  });

  it('names the no-output fact when both streams are empty', () => {
    expect(describeSilentRun('', '')).toContain(NO_OUTPUT_REASON);
  });

  it('states more than the no-output fact alone (both facts, per the spec)', () => {
    // Ambiguity (b): the phrasing of the "exited cleanly without writing a
    // result" half is not pinned by the spec, only that it is stated too.
    expect(describeSilentRun('', '').length).toBeGreaterThan(NO_OUTPUT_REASON.length);
  });

  it('uses the same fallback for whitespace-only streams', () => {
    const empty = describeSilentRun('', '');
    expect(describeSilentRun('   \n\t\r\n  ', '  \n ')).toBe(empty);
    expect(describeSilentRun('\n', '')).toBe(empty);
    expect(describeSilentRun('', '\t')).toBe(empty);
  });

  it('never truncates the fixed fallback', () => {
    const reason = describeSilentRun('', '');
    expect(reason.endsWith(ELLIPSIS)).toBe(false);
    expect(reason).not.toContain(ELLIPSIS);
  });

  it('does not fall back when only stderr carries whitespace-surrounded text', () => {
    expect(describeSilentRun('   ', '  something  ')).toBe('something');
  });
});

describe('describeSilentRun: the never-empty guarantee', () => {
  const inputs: Array<[string, string]> = [
    ['', ''],
    [' ', ' '],
    ['\n\n\n', '\t\t'],
    ['{"result":""}', ''],
    ['{"result":"  "}', '  '],
    ['{"result":null}', ''],
    ['{"result":0}', ''],
    ['{}', ''],
    ['[]', ''],
    ['null', ''],
    ['{', ''],
    ['}', ''],
    ['{"result":', ''],
    ['\n{"result":""}\n', '\n'],
    ['{"result":""}\n\n', ''],
    ['{"a":1}\n{"b":2}', ''],
    ['0', ''],
    ['false', ''],
    ['" "', ''],
  ];

  for (const [stdout, stderr] of inputs) {
    it(`returns a non-empty reason for stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`, () => {
      const reason = describeSilentRun(stdout, stderr);
      expect(typeof reason).toBe('string');
      expect(reason.trim()).not.toBe('');
    });
  }
});

describe('describeSilentRun: never throws, deterministic, pure', () => {
  const hostile: Array<[string, string]> = [
    ['', ''],
    ['{', '}'],
    ['{"result":"[31mred[0m"}', ''],
    ['\u{1F600}'.repeat(400), ''],
    ['{"result":"' + 'x'.repeat(50000) + '"}', 'y'.repeat(50000)],
    ['[[[[[[[[[[]]]]]]]]]]', ''],
    ['{"result":{"result":"nested"}}', ''],
    ['undefined', 'NaN'],
    ['\r\n\r\n', '\r'],
    ['{"result":"line1\\nline2"}', ''],
    ['﻿{"result":"bom prefixed"}', ''],
    ['{"__proto__":{"result":"polluted"}}', ''],
    ['{"result":"ok"}\n{"result":"newer"}', 'noise'],
  ];

  for (const [stdout, stderr] of hostile) {
    it(`does not throw for a hostile input (${JSON.stringify(stdout).slice(0, 40)})`, () => {
      expect(() => describeSilentRun(stdout, stderr)).not.toThrow();
    });
  }

  it('is deterministic across repeated calls', () => {
    for (const [stdout, stderr] of hostile) {
      const first = describeSilentRun(stdout, stderr);
      expect(describeSilentRun(stdout, stderr)).toBe(first);
      expect(describeSilentRun(stdout, stderr)).toBe(first);
    }
  });

  it('does not mutate its arguments', () => {
    const stdout = '{"result":"unchanged"}';
    const stderr = 'some warning';
    const stdoutCopy = `${stdout}`;
    const stderrCopy = `${stderr}`;
    describeSilentRun(stdout, stderr);
    expect(stdout).toBe(stdoutCopy);
    expect(stderr).toBe(stderrCopy);
    expect(describeSilentRun(stdoutCopy, stderrCopy)).toBe(describeSilentRun(stdout, stderr));
  });
});
