# Spec: unit provenance, and binding the dashboard somewhere reachable

Source of intent: TJ-1557 and TJ-1556, both written before this code.

## Problem

Reported as "the dashboard is not reachable from another machine". The unit
`start` writes hardcoded `--bind 127.0.0.1`, so that was true and by design.

Two things found while fixing it were not by design:

- `createDashboardServer` never inherited the board's refusal to bind a
  non-loopback address without a token, so the **writable** surface allowed what
  the **read-only** one refuses.
- `installUnit` decided a unit was hand-edited by comparing it to what would be
  written now, so passing a different flag looked identical to a human edit.

The second blocks the first: making the bind configurable means every such
change lands in the hand-edited branch.

## Public surface

```ts
export function stampUnit(body: string): string;
export function isGeneratedUnit(contents: string): boolean;
export function renderDashboardUnit(
  exec: string, port: number, bind: string, token?: string,
): string;
```

## `stampUnit`

Prefixes a unit body with `# ghostrail:generated <sha256 of the body>` and a
newline. The marker is the first line and is **excluded from its own hash**,
which is what makes the hash checkable.

The hash is sha256 of the body's UTF-8 bytes, lowercase hex, 64 characters, the
same convention `hashContent` already uses for template provenance. Stated here
rather than left to the reader: one provenance hash in a codebase is a
convention, two are a coincidence someone has to go and check.

Deterministic: the same body always stamps identically, which is what lets an
unchanged unit be recognized rather than rewritten.

## `isGeneratedUnit`

True when the contents still match the marker stamped into them: the first line
begins with the prefix, carries a non-empty hash, and that hash equals the
sha256 of everything after the first newline.

**False for a unit with no marker**, which includes every unit written before
this existed, and false for a marker that no longer matches its body. Both mean
a human may have been here.

That direction is deliberate. Guessing "probably ours" would silently overwrite
someone's edit; guessing "probably theirs" costs them one clear message naming
a file they can look at and delete. The second mistake is cheap and the first is
not.

Whitespace around the hash is tolerated, so a marker line that picked up a
trailing carriage return still matches. The hash itself is compared exactly.

**Contents with no newline at all are false**, whatever the first line says. The
body is defined as everything after the first newline, so with no newline there
is no body to have been stamped, rather than an empty one. `stampUnit` always
writes that newline, so this shape never comes from ghostrail in the first place.

Never throws. Total: any string is a valid input, including an empty one, one
with no newline, and one whose first line is a different comment.

## Installing a unit

Three outcomes, not two:

- **written**: no file, or the file carries a valid marker. The second case is
  the one that matters: ghostrail wrote it and nobody has touched it, so
  replacing it destroys nothing *even though the content differs*. That is
  exactly `start --interval 10m` after a default `start`.
- **unchanged**: the file is byte-identical to what would be written.
- **hand-edited**: the file exists and carries no valid marker. Nothing is
  written, and the caller names the path.

Both unit writers share this path. The per-ghostrail unit and the dashboard unit
diverging is how the auth gap happened, and there is no reason for two.

## `renderDashboardUnit`

Adds an optional token.

**The token is passed by environment, never as an `ExecStart` argument.**
`ExecStart` is visible in `systemctl cat` and in `ps` to every user on the
machine, and a token either of those reveals is not a token. It goes in
`Environment=`, which `systemctl show` still exposes to the owning user but which
does not leak into the process table.

Read that as a promise about arguments, not about characters. "The token never
appears anywhere on the ExecStart line" would be a stronger and different claim,
and a false one: a one-character token can occur inside an install path by
coincidence.

Omitting the token omits the line entirely, rather than writing an empty one: an
empty `GHOSTRAIL_BOARD_TOKEN` is exactly the blank-token case that made the
dashboard accept everyone.

**A blank token counts as omitted**, whitespace included, matching the board's
normalization. The CLI normalizes before calling, so this is defence in depth
rather than the only guard, but the promise is made on this surface and a direct
caller is entitled to rely on it.

