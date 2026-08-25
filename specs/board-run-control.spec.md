# Spec: board run/pause control (TJ-1566)

Source of intent: TJ-1566. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

`ghostrail board` is read-only today: it serves a static page plus a GET-only
API over the run store (`/api/runs`, `/api/runs/:id`, `/api/runs/:id/events`,
`/api/stats`, `/api/artifacts/:hash`). The only way to stop `ghostrail watch`
is to send it SIGINT/SIGTERM on the machine it runs on; the dashboard has no
way to reach it, and no way to show whether it is even running.

A ghostrail, per `SPEC.md`, is one repo configured with one `ghostrail.toml`:
one config, one factory, one `ghostrail watch` process. `ghostrail board` and
`ghostrail watch` are separate OS processes that today only share the
filesystem under `<repo>/.factory` (the run store, and `FileLock`'s tick
lock) — there is no socket or IPC between them.

The request is a checkbox on the board that starts/stops that one ghostrail's
loop in real time, where stopping is graceful: the loop finishes whatever
tick is already in flight, does not start a new one, and then stops doing
factory work until switched back on.

## Behavior

### `ControlState` and the control file (`src/loop/control.ts`)

```ts
export interface ControlState {
  enabled: boolean;
}
export function controlPath(dir: string): string;
export function readControl(dir: string): Promise<ControlState>;
export function writeControl(dir: string, state: ControlState): Promise<void>;
```

- The control file lives at `<dir>/control.json`, where `dir` is the same
  store directory (`<repo>/.factory`) `FileStore` and `FileLock` already use,
  so `board` and `watch` observe it without new configuration.
- `readControl` returns `{ enabled: true }` — running, the same as today's
  behavior — when the file does not exist, is not valid JSON, or parses to
  something whose `enabled` field is not a boolean. A ghostrail that has
  never been touched from the board must behave exactly as it did before this
  file existed.
- `writeControl` creates `dir` if needed and writes `state` as JSON. A
  `writeControl` immediately followed by `readControl` on the same `dir`
  round-trips the `enabled` value exactly.

### `watchLoop` pause support (`src/loop/watch.ts`)

- `WatchOptions` gains an optional `isEnabled?: () => Promise<boolean> |
  boolean`. Omitted, the loop behaves exactly as before (every existing
  `watchLoop` test is unaffected).
- `isEnabled` is checked once per outer-loop iteration, before starting a
  tick. It is never checked in the middle of a tick: a tick already running
  always runs to completion once started, so pausing never interrupts
  in-flight work.
- When `isEnabled()` resolves `false`:
  - The loop does not call `tick()`. No new work starts, and the returned
    tick count does not advance.
  - On the transition from enabled to disabled, the loop logs one info
    message (so the operator sees the pause). It does not log again on every
    subsequent poll while still paused.
  - The loop waits `intervalMs` (the same interval used between ticks, no new
    knob for it) and checks `isEnabled()` again, repeating until it returns
    `true` or `signal` aborts.
- When `isEnabled()` resolves `true` again after being `false`, the loop logs
  one info message on that transition and resumes ticking normally on the
  next iteration.
- `signal.aborted` still stops the loop immediately, whether currently
  paused or mid-interval between ticks, exactly as before this change.
- `maxTicks` only counts calls to `tick()`; polls while paused never count
  toward it.

### `ghostrail watch` wiring (`src/cli/commands.ts`)

- `cmdWatch` passes `isEnabled: () => readControl(<repo>/.factory).then(s =>
  s.enabled)` into `watchLoop`, so any process that writes that file — the
  board, or a hand-edited file — pauses and resumes this `watch` process's
  ticking without a signal.
- No control file present is unaffected: `ghostrail watch` still runs on its
  interval exactly as it does today.
- This is additive: the existing SIGINT/SIGTERM handling that aborts
  `controller.signal` is untouched and still the only way to make the `watch`
  process itself exit.

### Board control route (`src/board/server.ts`)

```
GET  /api/control              -> 200 { enabled: boolean }
POST /api/control  { enabled } -> 200 { enabled: boolean }
```

- `GET` returns the current state via `readControl`, so it defaults to
  `{ enabled: true }` whenever `ghostrail watch` has never written the file.
- `POST` with a JSON body `{ "enabled": boolean }` persists it via
  `writeControl` and responds with the state that was just written.
- `POST` with a body that is not valid JSON, or whose `enabled` is missing or
  not a boolean, responds `400` with an `error` message and writes nothing.
- Every rule that already applies to the existing API routes applies
  unchanged to `/api/control`: a configured token is required on both GET and
  POST, and a non-loopback bind still requires a token (or `--no-token`).
  These are not new checks; the existing per-request token check in `handle`
  runs before the route switch and already covers every route.

### Dashboard checkbox (`src/board/page.ts`)

- The page shows one checkbox next to the heading, labelled with the running
  state of the one ghostrail this board serves (not a list — see
  "Unaffected"). It reflects `GET /api/control` on load and on every 5-second
  refresh, same cadence as the runs table.
- Toggling it `POST`s the new value to `/api/control` immediately; there is
  no separate save step, which is the "real time" requirement in the issue.
  The checkbox reflects the state the response actually persisted (not just
  the click) as soon as that response arrives, rather than waiting for the
  next 5-second poll.
- The checkbox is disabled for the duration of an in-flight toggle request,
  so a second click cannot race the first.
- A failed toggle (network error, non-2xx response) reverts the checkbox to
  its state from before the click.
- **The click's native flip never stands on its own.** Per
  `specs/checkbox-toggle-confirmed-only.spec.md` (TJ-1649), the checkbox is
  reverted to its pre-click value synchronously, before the request starts,
  and reads `indeterminate` for the duration of the request. It is never
  shown the clicked-to value until the server has actually confirmed it.

## Unaffected

- The board's existing routes (`/api/runs`, `/api/runs/:id`,
  `/api/runs/:id/events`, `/api/stats`, `/api/artifacts/:hash`) stay
  read-only; only `/api/control` accepts a write.
- No fleet/multi-repo management is introduced. One `ghostrail board` process
  serves exactly one store directory for one configured ghostrail, matching
  the one-config-one-factory design in `SPEC.md`. The checkbox controls that
  single loop; it is not a list of independently controlled ghostrails.
- Pausing via `/api/control` does not terminate the `ghostrail watch` OS
  process. It stops the process from picking up new work until re-enabled,
  which is the user-visible "shut down" the issue describes (no more runs
  happening); only SIGINT/SIGTERM (unchanged) end the process itself. There
  is no dashboard-triggered spawning of new `watch` processes: "start" from
  the board resumes an already-running, currently-paused loop, it does not
  launch one.
- `auto_merge`, the gate, the agent, the backend, and source adapters are
  untouched.
- `FileLock`'s tick lock is a separate mechanism (mutual exclusion across
  concurrent runs) and is not changed by this feature.
