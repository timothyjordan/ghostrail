# Linear queries are valid, and their failures say why

Oracle for TJ-1660 and TJ-1661. Written from the issues and from Linear's
published schema, not from the code that implements them.

## The problem

`ELIGIBLE_ISSUES_QUERY` asked `Issue.inverseRelations` for a `filter` argument.
Linear's schema gives that connection paging arguments only (`before`, `after`,
`first`, `last`, `includeArchived`, `orderBy`) and no filter, so the whole
document failed validation. Every watch tick returned HTTP 400 before it looked
at the queue. Shipped in 0.16.0, still broken in 0.17.0.

Two separate things let it survive: the query was never checked against a real
schema, and the error that came back was reduced to `Linear HTTP 400` with the
server's explanation thrown away.

## What must be true

### Documents

- Every GraphQL document the Linear source sends is valid against Linear's
  schema. Not "looks right", not "the fake requester accepted it": valid
  against the schema Linear actually publishes.
- Each document is reachable from one exported place, so a check covers all of
  them rather than whichever ones a test remembered.
- Each document declares exactly one operation, named the same as the key it is
  filed under.

### Blockers

- A blocker is the other side of a **`blocks`** relation, and only that. The
  server returns every inverse relation regardless of type, so the selection
  happens after the response.
- A relation of any other type (`related`, `duplicate`, or a type Linear adds
  later) is not a blocker and must not delay an item.
- A relation node that does not say what type it is, is not a blocker. Absence
  is not evidence: treating an untyped node as blocking would stall an item
  behind a merely related issue, and stalling is the failure that is invisible.
- Everything else about blockers is unchanged from
  `specs/epic-dependencies.spec.md`: `completed` and `canceled` are done, in
  scope means the blocker or its parent carries every required label, and an
  incomplete out-of-scope blocker still hands the item to a human.

### Failures

- When Linear answers with a non-ok status, the thrown error carries both the
  status and what the server said. The status alone does not distinguish a bad
  key from a malformed query, and that distinction is the whole diagnosis.
- The body is truncated, so an HTML error page cannot flood a log that repeats
  every five minutes.
- A body that cannot be read is not an error in itself. The status still gets
  reported rather than being lost behind a failure to read the explanation.
- A successful response is unaffected: GraphQL-level `errors` in a 200 response
  are still raised, and `data` is still returned.
