# splitStream

Split a running text stream into complete lines.

Signature: `splitStream(pending: string, chunk: string): { lines: string[]; pending: string }`.

## Should

- Let `combined = pending + chunk`. The result's `lines` are the segments of
  `combined` that are terminated by a `\n`, in order, with a single trailing
  `\r` removed from each (so `\r\n` and `\n` both delimit lines). The result's
  `pending` is the remaining text after the last `\n` (which may be empty).
- **No newline** in `combined` → `lines` is `[]` and `pending` is `combined`.
  So `splitStream("", "abc")` is `{ lines: [], pending: "abc" }`.
- **Carries pending across chunks:** `splitStream("ab", "c\nd")` is
  `{ lines: ["abc"], pending: "d" }`.
- **One line:** `splitStream("", "a\nb")` is `{ lines: ["a"], pending: "b" }`.
- **CRLF:** `splitStream("", "a\r\nb\r\n")` is `{ lines: ["a", "b"], pending: "" }`.
- **Trailing newline empties pending:** `splitStream("x", "\n")` is
  `{ lines: ["x"], pending: "" }`.
- **Empty chunk** returns the pending unchanged and no lines:
  `splitStream("x", "")` is `{ lines: [], pending: "x" }`.
- **A lone `\r` is not a delimiter:** `splitStream("", "a\rb")` is
  `{ lines: [], pending: "a\rb" }`. Only a `\r` immediately before a `\n` is
  stripped.
- **Multiple newlines** produce multiple lines: `splitStream("", "a\nb\nc\n")`
  is `{ lines: ["a", "b", "c"], pending: "" }`; a run of `\n\n` yields an empty
  line: `splitStream("", "a\n\nb")` is `{ lines: ["a", ""], pending: "b" }`.

## Acceptance criteria

- Never throws for any two strings.
- `lines` is always an array of strings and `pending` is always a string.
- Concatenating the lines (each re-terminated with `\n`) and the pending
  reconstructs `pending + chunk` except that a `\r` directly before a `\n` is
  dropped.
