/** A single configuration problem, addressed by a dotted path into the config. */
export interface ConfigError {
  /** Dotted path to the offending value, e.g. `backend.kind` or `guardrails.timeout`. */
  path: string;
  /** Human-readable description of what is wrong and, where useful, what was expected. */
  message: string;
}

/** The result of parsing/validating config: either a value or a non-empty list of errors. */
export type Result<T> = { ok: true; value: T } | { ok: false; errors: ConfigError[] };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T>(errors: ConfigError[]): Result<T> {
  return { ok: false, errors };
}
