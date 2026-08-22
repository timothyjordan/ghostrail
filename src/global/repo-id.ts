import { createHash } from "node:crypto";

/**
 * What identifies a ghostrail: the repo it works on, not the directory it was
 * set up from. Pure, so the normalization rules that decide whether two clones
 * are one repo can be checked without a git repository.
 */

/** Ports that carry no information, per scheme. */
const DEFAULT_PORTS: Record<string, string> = {
  ssh: "22",
  git: "9418",
  http: "80",
  https: "443",
};

/** Longest readable stem in a {@link repoKey}, before the hash is appended. */
const MAX_STEM = 48;

/**
 * The canonical identity of the repo a git remote points at, as
 * `host[:port]/path/to/repo`, or undefined when the remote is not one.
 *
 * The point is that every spelling of one repo collapses to one string:
 * scp-like and URL forms, with or without `.git`, with or without a default
 * port, are the same repo and must key the same ghostrail.
 *
 * Strict everywhere except case. Anything unrecognised is undefined rather than
 * guessed, because the two failure directions are not symmetric: wrongly
 * merging two repos pools their history and cannot be undone, while wrongly
 * separating two clones only leaves today's behavior in place. The exception is
 * lowercasing, which is deliberately lenient: hosts are case-insensitive and so
 * are repos on the forges people use, so `Owner/Repo` and `owner/repo` are one
 * repo. On a case-sensitive host that could merge two repos differing only in
 * case, which is judged far less likely than someone typing a clone URL with
 * different capitalisation.
 *
 * Never throws. A remote that cannot be read is a missing identity, and the
 * caller falls back to {@link localRepoId}.
 */
export function canonicalRepoId(remote: string): string | undefined {
  const trimmed = remote.trim();
  if (trimmed.length === 0) return undefined;

  const parsed = splitRemote(trimmed);
  if (parsed === undefined) return undefined;

  const path = parsed.path
    .split("/")
    .filter((segment) => segment.length > 0)
    .join("/")
    .replace(/\.git$/i, "");
  // A bare host names no repo, and neither does a path that was only slashes.
  if (path.length === 0) return undefined;

  return `${parsed.host}/${path}`.toLowerCase();
}

/** Host (with any non-default port) and raw path, or undefined. */
function splitRemote(remote: string): { host: string; path: string } | undefined {
  // A local path is not a remote. Checked first so `/srv/git/repo` and
  // `C:\repos\thing` never reach the URL branch and acquire a bogus host.
  if (remote.startsWith("/") || remote.startsWith(".") || /^[a-z]:[\\/]/i.test(remote)) {
    return undefined;
  }

  const url = remote.match(/^([a-z][a-z0-9+.-]*):\/\/([^/\s]+)(\/.*)?$/i);
  if (url !== null) {
    const [, scheme = "", authority = "", path = ""] = url;
    // `file://` addresses a directory, not a remote repo identity.
    if (scheme.toLowerCase() === "file") return undefined;
    return { host: stripPort(dropUserinfo(authority), scheme.toLowerCase()), path };
  }

  // scp-like: [user@]host:path. The colon must not be followed by `/`, which
  // would make it a scheme, and the host must carry no slash.
  const scp = remote.match(/^([^/\s]+):(?!\/)(.+)$/);
  if (scp !== null) {
    const [, authority = "", path = ""] = scp;
    return { host: stripPort(dropUserinfo(authority), "ssh"), path };
  }

  return undefined;
}

/** Drop `user@` and any password: a credential is not part of an identity. */
function dropUserinfo(authority: string): string {
  const at = authority.lastIndexOf("@");
  return at === -1 ? authority : authority.slice(at + 1);
}

/**
 * Drop the scheme's default port, and any empty one. Keep every other.
 *
 * The empty case is not a curiosity. `ssh://local:/owner/repo` left the host as
 * `local:` and produced `local:/owner/repo`, which is character-for-character a
 * {@link localRepoId} for `/owner/repo`: a remote repo and a path-keyed one
 * colliding on a single identity. A trailing colon with no digits is not a
 * port, and treating it as part of the host was the whole bug.
 */
function stripPort(host: string, scheme: string): string {
  const empty = host.match(/^(.*):$/);
  if (empty !== null) return empty[1] ?? host;
  const match = host.match(/^(.*):(\d+)$/);
  if (match === null) return host;
  const [, name = "", port = ""] = match;
  return port === DEFAULT_PORTS[scheme] ? name : host;
}

/**
 * The identity of a repo with no usable remote, from its absolute path.
 *
 * The `local:` prefix means it can never collide with a `host/...` identity,
 * and makes a path-keyed entry visibly path-keyed rather than silently so. The
 * path is kept verbatim: it is already absolute, and case-folding it would be
 * wrong on a case-sensitive filesystem.
 */
export function localRepoId(path: string): string {
  // Always `local:/...`, never bare `local:`. A canonical identity puts a port
  // after the colon and a path segment after that, so `local:22/a/a` is a real
  // canonical id for a host named `local`. The two can never be equal, but only
  // because a local id's colon is always followed by `/` and a canonical one's
  // never is. Guaranteeing that here, rather than relying on every caller to
  // pass an absolute path, is what makes {@link isLocalRepoId} safe.
  return path.startsWith("/") ? `local:${path}` : `local:/${path}`;
}

/**
 * Whether an identity is path-keyed rather than derived from a remote.
 *
 * Checks `local:/`, not `local:`. The shorter prefix looks like the marker and
 * is not one: a host genuinely named `local` on a non-default port produces
 * `local:22/owner/repo`, which is an ordinary canonical identity.
 */
export function isLocalRepoId(id: string): boolean {
  return id.startsWith("local:/");
}

/**
 * A filesystem-safe directory name for an identity.
 *
 * The hash is not decoration. Folding characters and truncating both lose
 * information, so two different identities can reduce to the same readable
 * stem; the hash of the *full* identity is what keeps the key unique. The stem
 * is there so a human browsing the state directory can tell what they are
 * looking at.
 */
export function repoKey(id: string): string {
  const hash = createHash("sha256").update(id, "utf8").digest("hex").slice(0, 8);
  const stem = id
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_STEM)
    .replace(/-+$/, "");
  return stem.length === 0 ? hash : `${stem}-${hash}`;
}
