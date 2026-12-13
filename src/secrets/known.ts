/**
 * Canonical list of credentials Ghostrail reads and `secrets-setup` scaffolds
 * placeholders for. Only variable names live here; values come from the process
 * environment after the secrets loader applies `secrets.env` and `.ghostrail.env`.
 *
 * Container forwarding does not blindly pass this entire list: `build.ts`
 * narrows container env forwarding to shared GitHub credentials plus the active
 * agent connector's `authEnvVars` (never `LINEAR_API_KEY`, and never unrelated
 * agents' credentials).
 *
 * Lives in a leaf module so `secrets-setup`, `.ghostrail.env` allowlisting, and
 * factory wiring can share it without pulling in the rest of the dependency graph.
 */
export const DEFAULT_FORWARD_ENV = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "AGY_ADC_AUTH",
  "MUSE_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "LINEAR_API_KEY",
] as const;

/** A credential name ghostrail reads. */
export type CredentialKey = (typeof DEFAULT_FORWARD_ENV)[number];
