/** Said when neither stream carried anything, rather than a dangling colon. */
export const NO_OUTPUT_REASON = "the agent produced no output";

/** The longest reason worth recording: it lands in a tracker comment and a run row. */
const MAX_REASON = 500;

/**
 * The agent's own closing statement, bounded, or undefined when it said
 * nothing. This is the envelope's `result` field, which `claude -p` writes on
 * every clean exit, including one where the agent also wrote a result document.
 */
export function spokenReason(stdout: string): string | undefined {
  const spoken = resultFromJson(stdout);
  return spoken === undefined ? undefined : truncate(spoken);
}

/**
 * Why a run that exited clean left no result document. The agent's own closing
 * words when it said any, else a plain statement of the facts: a bare "no
 * change" hides the difference between deciding there was nothing to do and
 * falling over silently, and the operator has nothing else to go on.
 */
export function describeSilentRun(stdout: string, stderr: string): string {
  const spoken = firstNonEmpty([resultFromJson(stdout), stderr.trim(), stdout.trim()]);
  return spoken === undefined
    ? `the agent exited cleanly without writing a result, and ${NO_OUTPUT_REASON}`
    : truncate(spoken);
}

/**
 * Named because it is the specific trap, not a generic suggestion. When a
 * composed Claude profile exists the agent runs with HOME pointed at it, and
 * the profile deliberately carries no `.credentials.json`, so an interactive
 * `claude` login in the real home directory is invisible to the agent. Env-var
 * auth does not go through HOME, so it works either way.
 */
const NOT_LOGGED_IN_HINT =
  " (set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY: an interactive login is not visible to the agent, which runs with HOME pointed at the ghostrail Claude profile)";

/**
 * The `result` field of the agent's output envelope, if there is one.
 *
 * Tries the whole text first (`--output-format json`), then the last non-empty
 * line (`stream-json`, which is JSONL and puts the final envelope last). Both
 * shapes are in the arg surface, and dumping raw JSONL as the reason would bury
 * the message in noise.
 *
 * Exported because it is not failure-specific: an agent that exits clean and
 * writes no result document still says what it did here, and that text is the
 * only account of a silent run anyone gets.
 */
export function resultFromJson(stdout: string): string | undefined {
  const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
  const lastLine = lines[lines.length - 1];
  for (const candidate of [stdout, lastLine]) {
    if (candidate === undefined) continue;
    const result = resultField(candidate);
    if (result !== undefined) return result;
  }
  return undefined;
}

/**
 * The `total_cost_usd` of the agent's output envelope, or undefined.
 *
 * Lives next to {@link resultFromJson} and tries the same two shapes, because
 * both read one field out of the same payload: `--output-format json` puts the
 * envelope in the whole text, `stream-json` puts it on the last non-empty line.
 * Two parsers for one envelope would drift.
 *
 * Undefined covers every way of not knowing: absent, not a number, NaN,
 * infinite, or negative. A non-finite cost poisons every sum it enters, and a
 * negative one would let a single run refund the tick's budget. Zero is a
 * value, not a miss: a run that genuinely cost nothing reported a cost, and the
 * caller charges an assumption for a run that reported none.
 *
 * Never throws. Unparseable output means a missing cost, not a failed run: the
 * work happened, and failing it over its accounting would be worse than not
 * knowing what it spent.
 */
export function costFromJson(stdout: string): number | undefined {
  const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
  const lastLine = lines[lines.length - 1];
  for (const candidate of [stdout, lastLine]) {
    if (candidate === undefined) continue;
    const cost = costField(candidate);
    if (cost !== undefined) return cost;
  }
  return undefined;
}

/** The usable `total_cost_usd` of one JSON object, or undefined. */
function costField(text: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const cost = (parsed as { total_cost_usd?: unknown }).total_cost_usd;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return undefined;
    return cost;
  } catch {
    return undefined;
  }
}

/** The non-empty string `result` of one JSON object, or undefined. */
function resultField(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const result = (parsed as { result?: unknown }).result;
    if (typeof result !== "string") return undefined;
    const trimmed = result.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  } catch {
    return undefined;
  }
}

function truncate(reason: string): string {
  return reason.length <= MAX_REASON ? reason : `${reason.slice(0, MAX_REASON)}…`;
}

/**
 * The one-line error recorded for a failed agent run.
 *
 * The reason is taken from stderr when it has one, else from the `result` field
 * of the agent's JSON envelope, else from raw stdout. That order matters:
 * `claude -p --output-format json` writes its failure reason to **stdout**, so
 * reading stderr alone reported an empty reason on the most common failures.
 *
 * Never throws: JSON parsing is a convenience, and unparseable output simply
 * falls through to the raw text.
 */
export function describeAgentFailure(exitCode: number, stdout: string, stderr: string): string {
  const reason =
    firstNonEmpty([stderr.trim(), resultFromJson(stdout), stdout.trim()]) ?? NO_OUTPUT_REASON;
  const hint = /not logged in/i.test(reason) ? NOT_LOGGED_IN_HINT : "";
  return `claude exited ${exitCode}: ${truncate(reason)}${hint}`;
}

function firstNonEmpty(candidates: readonly (string | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0) return candidate;
  }
  return undefined;
}
