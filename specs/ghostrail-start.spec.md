# Spec: keeping ghostrails running (`ghostrail start` / `stop` / `status`)

Source of intent: TJ-1545. Written before the implementation.

## Problem

Running a ghostrail continuously means `ghostrail watch &`, which dies with the
shell, or hand-writing a systemd unit. There is no pid file either: the only pid
on disk is `.factory/lock/owner`, and it exists only while a tick is running, so
there is not even a reliable way to find the process you started.

Now that TJ-1544 records which ghostrails exist, the commands have something to
act on.

## The three commands

**`start`** offers each registered ghostrail, pre-answered from its `watch`
flag, writes the answers back to the registry, then installs and starts a user
service for each one selected and stops the service for each one deselected.

**`stop`** takes ghostrails down without changing `watch`, because "not running
right now" and "should not be running" are different statements and only the
operator gets to make the second one.

**Stopping something that was never started succeeds.** A unit that does not
exist is not a failure to stop: the goal is that the ghostrail is not running,
and it is not. Reporting it as an error makes `stop` on a fresh machine look
broken when it did exactly what was asked.

**`status`** reports each ghostrail: whether a unit is installed, whether it is
running, and what its `watch` flag says. It is the printed form of what TJ-1547
serves.

All three work non-interactively (`--all`, `--name <n>`, or a path), because the
interactive path is useless from a script and unavailable in CI.

## Public surface

```ts
export interface UnitSpec {
  name: string;        // the ghostrail's display name
  path: string;        // absolute repo path
  exec: string;        // absolute path to the ghostrail binary
  interval: string;    // e.g. "5m"
  stopTimeoutSec: number;
}

export function unitName(name: string, path: string): string;
export function renderSystemdUnit(spec: UnitSpec): string;
export function stopTimeoutSeconds(timeoutMs: number): number;
export function parseUnitStates(stdout: string): Map<string, string>;
```

## `unitName`

The systemd unit file name for a ghostrail: `ghostrail-<slug>-<hash>.service`.

**`slug`** is the display name lowercased with every run of characters outside
`[a-z0-9]` collapsed to a single `-`, trimmed of leading and trailing `-`. A
name that slugs to nothing becomes `ghostrail`. Unit names live in a filesystem
and in systemctl arguments, so this is about producing something safe and
readable, not about preserving the name.

**`<hash>`** is the first 8 hex characters of the sha256 of `path`.

The hash is not decoration. `name` is display-only and duplicates are entirely
legal: two repos scaffolded from the same template are both called
`code-local`, which is exactly what this account has today. Keying the unit on
the name alone would give them one unit between them, so starting the second
would silently hijack the first. The identity is the path, so the path is what
disambiguates.

Deterministic: the same name and path always give the same unit name, which is
what lets `stop` and `status` find what `start` wrote.

## `stopTimeoutSeconds`

How long the service manager must wait for a clean stop, from the ghostrail's
`[guardrails].timeout` in milliseconds.

**This is the detail that will bite, so it is derived rather than guessed.**
`watchLoop` checks its abort signal *before* each tick and each sleep, so a
SIGTERM arriving mid-tick does not interrupt the running agent: the tick
finishes first. With a 30 minute agent timeout, a clean stop can take 30
minutes. A service manager that gives up sooner sends SIGKILL to a live agent
run, orphaning its container and leaving the tracker issue claimed by a bot that
no longer exists.

Returns the timeout in seconds plus **300 seconds of headroom**, because the
agent timeout bounds the agent, not the tick: provisioning, the gate, and
publishing all happen outside it. Never returns less than 600. Rounds up, so a
fractional second never truncates into an early kill.

**Total, including for input it should never see.** A negative, `NaN`, or
infinite timeout returns the 600 second floor. The caller reads this from a
validated config so none of those should reach it, but this number is the one
thing standing between a clean stop and a SIGKILL through a live agent run, and
rendering `TimeoutStopSec=NaN` would make systemd reject the entire unit. A
guard is cheaper than that failure.

## `renderSystemdUnit`

A systemd user unit. Deterministic; the same spec always renders identically,
which is what lets an unchanged unit be detected and left alone.

- `Description` names the ghostrail so `systemctl --user list-units` is readable.
- `WorkingDirectory` is the repo path. `watch` resolves its config and its
  `.factory` from the working directory.
- `ExecStart` is the **absolute** `exec` path plus `watch --interval <interval>`.
  A bare `ghostrail` is not on a service manager's PATH, and on an nvm install
  the real path is version-specific.
- `Restart=on-failure` with `RestartSec=30`, so a crash loop backs off instead
  of spinning.
