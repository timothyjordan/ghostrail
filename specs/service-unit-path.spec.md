# Spec: a generated service unit carries a usable PATH

Source of intent: TJ-1563, and the TJ-1516 failure that prompted it. Written
before the code.

## Problem

A ghostrail running under its generated systemd user unit could not find the
tools it spawns. The `ghostrail` watcher claimed TJ-1516, failed with
`claude exited 127: spawn claude ENOENT`, and rolled the issue back to Todo.

`renderSystemdUnit` wrote no `Environment=PATH=`, so the service inherited
systemd's user-manager PATH (`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:...`).
`claude` lives in `~/.local/bin` and node, pnpm, and ghostrail itself live in an
nvm bin dir. None of those are on that PATH. The agent is spawned as a bare
`claude`, and `spawnCollect` passes `process.env` straight down, so the lookup
fails and the run is over before it starts. The gate commands would have failed
the same way one step later.

The unit already dodges this for one binary: `ExecStart` is written absolute
precisely because "a bare `ghostrail` is not on a service manager's PATH". The
same reasoning was never applied to the processes ghostrail goes on to spawn.

## Public surface

```ts
export function servicePath(inherited: string | undefined, exec: string): string;

export interface UnitSpec {
  name: string;
  path: string;
  exec: string;
  interval: string;
  stopTimeoutSec: number;
  /** PATH the service runs with. See servicePath. */
  searchPath: string;
}

export function renderSystemdUnit(spec: UnitSpec): string;
```

## `servicePath`

Builds the PATH a generated unit runs with, from the PATH of the shell that ran
`ghostrail start` plus the location of the ghostrail binary.

The captured shell PATH is the oracle on purpose. It is the environment in which
the operator has already proven `ghostrail run` works, and it covers tools this
code has never heard of: a gate command is arbitrary, so enumerating known tools
(`claude`, `node`, `pnpm`) would fix today's failure and leave `cargo` or `make`
broken in the same way.

Entries are colon-separated, and order is preserved. Beyond that:

- **The directory of `exec` comes first** when `exec` is absolute and its
  directory is not already in the list. On an nvm install that directory holds
  node and ghostrail, and it is the one entry that is certainly needed: the unit
  is running that exact binary.
- **Relative and empty entries are dropped.** An empty entry means the working
  directory to a PATH lookup, and the service's working directory is a repo a
  coding agent is actively writing to. A service that prefers a binary an agent
  just wrote over the real one is a worse failure than the one being fixed.
- **Entries containing a quote, a backslash, a newline, or a carriage return are
  dropped.** The value is written quoted, and those are exactly the characters
  that would end the quoting early or escape the next one. Dropping beats
  half-escaping, matching how a dashboard token containing them is refused
  rather than mangled.
- **Duplicates are dropped**, keeping the first occurrence.
- **The result is never empty.** When nothing survives (no PATH inherited, or
  every entry dropped), it is `/usr/local/bin:/usr/bin:/bin`. A unit with
  `Environment=PATH=""` would be strictly worse than the bug being fixed, since
  it would lose even the manager's default.

An `undefined` inherited PATH is the no-entries case, not an error. It is what a
stripped environment hands you, and the fallback is the honest answer.

## `renderSystemdUnit`

Writes `Environment=PATH="<searchPath>"` in the `[Service]` section, with `%`
doubled to `%%`.

- **Quoted**, because `Environment=` splits its argument on whitespace into
  separate assignments. An unquoted PATH entry containing a space would become a
  second, malformed assignment.
- **`%` doubled**, because systemd expands specifiers (`%h`, `%i`, and friends)
  in `Environment=` values. An unescaped `%h` in a directory name would be
  silently rewritten to the home directory.

The directive appears once. Everything else about the unit is unchanged: the
same description, working directory, absolute quoted `ExecStart`, restart
policy, and stop timeout, in the same order, so the output stays deterministic
and an unchanged unit is still recognized as unchanged.

## What this does not do

The captured PATH is a snapshot. An nvm version bump moves the node bin dir and
the unit keeps pointing at the old one until `ghostrail start` runs again. That
is the same tradeoff the absolute `ExecStart` already makes, and the same
command fixes both.

The dashboard unit is untouched. It serves HTTP and reads the registry; it
spawns nothing, so it needs no tool search path.
