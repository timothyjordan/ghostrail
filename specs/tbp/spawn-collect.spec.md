# Spec: how a spawned command's ending is reported (`src/backend/proc.ts`)

Source of intent: TJ-1700. Written from that issue, not from the module body.

## What this is for

Every backend runs its commands through `spawnCollect`, including the agent
itself. The caller decides what happened to a run from the result this returns,
so the result has to distinguish the ways a command can end. It did not
distinguish a signal death from a clean exit, and because
`claude --output-format json` buffers its whole envelope to the end, a killed
agent looked exactly like one that exited quietly having printed nothing. The
engine then parked the item on a human as a deliberate "no change" instead of
retrying it.

# spawnCollect
> Spawn a command, collect its output, and resolve a result describing how it ended. Never rejects.

## Acceptance criteria
- A command that exits cleanly resolves with that exit code and the output it wrote. A command that exits 0 resolves with exitCode 0.
- A command that exits with a non-zero status resolves with that exact status.
- A command killed by a signal must NOT be reported as a clean exit. It resolves with a non-zero exit code, and names the signal that killed it in a `signal` field.
- The exit code reported for a signal death follows the shell convention of 128 plus the signal's number, so a SIGKILL reports 137 and a SIGTERM reports 143. This matches what `docker exec` and a shell already report for the same event.
- A signal death usually leaves both output streams empty, so the result's stderr must carry a line naming the signal. A caller reading stderr for a reason must not find it empty.
- A command that exceeds `timeoutMs` resolves with `timedOut: true` and exit code 124. A timeout is the function's own kill and is reported as a timeout, not as a signal death: `signal` is absent for it.
- `signal` is absent for every ending that is not a signal death, including a clean exit, a non-zero exit, and a timeout.

## Must
- Resolve rather than reject in every case, including a command that does not exist.
- Report a command that could not be spawned at all as a non-zero exit with the error text on stderr.
- Collect output written to stdout and stderr separately.

## Must not
- Report a signal death as exit code 0.
- Set `timedOut` for a command that ended on its own, whether cleanly, with a non-zero status, or by a signal from elsewhere.