- `TimeoutStopSec` is `stopTimeoutSec`.
- `WantedBy=default.target`, so `enable` means "start at login".

**The layout is fixed**, because this file is meant to be read and diffed by the
person whose machine it runs on. In full, and in this order:

```
[Unit]
Description=ghostrail factory (<name>)
Documentation=https://github.com/timothyjordan/ghostrail

[Service]
Type=simple
WorkingDirectory=<path>
ExecStart="<exec>" watch --interval <interval>
Restart=on-failure
RestartSec=30
TimeoutStopSec=<stopTimeoutSec>

[Install]
WantedBy=default.target
```

Written out rather than described, because "the layout is fixed" is only a
promise anyone can check against if the layout is here to check against.

Values are written as-is, with one exception, because the two directives that
take a path do not read it the same way.

`WorkingDirectory=` is taken verbatim: a unit file is not shell, so a path
containing an **interior** space is legal there and survives unquoted.

`ExecStart=` is **word-split** by systemd into a command and its arguments. An
unquoted exec path containing a space would run the wrong binary with the rest
handed to it as arguments, which is why **the exec path is quoted**, and only
the exec path. Treating both directives the same was the earlier reading here,
and it was wrong: "a unit file is not shell" is true of the value systemd
stores, not of the one line it parses as a command.

**A newline in the display name is flattened to a space.** `Description=` is one
line, so an embedded newline would end the directive and hand everything after
it to systemd as further unit directives. The name comes from the repo's own
`ghostrail.toml`, so this is less a hostile-input defence than a refusal to let a
malformed name quietly mean something other than what it says. Carriage returns
go the same way, and a **run** of them collapses to a single space: a CRLF pair
is one line break, so rendering it as two spaces would be an odd way to say so.

**`stopTimeoutSec` is interpolated as given.** Deciding what a sane timeout is
belongs to `stopTimeoutSeconds`, which callers use; re-validating it here would
put the same rule in two places and let them disagree. This renderer stays a
pure function of its arguments.

**A quote in the exec path is out of scope**, like a path with leading or
trailing whitespace below. The exec path is ghostrail's own resolved install
path rather than anything a user types, quoting covers the case that actually
occurs (a space), and escaping it properly would mean escaping every other value
in the file too.

**Leading and trailing whitespace is a real limitation, not a preserved value.**
systemd trims a directive value, so a repo path ending in a space renders as
`WorkingDirectory=/repo ` and is read back as `/repo`. The bytes are verbatim;
the value systemd acts on is not. Such a path cannot be expressed in this format
at all, and quoting to force it would mean escaping every other value too.

The failure is at least loud: systemd cannot find the trimmed directory and the
unit fails to start, which `start` surfaces as the enable error rather than
appearing to work. Paths with leading or trailing whitespace are out of scope.

## `parseUnitStates`

Parses `systemctl --user show --property=Id --property=ActiveState` output for
several units into a map from unit name to active state.

Tolerates what the real command emits: records separated by blank lines,
properties in any order, unknown extra properties, and a unit that does not
exist (systemd reports it with `ActiveState=inactive` rather than failing).
A record missing an `Id` is skipped rather than fatal: without one there is
nothing to key the state by.

Three details, so nothing here is left to guess:

- **An `Id` with no `ActiveState` becomes `"unknown"`.** The unit exists, and
  saying so beats pretending it does not.
- **A repeated `Id` keeps the last record**, matching how later output from
  systemd would supersede earlier output.
- **The map preserves the order the records appeared in**, so a caller
  iterating it reports units in the order it asked about them.

Never throws.

## Choosing a service manager

Detected, not assumed: systemd when `systemctl --user` answers, launchd when
`launchctl` is present, otherwise neither.

**Neither is not an error, it is a limitation to explain.** The command says
which platform it found, that it cannot install a service there, and prints the
exact `ghostrail watch` command to run by hand instead. A stack trace would be
strictly worse than admitting the gap.

launchd support is **not in this change**. The detection distinguishes "no
service manager" from "a service manager I have not taught this to yet", so a
mac user gets an accurate message rather than a wrong one.

## Never clobber an edited unit

Before writing, compare the existing unit file to what would be written. If it
differs, the unit has been hand-edited: leave it alone, say so, and name the
path so the operator can diff it. Same instinct as `init --update`, and the same
reason: a customization is deliberate until proven otherwise.

## What `start` does not claim

`watch` ticks the fix queue only. `respond` and `triage` still need their own
schedule, and `start` says so rather than letting someone believe a started
ghostrail is fully autonomous.
