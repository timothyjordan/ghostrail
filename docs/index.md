# Ghostrail

Open source software factory for coding agents. Config-driven loops, pluggable
isolation backends, and a human merge gate.

A repo becomes a factory by dropping in one config file (`ghostrail.toml`) and one
prompt. Ghostrail finds eligible work in your tracker, isolates it, runs a
sandboxed coding agent that only writes files, gates the result against a mirror
of your CI, and opens a pull request. It never merges.

## Quickstart

```bash
npm i -g ghostrail
ghostrail init code     # or: content
ghostrail run                      # one tick: claim, isolate, run, gate, open PRs
ghostrail board                    # watch runs at http://127.0.0.1:5050/
```

`init` records what it scaffolded in `ghostrail.template.json`. Commit it, and a
later `ghostrail init code --diff` can tell a file you edited apart from
one the template changed, then print the diff command for anything worth a look.

## How it works

A tick discovers eligible tracker items and, for each (up to a guardrail), claims
it, provisions an isolated workspace, runs the agent, gates a successful change,
and routes the outcome to a PR (done), back to a human (blocked/noop), or a
reset (failed). A repeatedly failing item is retried on a widening backoff
rather than every tick, and after `[guardrails].max_failures` (or
`max_transient_failures`, counted separately for provisioning errors and
timeouts) it stops being claimed at all and is handed to a human instead. A
blocked item's question, and any reply left on the issue, are handed to the
agent the next time a human reassigns it to the factory, so asking for input
never requires an interactive session. Items run one at a time by default; set
`[guardrails].concurrency`
to process several per tick. Above 1, `local-worktree` runs share your tool
caches and the machine, while a container backend gives each run its own
filesystem; `run` and `start` say which applies to your config. `ghostrail watch` runs the fix queue on its `--interval` and, when their sections are configured, the respond and triage passes on theirs (`[respond].every`, default 5m; `[triage].every`, default 30m; either can be `"off"`). One pass at a time per tick, since they share the global lock. `ghostrail start` installs a service that runs `watch`, so it covers all three. `ghostrail respond` folds new human
comments, from the PR and from its tracker issue, back into the branch. A
comment containing the phrase "resolve conflicts and merge" is the one
exception to the human merge gate: it tells `respond` to resolve that PR's
conflicts with the base branch and merge it, scoped to the PR a human named at
the moment they asked. Several such comments across different PRs are
pipelined one at a time, however high `[guardrails].concurrency` is set, so
two of them never race the same base branch. `[output].auto_merge` is
unrelated and stays off by default. A respond pass continues the run row the item already has, so a PR that has been through several rounds of review reads as one item whose state moved rather than a stack of unrelated runs, with the item's total agent spend on it. Respond ignores its own comments (they
carry a hidden marker) and any author on `[respond].ignore_authors`, which
starts with the source kind's own bot: a `linear` source ignores `linear`,
whose linkback comment on every factory PR is a copy of the issue description
rather than feedback to act on.
Everything runs under a single global lock.

