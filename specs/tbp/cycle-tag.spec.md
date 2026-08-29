# Spec: a recurring item's cycle tag (`src/loop/recurrence.ts`)

Source of intent: TJ-1689 and the "A branch per cycle" section of
`specs/recurring-issues.spec.md`. Written from those, not from the module body.

## What this is for

A recurring item needs one branch per cycle, and cycles need names. The "next
eligible" timestamp already recorded on the item is what makes a cycle due, so
it is also what names it. The tag has to survive being pasted into a git branch
name, and two adjacent cycles must never collide.

# cycleTag
> The branch tag naming the cycle a recurring item is in, derived from the "next eligible" timestamp that made the item due.

## Acceptance criteria
- Formats the given Date as `YYYYMMDD-HHMM`, read in UTC.
- Is stable: the same instant always produces the same tag, so every attempt at one cycle builds the same branch name.
- Two instants an hour or more apart always produce different tags. The shortest recurrence interval the feature accepts is one hour, so minute resolution is enough to keep two cycles apart.
- Reads the date in UTC, so the tag does not shift with the host machine's timezone.

## Must
- Return exactly 13 characters: eight digits, a hyphen, then four digits.
- Use only characters that are legal in a git branch name.

## Must not
- Include seconds, milliseconds, colons, or the ISO 8601 "T" and "Z" markers.
