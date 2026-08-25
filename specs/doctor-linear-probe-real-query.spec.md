# The Linear probe runs the query that actually matters

Oracle for TJ-1662. Written from the issue and from
specs/doctor-command.spec.md's Linear probe rule (bullet 8), not from
`src/doctor/probes.ts`'s current implementation.

## Problem

`ghostrail doctor`'s Linear probe sent `{ viewer { id } }` — a query that only
proves the API key authenticates. Through the whole TJ-1660 outage, when
`ELIGIBLE_ISSUES_QUERY` was invalid GraphQL and every real tick failed with
`Linear HTTP 400`, doctor kept reporting the Linear check as passing, because
the stand-in query it actually sent had nothing wrong with it. The one command
whose job is to "probe a setup and name the fix" said the setup was fine.

`doctor`'s own help text promises more than a credential check: "it actually
runs `claude -p` in the configured backend and a cheap Linear query, since a
credential being set is not the same as it working." A credential working is
equally not the same as the query working — the gap this issue closes.

## Behavior

- `probeLinearAuth` sends `ELIGIBLE_ISSUES_QUERY` (exported from
  `src/source/linear.ts`, the same document `LinearSource.listEligible` sends
  every tick), not a stand-in. It is scoped with `buildIssueFilter` from the
  same module, using the configured `[source].team`, `[source].project`, and
  `[source].eligible` filter — the real scope a real tick would query — with a
  small constant `first` (cheap and read-only either way).
- It sends the request through `createFetchRequester` (the same requester
  `LinearSource` itself uses), so a failure carries whatever body Linear sent,
  truncated and message-extracted the same way `LinearSource` already does
  (TJ-1661) — not a bare status.
- A response is `unauthorized` when the failure is an HTTP 401, or a GraphQL
  error whose message matches `/auth/i` (an expired or revoked key can surface
  either way).
- Any other failure — transport, HTTP, or GraphQL-level — is `error`, carrying
  the message text (which includes the failure body when Linear sent one).
- A clean response is `ok`.
- Building the real document needs the configured team/project/filter, which
  only exist once `ghostrail.toml` has parsed. So the probe is `not-run` when
  config failed to parse — joining the existing pattern where an unset/blank
  `LINEAR_API_KEY` also makes it `not-run` — rather than sent with an empty or
  fabricated scope. The credential check still takes priority: an unusable key
  is `not-run` before config is even consulted, matching today's order.
- `--quick` still skips the probe outright (`skipped`, not `not-run`),
  unchanged from today.

## Unaffected

- GitHub. `doctor` has no network probe for GitHub today: `credential:github`
  only checks presence/shape of `GH_TOKEN`/`GITHUB_TOKEN`, and the command's
  help text only ever promised `claude -p` and a Linear query. There is no
  "probe passes against a stand-in document" gap to close on the GitHub side,
  because there is no probe sending any document, stand-in or real, to close it
  on.
- `probe:claude-auth` and every other check in `specs/doctor-command.spec.md`.
- The probe never mutates Linear state: no claim, comment, or assignment call,
  just the same read `listEligible` performs every tick.
- `credential:linear`'s own rules (unset/blank detection) are unchanged; this
  issue only changes what runs once that check has not already failed.
