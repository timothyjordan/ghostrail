/**
 * Host env names forwarded into every container `docker exec` by default, so the
 * agent and gate have the credentials they need. Only names are configured;
 * values come from the process environment (after the secrets loader has applied
 * them), and unset names are simply skipped. The container inherits nothing else.
 *
 * This is also the canonical list of credentials ghostrail reads, so
 * `secrets-setup` scaffolds a placeholder for exactly these names. It lives in a
 * leaf module so both consumers can share it without dragging in the factory's
 * dependency graph.
 *
 * Agent auth covers both rails: ANTHROPIC_API_KEY bills metered API and wins if
 * both are set; CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) bills the
 * Pro/Max subscription when the API key is unset.
 */
export const DEFAULT_FORWARD_ENV = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "LINEAR_API_KEY",
] as const;

/** A credential name ghostrail reads. */
export type CredentialKey = (typeof DEFAULT_FORWARD_ENV)[number];