**Both the exec path and the token value are quoted**, and for different
reasons. systemd word-splits `ExecStart`, so an unquoted path containing a space
would run the wrong binary with the rest as arguments; this line is not taken
verbatim the way `WorkingDirectory` is. The `Environment=` value is quoted so a
token containing a space survives, written as `NAME="value"`. systemd accepts
quoting the whole assignment too, and means the same thing by it; this form was
chosen because it puts the quotes around the part that needs them.

Quoting only goes so far, so the CLI **refuses a token containing a quote, a
backslash, or a newline** rather than half-escaping it here. A token is an
opaque secret its owner chooses, and requiring it to be writable without
escaping is a smaller cost than a unit file that silently means something else.

**A non-blank token is written faithfully, not trimmed**, including any leading
or trailing whitespace. That follows from `normalizeToken`, which drops a blank
token but returns a non-blank one exactly as given, and from the board, which
compares the presented token against those same bytes. Trimming here would mean
writing a unit whose token no longer matches the one the operator set. Preserving
surrounding whitespace is most of the reason the value is quoted at all.

**A quote in the exec path is out of scope**, the same way a path with leading
or trailing whitespace is out of scope for the ghostrail unit. The exec path is
ghostrail's own resolved install path rather than anything a user types, quoting
it covers the case that actually occurs (a space), and escaping it properly would
mean escaping every other value in the file too.

**This renderer knows nothing about loopback.** It writes `--no-token` whenever
`allowNoToken` is set and no usable token was given, full stop. Deciding that a
loopback unit should never carry the flag belongs to `start`, which is the layer
that knows what the bind is; see below. Splitting it that way keeps the renderer
a pure function of its arguments.

**The layout is fixed**, as it is for the ghostrail unit, and written out here
for the same reason: a fixed layout is only a promise if it is here to check
against. The `Environment=` line is present only when there is a usable token,
and `--no-token` only when `allowNoToken` is set and there is not.

```
[Unit]
Description=ghostrail dashboard (all ghostrails)
Documentation=https://github.com/timothyjordan/ghostrail

[Service]
Type=simple
Environment=GHOSTRAIL_BOARD_TOKEN="<token>"
ExecStart="<exec>" dashboard --port <port> --bind <bind>
Restart=on-failure
RestartSec=10
TimeoutStopSec=30

[Install]
WantedBy=default.target
```

There is no `WorkingDirectory`: it serves every ghostrail and reads the registry
from the global config dir, so there is no one repo to sit in. `TimeoutStopSec`
is short because, unlike a ghostrail, an HTTP server has no in-flight tick to
protect.

## Binding the dashboard from `start`

`--dashboard-bind`, `--dashboard-port`, and `--dashboard-token`, defaulting to
`127.0.0.1` and `5051`.

**A non-loopback bind without a usable token is refused before anything is
written.** The server refuses the same combination, so writing the unit anyway
would produce a service that crash-loops on startup and an operator reading
`journalctl` to find out why. One clear sentence at the point of the mistake is
better than a correct failure somewhere else.

"Usable" means after the board's normalization: whitespace is not a token. A
token may also come from `GHOSTRAIL_BOARD_TOKEN` in the environment, which is
how someone avoids putting it in shell history.

The port is validated as a whole number in 1 to 65535, and an invalid one leaves
the default in place rather than writing a unit that cannot bind.

## Opting out: `--dashboard-no-token`

`ghostrail dashboard` already takes `--no-token`, and the refusal above names it,
so `start` has to offer the same way out. Without it the error tells you to do
something the command cannot do.

- **A token wins**, whatever the order, matching how `dashboard` and `board`
  already resolve the same contradiction. Given a command line that says both,
  serve the authenticated reading.
- **The unit only carries `--no-token` for a non-loopback bind.** On loopback the
  flag changes nothing today, so writing it would be noise that reads like a
  security decision. It would also sit there waiting for someone to hand-edit
  the bind, at which point it silently means "serve this to the network
  unauthenticated".
- **Opting out warns, every time.** The unit outlives the command, and nothing
  later in its life says the dashboard is open. One line at the moment of the
  choice is the only place to say it.
