/**
 * Token-free git auth for cloning private GitHub repos. Instead of embedding a
 * token in the clone URL (which would persist in the workspace's `origin`), we
 * pass an inline git credential helper that reads the token from an environment
 * variable at clone time. The persisted `origin` stays a clean URL, so the later
 * push (in the container) authenticates through the image's baked `gh` helper.
 */

/** Env var the inline clone credential helper reads the token from. */
export const CLONE_TOKEN_ENV = "GHOSTRAIL_GIT_TOKEN";

/**
 * The inline helper git runs (via `sh`) to answer a GitHub https credential
 * request: username `x-access-token`, password from {@link CLONE_TOKEN_ENV}. The
 * token is never in the process arguments, only in the environment.
 */
const GITHUB_CREDENTIAL_HELPER = `!f() { test "$1" = get && printf 'username=x-access-token\\npassword=%s\\n' "$${CLONE_TOKEN_ENV}"; }; f`;

/** True for an `https://github.com/...` URL, which needs a token to clone privately. */
export function isGithubHttps(url: string): boolean {
  return /^https:\/\/github\.com\//i.test(url.trim());
}

/**
 * Extra `git` arguments (before the subcommand) that authenticate a GitHub https
 * clone from {@link CLONE_TOKEN_ENV}. Empty when there is no token or the URL is
 * not a GitHub https URL (local paths and other hosts clone unchanged).
 */
export function cloneCredentialArgs(url: string, hasToken: boolean): string[] {
  if (!hasToken || !isGithubHttps(url)) return [];
  return ["-c", `credential.https://github.com.helper=${GITHUB_CREDENTIAL_HELPER}`];
}
