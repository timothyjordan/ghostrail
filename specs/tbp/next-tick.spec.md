# Spec: a watch loop's cycle state (`src/loop/next-tick.ts`)

Source of intent: TJ-1683 and the "records when its next tick is due" section of
`specs/dashboard-log.spec.md`. Written from those, not from the module body.

## What this is for

The cross-ghostrail dashboard has no live connection to a ghostrail's watch
daemon. It needs to say, from a file alone, where that loop is in its cycle:
when the next tick is due, and whether one is running right now.

This is a display convenience. Nothing in the loop reads any of it back to
decide when to actually tick, and every write is best-effort.

## The file

One JSON object at `<dir>/next-tick.json`, carrying two optional fields, both
epoch milliseconds:

- `nextTickAt`: when the next tick is scheduled. Absent for a ghostrail that
  has never ticked under `watch`, or was last run under plain `ghostrail run`.
- `tickStartedAt`: when the tick that is running right now started. Absent when
  no tick is in flight.

`nextTickAt` in the past does not mean a tick is running, and a present
`tickStartedAt` does not mean `nextTickAt` is absent. The two are independent
facts about the same loop.

## Reading

`readTickState(dir)` returns whichever of the two fields the file actually
carries.

- An absent file, an unreadable one, or one holding text that is not JSON: an
  empty record. Never a throw. A caller asking about a ghostrail that has never
  run must get an answer, not an exception.
- A field is honoured only when it is a finite number. A string, `null`, a
  boolean, `NaN`, and `Infinity` are all treated as absent, because a display
  that renders "next tick in NaNs" is worse than one that says it does not
  know.
- The two fields are read independently: a file carrying one good field and one
  junk field still yields the good one.
- Extra fields the file happens to carry are ignored, not surfaced.
- A field the state does not carry is omitted from the returned record, not
  present-and-undefined. Callers spread this into a JSON response, where an
  explicit `undefined` and an omitted key differ.

`readNextTickAt(dir)` returns just `nextTickAt`, or `undefined`. It exists for
callers that want only that one field and must agree with `readTickState` in
every case above.

## Writing

All four writers create `dir` if it does not exist.

`writeTickState(dir, state)` replaces the file with exactly `state`.

`writeNextTickAt(dir, at)` records `at` as `nextTickAt` and leaves no
`tickStartedAt` behind. This is what the end of a tick calls: the tick that
just ran is over, so finishing a tick and clearing the in-flight marker are one
write, not two.

`markTickStarted(dir, at)` records `at` as `tickStartedAt` while preserving
whatever `nextTickAt` was already in the file. Preserved rather than cleared,
because a reader still wants to know when this tick was originally due; that is
what makes a tick running late visible at all. Called at the top of every tick,
including when the file does not exist yet.

`clearTickStarted(dir)` removes any `tickStartedAt` and preserves `nextTickAt`.
Called once when `watch` starts, which is the one moment it can be certain no
tick of its own is running, so a process killed mid-tick does not leave a
marker set forever.

## Round trips that must hold

- Write a state, read it back, get the same numbers.
- `markTickStarted` then `writeNextTickAt`: no marker remains.
- `markTickStarted` then `clearTickStarted`: no marker remains, and the
  `nextTickAt` that was there before is still there.
- `clearTickStarted` on a file that has no `nextTickAt` and no marker leaves a
  reader seeing an empty record either way. It must not invent a field, and
  must not throw on a missing file.
- `markTickStarted` twice with different timestamps: the second wins.