`ghostrail run` does one tick and exits (pair it with cron for scheduling), while
`ghostrail watch --interval 5m` runs ticks on a loop until interrupted, the
built-in alternative to cron. `ghostrail triage` is a separate stage that
decomposes large issues into ordered sub-issues (the agent writes a plan;
ghostrail creates the sub-issues), enabled by a `[triage]` config section.
`ghostrail release` is a fourth, on-demand stage: it runs `[release].prompt`
attached directly to the base branch, and never on a schedule — only when you
run the command or click the dashboard's release button. What "release" means
is entirely the prompt's business, since it differs per repo (an npm publish,
a build artifact, both); see [Cutting a release](#cutting-a-release).

For exactly what a tick does end to end, and how the `[guardrails]` levers
interact (including combinations that quietly do nothing), see
[how a tick works](ticks.md).

### Recurring issues

Tag an issue's title or description with `#daily`, `#weekly`, or `#monthly`
to have it run again on that cadence, independent of whether anyone merges
its PR — useful for a standing report or a periodic pull of external data
where the prompt never changes but the data does. For anything those three
don't cover, `#every-3d` (or any `<n><h|d|w>`) gives cron-like flexibility.
On a `done` outcome, a tagged item posts a comment recording when it is next
eligible and returns to the pool instead of staying claimed; a tick skips it
until that time passes. No config is needed — the tag lives on the issue.

## Driving it from your coding agent

`ghostrail skill` installs a `/ghostrail` agent skill into the coding agents you
have configured (Claude Code, Cursor, Codex, and others — detected, not assumed),
so you can work from inside them instead of the shell.

- `/ghostrail customize` — reads the repo (stack, CI workflow, test conventions)
  and proposes concrete edits to the scaffolded prompts and `[gate].commands`, so
  the generic scaffold becomes a factory that fits this codebase.
- `/ghostrail doctor` runs `ghostrail doctor`, which probes a setup rather than
  just inspecting it: a real `claude -p` call against the configured backend, a
  cheap Linear query, and checks on config, prompts, the gate, and the image.
  One line per check (pass/warn/fail), an ordered fix-first list, and a
  non-zero exit on any failure. Add `--quick` to skip the paid/slow probes, or
  `--json` for machine-readable output.
- `/ghostrail init`, `status`, `run`, `respond`, `triage`.

The installer is idempotent: it shows a checklist of what it would change, then
installs or updates as needed. `--project` commits the skill with a repo instead
of your user config, `--check` reports staleness, and `uninstall` removes it —
only files that are actually ours, never another product's skill of the same
name. `ghostrail install` does the CLI and the skill in one step, and
`ghostrail self-update` upgrades both.

## The adapter seams

- **Source** — where work comes from. Linear today; GitHub Issues and Beads later.
- **Agent** — the inner loop. `claude-code` headless today; Strands and ACP later.
- **Backend** — isolation, five verbs. `local-worktree` and `container` today;
  Firecracker, E2B, and remote sandboxes later. Set `[factory].source` to clone
  a remote fresh per run and keep no local checkout (see the [cutover guide](cutover.md)).
  Which one to use, and what each actually isolates: [choosing a backend](backends.md).
- **Gate** — the oracle: your CI commands, run in the workspace.

## Run detail

Every row on the board's summary table twirls open into the run's full detail:
the gate step results, the error or comment text ghostrail posted back to the
tracker, and the PR it opened. For a run with a PR, the board also reads the
PR's live GitHub state — open/merged and CI checks in progress or concluded,
each linked back to GitHub — through `gh`, refreshed on the same interval as
the rest of the page. `gh` needs to be installed and authenticated for that
part; without it, or without an `origin` remote `gh` can resolve, everything
else on the board still works, and PR status just reports as unknown.

The summary table itself reflects that live PR state too: once a run's PR is
merged or closed, its State cell says so (`merged`, not `done`) instead of only
showing the run's own terminal state. The Item cell links to wherever the run's
item points — the tracker issue for a fix-loop run, the PR for a respond pass —
and every link the board renders, there and in the detail panel, opens in a new
tab. A `ghostrail respond` pass now shows up on the board too, as its own row
(titled "respond to PR #N"), moving from in-progress to `responded`, `blocked`,
`noop`, or `failed` as it completes — distinct from the fix loop's own states,
so the two are never confused for one another.

The cross-ghostrail dashboard (`ghostrail dashboard`, and what `ghostrail
start` brings up) shows the same detail for every ghostrail at once. Each
ghostrail gets the same summary table, each row twirls open the same way, and
runs with a PR get the same live GitHub state. The difference is which repo a
row belongs to: the dashboard resolves that per ghostrail from the registry, so
one dashboard can show CI for several repos, and a ghostrail whose repo `gh`
cannot resolve reports unknown status without affecting the others.

A run's detail panel, wherever it appears, also carries a "resolve conflicts
and merge" button for a run that opened a PR. Clicking it posts the same
trigger comment a human typing that phrase would, so the next `ghostrail
respond` (or `watch`) tick does the actual conflict resolution and merge; the
button itself never merges anything.

Each ghostrail's block also carries a log section, collapsed by default behind
a twirl-down of its own. Its header shows a countdown to the ghostrail's next
tick, visible whether the section is expanded or not; expanding it shows the
`ghostrail watch` process's own recent output — up to 100 lines by default, in
a taller, scrollable panel, with a "load more" control for older lines. Only a
ghostrail actually running under `watch` (which is what `ghostrail start`
brings up) has anything here; one driven by `ghostrail run` on an external
cron has no countdown and no log to show.

## Review mode

Each ghostrail's header line on the dashboard has a "review" link, which opens
one ghostrail's runs one at a time (`/review?path=<ghostrail path>`) with Prev
and Next to step through its whole history, not just the five most recent runs
the summary table shows. It is scoped to the one ghostrail it was opened from;
there is no cross-ghostrail review feed. Each run's full detail, including the
merge button, is the same information the twirl-down panel shows.

## Cutting a release

A ghostrail with a `[release]` section gets a "release" button on the
dashboard, next to the "review" link, for any ghostrail with one configured
(off by default: no section, no button). Clicking it queues a release, shown
as an ordinary `in-progress` row right away, the same as the summary table
already shows for any other run; the next `watch` tick (or `ghostrail
release`, run by hand) picks it up, runs `[release].prompt` attached directly
to the base branch, and the row moves to `released`, `blocked`, `noop`, or
`failed` as it completes. A release never opens a pull request. `[release]`
has no `every`: unlike respond and triage, it is never run on a schedule, only
on an explicit request.

What a release concretely does is entirely the prompt's business, and differs
per repo: for a package published to npm it typically means bumping the
version, writing a changelog entry, and pushing a tag that CI turns into a
publish; another repo might also build and upload an artifact. A `released`
row means the prompt finished its end of that (pushed the tag, say), not that
whatever runs after it (an npm publish, say) has finished — the same
distinction a PR's `done` state already draws from "merged and green".

## Running the tests

`pnpm test:unit` runs the unit and property suites. `pnpm test:e2e` runs the
Playwright specs, which drive the board and dashboard pages in a real browser
against fixtures that serve fixed data: no `gh`, no GitHub credentials, and no
registered ghostrails needed. The fixture builds the package before it starts,
so the specs always run against current source. First run on a new machine
needs `pnpm exec playwright install chromium`.

## Viewing the board from another machine

`ghostrail board` binds `127.0.0.1`, so it is reachable only from the host. To
reach it from elsewhere, bind a routable address. Because the board exposes run
history, issue titles, branch names, and gate output, a non-loopback bind
refuses to start unless you either set a token or explicitly opt out:

```bash
ghostrail board --bind 0.0.0.0 --token "$(openssl rand -hex 24)"
ghostrail board --bind 0.0.0.0 --no-token     # trusted private network only
```

Then open `http://<host>:5050/?token=<token>`, or send `x-ghostrail-token`.
`GHOSTRAIL_BOARD_TOKEN` supplies the token from the environment, so you can set
it once and just pass `--bind`. If you pass both a token and `--no-token`, the
token wins.

## Pausing and resuming from the board

The board's "running" checkbox pauses and resumes the `ghostrail watch`
process for that repo in real time: a `ghostrail watch` process checks it
before every tick, so unchecking it finishes the tick already in progress,
picks up no new work, and idles until it's checked again. It does not stop
the `watch` process itself; use Ctrl-C or SIGTERM for that.

The board speaks plain HTTP, so a token protects against casual access, not
against anyone reading the traffic. On a network you do not control, the better
answer is not to expose it at all:

```bash
ssh -L 5050:127.0.0.1:5050 your-server    # then browse http://127.0.0.1:5050/
```

That keeps the bind on loopback, needs no token, and is encrypted.

## Credentials

Ghostrail reads its credentials from two dotenv-style files before every `run`,
`watch`, `respond`, and `triage`: the account-level
`~/.config/ghostrail/secrets.env` and a repo-local, gitignored `.ghostrail.env`.
Precedence is repo, then global, then the ambient environment, so a value in a
file wins over an exported variable of the same name.

`ghostrail install` offers to create the global one at the end of a fresh
install, and `ghostrail secrets-setup` does it any time. It reports what it would add,
`--write` creates the file (mode `600`) or tops up an existing one with a
commented placeholder for any credential the file does not mention yet, and then
opens it in `$VISUAL` or `$EDITOR` so values are typed into the file rather than
into a shell. It is append-only and idempotent: an existing value is never
touched, and a second run adds nothing. Pass `--no-edit` to skip the editor.

```bash
ghostrail secrets-setup            # report only
ghostrail secrets-setup --write    # create or top up, then edit
```

Values never appear in output: the command reports key names only, and run logs
redact secret values.

## Keeping config and prompts out of the repo (greenroom)

`ghostrail.toml` and `prompts/` normally live in the repo they configure, which
is a leak for a public repo: the prompts describe how the factory works, and
the config can name a tracker team or project. `--greenroom` scaffolds them
into a directory outside the repo instead:

```bash
ghostrail init code --greenroom             # a per-repo directory you manage
ghostrail init code --greenroom ~/my-greenroom-repo   # or one of your own choosing
```

It writes a small pointer file, `.ghostrail-config`, at the repo root, and
`run`/`watch`/`respond`/`triage`/`start` all follow it automatically, with
no `--config` flag needed. Keep `.ghostrail-config` out of version control; it is
host-specific, the same as `.ghostrail.env`. Ghostrail does not create or push
a git repository at the greenroom directory itself; manage that however you
manage any other private repo.

Running `ghostrail init code --greenroom` again on a repo already set up the
plain way converts it in place: the repo's own `ghostrail.toml` and `prompts/`
are removed once their content is safely scaffolded into the greenroom
directory.

### Using this with Greenroom

The name comes from [Greenroom](https://github.com/jesserobbins/greenroom) by
Jesse Robbins, a skill that keeps private design docs, drafts, and review notes
in a private repo sitting beside the public one. Greenroom lays a project out as
two sibling repos under a plain parent folder:

```
~/src/myproject/
├── myproject-public/     # the repo ghostrail runs in
└── myproject-private/    # the green room
```

If you already work that way, point `--greenroom` at a directory inside the
private repo, and the factory's config and prompts land in source control you
already have:

```bash
cd ~/src/myproject/myproject-public
ghostrail init code --greenroom ../myproject-private/ghostrail
```

`init` records that as an absolute path in `.ghostrail-config`. To make the
pointer work on any machine that uses the same layout, edit it to the
repo-relative form (`../myproject-private/ghostrail`): a pointer that is not
absolute resolves against the repo, so `..` reaches its sibling.

The two tools do not overlap and neither needs the other installed. Greenroom
manages the private repo and the writing that goes in it. Ghostrail only reads a
`ghostrail.toml` and a `prompts/` directory from wherever you point it, and does
not care what else lives there.

## Global artifacts

Shared references (writing guidelines, formats, strategy) live once in your
global store (`~/.config/ghostrail/artifacts/`) and are staged into every run,
so the same voice and rules apply across all your factory instances. List them
with `ghostrail artifacts`.

See the [configuration reference](../README.md#configuration-reference) in the
README for every `ghostrail.toml` key, its accepted values, and its default;
[`SPEC.md`](../SPEC.md) has the design rationale.
