# Spec: a toggled checkbox never shows a value the server has not confirmed (TJ-1649)

Source of intent: TJ-1649. Written before the implementation, from the issue
and the current behavior of `src/board/page.ts` and `src/dashboard/page.ts`,
not from the fix. Amends the checkbox behavior described in
`specs/board-run-control.spec.md` ("Dashboard checkbox") and fills in what
`specs/cross-ghostrail-dashboard.spec.md` never specified for the watch
checkbox's in-flight behavior.

## Problem

The board's run/pause checkbox (`#running` in `src/board/page.ts`) and the
dashboard's per-ghostrail watch checkbox (`src/dashboard/page.ts`) both let the
browser's native checkbox flip stand as soon as the user clicks it, before the
write it represents has been confirmed by the server. The revert only happens
in the `catch` block, once the request fails.

Between the click and the response, the box reads a value nothing has set and
may never set. Measured against a board with no run/pause control (a 503 on
every `POST /api/control`), the box read the clicked-to value for roughly
105ms before reverting. That window is not bounded by anything: a slow link, a
proxy, or a request that hangs until it times out all stretch it, and the
board's own 5-second poll cannot rescue it because the board suppresses poll
updates to the checkbox while a toggle is outstanding (`toggling`), which is
correct on its own terms and means the wrong value persists for exactly as
long as the request does.

The board's checkbox is `disabled` for the duration of the request, so nobody
can act on the false value, but it is still shown. The dashboard's checkbox is
not even disabled.

## Behavior

Applies to both `#running` in `src/board/page.ts` and the per-row watch
checkbox in `src/dashboard/page.ts`, since they are the same interaction
pattern and TJ-1642 established that the two pages should not word one idea
two different ways.

For the checkbox's `change` handler:

- The value the user just set (`checked` as the native flip left it) is read
  and captured once, at the top of the handler, before any other change to
  the element. Call it `wanted`; its opposite is `before`, the value the
  checkbox held immediately prior to the click.
- Before the network request starts, `checked` is set back to `before`. The
  native flip is undone synchronously in the same handler invocation that
  observed it, not in a later microtask or in the `catch` block. A test
  reading `checked` between the `change` event and the request settling must
  never observe `wanted`.
- The checkbox is `disabled` for the duration of the request, so a second
  interaction cannot start a second write while one is outstanding. (The
  board already disables during the flight; the dashboard's watch checkbox
  gains this too — it had none before.)
- The checkbox's `indeterminate` property is `true` for the duration of the
  request. This is the pending affordance: with the optimistic flip gone, the
  box would otherwise look identical to its pre-click, settled state, giving
  no sign a click was registered. `indeterminate` paints natively as neither
  checked nor unchecked, so a pending toggle reads as pending, not as done or
  as ignored.
- On a response the caller treats as success (2xx for the board; 2xx for the
  dashboard, whose body is also checked for a well-formed payload), `checked`
  is set to the value the server actually persisted (from the response body),
  and `indeterminate` and `disabled` are cleared.
- On a response the caller treats as failure (network error, non-2xx), the
  checkbox is left at (or explicitly reset to) `before`, `indeterminate` is
  cleared, and `disabled` is cleared. The dashboard's existing failure `alert`
  is unaffected.
- The settled outcome in both the success and failure case is unchanged from
  before this fix: success lands on the server's value, failure lands back on
  the pre-click value. Only the interval between click and settlement
  changes — from "shows the clicked value, disabled" to "shows the prior
  value, indeterminate, disabled."

## Unaffected

- What the checkbox shows once a request settles: unchanged. This spec is
  about the window between the click and settlement, not the endpoints.
- The board's suppression of poll-driven checkbox updates while a toggle is
  outstanding (`toggling`) is untouched.
- The dashboard's full-list `render()` on a successful watch write is
  untouched; it already reflects confirmed server state once it runs.
- The dashboard's `alert` on a failed watch write is untouched.
- No change to `/api/control` or `/api/watch` themselves, or to any other
  route.
