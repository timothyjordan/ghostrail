# Spec: board port fallback + per-command help (TJ-1507)

Source of intent: TJ-1507. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

`ghostrail board` defaulted to port 4369, which is the IANA-registered port for
EPMD, the Erlang Port Mapper Daemon. Anyone running RabbitMQ, CouchDB, or Elixir
tooling already holds it, so the board fails with `EADDRINUSE` on a machine that
did nothing wrong. A `--port` flag existed but appeared nowhere in the help, so
the failure looked unfixable.

Separately, the top-level help lists every option of every command, which grows
without bound as commands are added and buries the command list a reader
actually wants first.

## Part 1: the board port

### Public surface

```ts
export const DEFAULT_BOARD_PORT = 5050;
export const PORT_FALLBACK_ATTEMPTS = 20;

export function portCandidates(start: number, attempts: number): number[];
export function isValidPort(value: number): boolean;

export interface BoardFlags {
  repo: string;
  port: number;
  bind: string;
  token?: string;
  /** True when --port/-p named the port, rather than it coming from the default. */
  portExplicit: boolean;
}
```

### `DEFAULT_BOARD_PORT`

5050. Any replacement must not be a port assigned to a common service, which is
the entire reason 4369 was wrong.

### `portCandidates`

The ports to try, in order.

- Returns `attempts` entries, starting at `start` and incrementing by one:
  `portCandidates(5050, 3)` is `[5050, 5051, 5052]`.
- Stops early at the top of the port range: no entry exceeds 65535, so a `start`
  near the ceiling yields a shorter list rather than invalid ports.
- `attempts` of zero or less yields an empty array.
- A `start` above 65535 yields an empty array.
- Pure, and the returned array is fresh on every call.
- `start` is assumed already valid (see `isValidPort`); the function does not
  clamp a negative or fractional start, because the only caller validates first.

### `isValidPort`

- True for a whole number in 1 through 65535 inclusive, false otherwise.
- False for a fractional number, for `NaN` and the infinities, and for anything
  outside the range. `--port 0`, `--port -5`, `--port 99999`, and
  `--port 5050.7` are all rejected rather than reaching `listen`, where they
  would fail with an obscure socket error instead of a message about the flag.
- A rejected `--port` value leaves the default in place, matching how the repo's
  other flag parsers treat an unusable value. Unlike those, the board **says so
  on stderr**, because a user who typed a port meant it, and silently serving
  somewhere else is the kind of quiet surprise this whole issue is about. The
  board still starts; only the value is ignored.

### Binding behavior

- The board tries each candidate in order and binds the first that is free.
- **Only a non-explicit port falls back.** When `--port`/`-p` named the port,
  a busy port is an error, not an invitation to move: a named port is usually
  named because something else (a bookmark, a proxy, a firewall rule) depends on
  it, and silently binding a different one would break that quietly. The error
  names the port and says the port is in use.
- When it does fall back, the reported URL is the port it actually bound, and it
  says the default was busy, so the user is never told to visit a dead URL.
- If every candidate is busy, it fails with an error naming the range tried.
- Errors other than "address in use" are not retried. A permission error on a
  privileged port must surface immediately rather than after 20 identical
  failures.

## Part 1b: binding off loopback (TJ-1509)

`createBoardServer` refuses a non-loopback bind with no token, because the board
exposes run history, issue titles, branch names, and gate output. That default
stands. `--no-token` is the explicit opt-out for a trusted private network.

- **Opt-in only.** With neither a token nor `--no-token`, a non-loopback bind
  still throws, and the message names `--no-token` so the way out is findable.
- **`allowNoToken` permits it.** With it set, a non-loopback bind with no token
  constructs successfully and enforces no authentication.
- **A token wins over `--no-token`.** Given both, the server is built with the
  token and requests must present it. A contradictory command line resolves to
  the safer reading, which is also the likelier intent.
- **Warn when it applies.** Serving unauthenticated off loopback prints a
  warning naming the bind address and what is exposed. It is a warning, not an
  error: the command proceeds.
- **Loopback is unaffected.** `--no-token` on a loopback bind changes nothing
  and prints no warning, since loopback never required a token. It is a no-op,
  never an error.
- **An empty or whitespace-only token is no token.** `token: ""` must not
  satisfy the guard. Accepting it would be the worst outcome available: it
  passes the non-loopback check, and then every request presents an empty token
  and matches, so the board serves the world while appearing authenticated. An
  empty `GHOSTRAIL_BOARD_TOKEN` left in a shell profile reaches exactly this.
  Such a token is treated as absent for both the guard and request checking, so
  a non-loopback bind with `token: ""` and no `allowNoToken` throws.

## Part 2: help

### Public surface

```ts
export interface CommandHelp {
  name: string;
  summary: string;              // one line, for the command list
  detail: string;               // a paragraph, for the topic page
  usage: string;
  options: string[];            // rendered option lines, may be empty
}

export const COMMANDS: readonly CommandHelp[];

export function renderHelp(): string;
export function renderCommandHelp(name: string): string | undefined;
```

### `COMMANDS`

- One entry per top-level command the CLI dispatches, and no entries for
  commands that do not exist. The command list a user sees and the topics they
  can ask about are the same set, so neither can drift from the other.
- Every `name` is non-empty and unique.
- Every `summary` is a single line (no newline), because it renders in a
  column-aligned list.
- Every `detail` is non-empty.

### `renderHelp`

The overview, shown for `ghostrail` with no arguments and for `ghostrail help`.

- Contains the version line, a usage line, and one line per entry in `COMMANDS`
  showing its name and summary.
- **Contains no per-command option lines.** This is the change: options belong
  to the topic pages now. A reader gets the map first.
- Tells the reader how to get more, naming the `ghostrail help <command>` form.
- Ends without a trailing newline; the caller adds one.

### `renderCommandHelp`

The topic page for one command.

- For a name in `COMMANDS`, returns text containing that command's detail, its
  usage line, and each of its option lines.
- A command with no options omits the options section rather than printing an
  empty heading.
- Returns `undefined` for a name that is not in `COMMANDS`, including the empty
  string. The caller decides how to report that; this function does not throw.
- Lookup is exact. `ghostrail help Watch` is not `watch`, since every command
  name is lowercase and guessing at case would mask a typo.

### Command behavior

- `ghostrail help <command>` prints the topic page and exits 0.
- `ghostrail help <unknown>` prints an error naming what was asked for, then the
  overview, and exits 1. The same shape the CLI already uses for an unknown
  command.
- `ghostrail <command> --help` and `-h` print the same topic page and exit 0,
  **without running the command**. This matters most for the commands that act
  on real tracker items: typing `ghostrail watch --help` must never start a
  tick.
