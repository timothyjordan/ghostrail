# Spec: the cross-ghostrail dashboard (`ghostrail dashboard`)

Source of intent: TJ-1547. Written before the implementation.

## Problem

`ghostrail board` answers "what is this repo doing", from inside that repo.
Nothing answers "what is this account running", which is the question `start`,
`stop`, and `status` were built around.

The dashboard is the served form of `status`, and it belongs to the same
lifecycle: `start` brings it up alongside the ghostrails, `stop` takes it down,
`status` reports it. It is not a command anyone should have to remember.

`board` and `watch` are untouched. They stay single-repo, run from the repo
directory.

## Shape

The same shape that already works:

| foreground process | wrapped by `start` into |
| ------------------ | ----------------------- |
| `watch` (one repo) | one unit per ghostrail  |
| `dashboard` (all)  | one shared unit         |

`ghostrail dashboard` is the foreground server the unit's `ExecStart` invokes.
People will rarely type it.

## Public surface

```ts
export type DashboardRoute =
  | { kind: "page" }
  | { kind: "ghostrails" }
  | { kind: "watch" }
  | { kind: "notfound" };

export function parseDashboardRoute(pathname: string): DashboardRoute;
export function isCrossOriginWrite(headers: IncomingHttpHeaders): boolean;
export function parseWatchUpdate(body: string): { path: string; watch: boolean } | undefined;
```

## `parseDashboardRoute`

- `/` or `""` is the page.
- `/api/ghostrails` is the listing.
- `/api/watch` is the one write route.
- Anything else is `notfound`, including deeper paths under those prefixes.

Pure, total, never throws. Leading, trailing, and repeated slashes are ignored
the way the board's router already ignores them, so `//api//watch`,
`/api/watch/`, and `api/watch` all resolve the same as `/api/watch`.

**A path of nothing but slashes is the page.** `//` and `///` mean the root by
every reading, and once repeated slashes are ignored there is nothing left to
distinguish them from `/`. Serving the page beats a 404 for something a proxy
or a hand-written link produces routinely.

## `isCrossOriginWrite`

True when a request looks like it came from another origin, which the write
route refuses.

This is **not** the token decision, which TJ-1554 owns. It is hygiene for a
mutating route: a plain HTML form on any website can POST to `127.0.0.1:5051`
cross-origin, so without this, any page the operator visits could flip their
watch flags. There is no token in the way by default, because the inherited
board behaviour requires one only for a non-loopback bind.

A request is rejected when **either**:

- `Sec-Fetch-Site` is present and is not `same-origin` (browsers send this
  unconditionally and scripts cannot forge it), or
- the `Content-Type` is a form type: `application/x-www-form-urlencoded`,
  `multipart/form-data`, or `text/plain`. Those are exactly the three a form can
  send without a CORS preflight, so requiring anything else forces a preflight
  that a cross-origin form cannot satisfy.

A request with neither header, such as `curl` with a JSON content type, is
allowed. Locking that out would be a token's job, not this one's, and would
break scripting for no security gain: anything that can set arbitrary headers
can also read the token.

Header lookups are case-insensitive, since Node lowercases them but a
hand-built object in a test may not.

**Every value of a repeated header counts, not the first.** Node hands back an
array when a header appears more than once, and a guard reading only `value[0]`
could be walked past by sending the innocent spelling first. For a check whose
whole job is refusing a request, the safe reading is "any value looks like an
attack": any `Sec-Fetch-Site` that is not `same-origin` rejects, and any
`Content-Type` that is a form type rejects.

The two signals are deliberately asymmetric, which is worth stating so it does
not read as an oversight. `Sec-Fetch-Site` is checked on **presence**: a value
that is present and not `same-origin` rejects, so an empty one rejects too.
`Content-Type` is checked on **value**: only the three named types reject, so an
empty or absent one is allowed. That follows from what each header means. A
browser always sends the first, so anything odd there is suspicious; the second
is routinely absent on a legitimate request.

## `parseWatchUpdate`

Parses the write body: JSON with a string `path` and a boolean `watch`.

Returns `undefined` for anything else, which the route answers with 400:
unparseable JSON, a non-object, a missing or non-string `path`, a missing or
non-boolean `watch`. An empty `path` is rejected too, since it can never match a
registered ghostrail and accepting it would only produce a confusing 404.

**Unknown keys are ignored and the body still parses**, and they do not survive
into the result. Same forward compatibility the registry uses: a later dashboard
that sends an extra field must not make an older server reject the write.
Rejection is for a field that is present and wrong, not one that is unfamiliar.

Never throws. Deterministic.

## The write route

`POST /api/watch` sets one ghostrail's `watch` flag, and does nothing else.

- It never starts or stops anything. `start` and the units act on the flag. The
  worst a compromised dashboard can do is change which ghostrails come up next
  time, not spend money.
- The `path` must match a **registered** ghostrail exactly. An unknown path is
  404, not an invitation to add one: registration is `init`'s job, and a write
  route that can register arbitrary filesystem paths is a much larger surface
  than this one wants to be.
- Every other entry in the registry is left exactly as it was, in the order it
  was in.

## What the page shows

Every registered ghostrail: name, path, the `watch` flag as a checkbox, health,
live unit state, and its most recent runs.

**The checkbox is desired state and must read that way.** A ticked box beside an
inactive unit means "will start", not "running". Showing them as one thing would
be a lie the operator acts on. Unit state sits beside the checkbox, not inside
it.

**The checkbox never shows a click the server has not confirmed.** Per
`specs/checkbox-toggle-confirmed-only.spec.md` (TJ-1649), toggling the watch
checkbox reverts the browser's native flip immediately, disables the box, and
marks it `indeterminate` for the duration of the write; it only shows the new
value once the write is confirmed, and reverts to the old value on failure.

A ghostrail whose path has gone away, or that has no `.factory` yet, renders as
itself with its health noted. It is still a ghostrail; it just has nothing to
report.

## Starting and stopping it

`start` brings the dashboard up by default and `--no-dashboard` skips it. Seeing
what the factory is doing is the point of running one.

Its unit has no `WorkingDirectory` tied to any repo, because it serves all of
them and reads the registry from the global config dir. Its `TimeoutStopSec` is
short: unlike a ghostrail, an HTTP server has no in-flight tick to protect.

`stop` takes it down with the ghostrails. `status` lists it alongside them, so
"what is running" has one answer rather than two.
