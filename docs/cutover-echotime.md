# EchoTime cutover to ghostrail (TJ-1417)

A worked example of [the general cutover guide](cutover.md). Run it on a
Claude-authed machine with Docker.

Everything comes from npm — no ghostrail checkout is needed except once, for the
container image. No token goes in any config file.

---

## Step 1: install ghostrail and its skill

```bash
npx ghostrail install
```

That puts the CLI on your `PATH` and installs the `/ghostrail` skill into
whichever coding agents you have configured. Check it:

```bash
ghostrail version          # expect 0.3.0 or later
ghostrail skill --check
```

---

## Step 2: scaffold into echotime, then let the agent tailor it

```bash
cd /path/to/echotime
ghostrail init code-local
```

That writes `ghostrail.toml` and `prompts/{resolve-issue,respond,triage}.md`,
skipping anything that already exists.

Rather than hand-editing the prompts, open your coding agent in the echotime repo
and run:

```
/ghostrail customize
```

It reads the repo — the pnpm/TypeScript monorepo layout (`apps/app` React Router
SPA, `apps/marketing` Astro, `apps/api` Hono, shared code in `packages/`), the CI
workflow, and the test conventions — and proposes concrete edits to the three
prompts and to `[gate].commands`. Review the diff and accept what fits.

Then replace `ghostrail.toml` with the block in Step 4; it carries the tracker
filters and container settings that `customize` cannot infer.

**Commit `prompts/` to echotime `main`.** Each run clones the repo fresh, so the
prompts have to be on the branch the factory clones. Commit
`ghostrail.template.json` alongside them: it records what `init` scaffolded, so a
later `ghostrail init code-local --diff` can show which prompt edits are yours and
which came from a newer ghostrail template.

---

## Step 3: labels and two test issues

No new Linear user is needed. Ghostrail acts as whoever owns the API key, and a
**label is the enqueue signal**, the same way echotime's `factory` label works
today. On a paid Linear plan a dedicated bot user would be another billable seat,
and it buys nothing the label does not already give you.

1. Create the labels `fix` and `triage` if they do not exist.
2. Create two issues in team **TJ**, state **Todo**, left unassigned:
   - one small, labeled `fix`, the fix queue,
   - one deliberately large, labeled `triage`, the triage queue.

The label enqueues the work and picks which queue it lands in. Nothing without
one of those labels is ever eligible, so ghostrail cannot pick up your own
in-flight work.

When ghostrail claims an issue it assigns the issue to you and moves it to **In
Progress**, so a claimed issue drops out of the eligible set until it finishes.

---

## Step 4: credentials, the image, and the config

```bash
ghostrail secrets-setup --write      # scaffolds ~/.config/ghostrail/secrets.env, opens your editor
```

Fill in these three and leave the rest commented:

- `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, which bills your
  subscription. Leave `ANTHROPIC_API_KEY` commented out: it wins over the OAuth
  token whenever it is set.
- `GH_TOKEN`, a PAT with repo + pull-request write on echotime.
- `LINEAR_API_KEY`, your personal key (Settings > Security & Access).

A value in that file beats an exported variable of the same name, so an
`ANTHROPIC_API_KEY` still exported in your shell is the one thing to clear:
`unset ANTHROPIC_API_KEY`. Exporting all four instead of using the file also
works; the file just keeps them out of your shell history.

Build the factory image once. The CLI comes from npm, but the image build needs
the Dockerfile:

```bash
git clone --depth 1 https://github.com/timothyjordan/ghostrail /tmp/ghostrail-src
/tmp/ghostrail-src/scripts/build-factory-image.sh   # -> ghostrail-factory:local
```

**Optional: a factory Claude profile.** `ghostrail claude-setup` composes one from
your `~/.claude` — pinned skills, a filtered `CLAUDE.md`, headless-safe settings —
and as of 0.3.0 it is copied into the container at run time, so the agent gets
your conventions instead of a bare image. Preview first, then write:

```bash
ghostrail claude-setup            # shows what it would keep; changes nothing
ghostrail claude-setup --write
```

Skip it to run without one. To be certain none is used, point `GHOSTRAIL_HOME` at
an empty directory.

`ghostrail.toml` in echotime — note the plain source URL, no token:

```toml
[factory]
name = "echotime"
base_branch = "main"
source = "https://github.com/timothyjordan/echotime.git"

[source]                       # the FIX queue
kind = "linear"
team = "TJ"
# project = "EchoTime"         # optional: scope tighter to a Linear project
eligible = { state = "Todo", label = "fix" }

[agent]
kind = "claude-code"
prompt = "prompts/resolve-issue.md"

[backend]
kind = "container"
image = "ghostrail-factory:local"

[gate]
commands = [
  "pnpm install --frozen-lockfile --ignore-scripts",
  "pnpm -r --parallel --if-present run lint",
  "pnpm -r typecheck",
  "pnpm -r test:unit",
  "NEXT_PUBLIC_FIREBASE_API_KEY=build-only-placeholder NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=echotime-gtd.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=echotime-gtd NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=echotime-gtd.firebasestorage.app NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1075182098029 NEXT_PUBLIC_FIREBASE_APP_ID=1:1075182098029:web:f5576f2c3ef210790f1164 pnpm -r build",
]

[guardrails]
max_items_per_run = 1
timeout = "30m"
concurrency = 1

[output]
open_pr = false                # DRY RUN first; flip to true for a real PR
auto_merge = false

[respond]
prompt = "prompts/respond.md"

[triage]                       # the TRIAGE queue
prompt = "prompts/triage.md"
eligible = { state = "Todo", label = "triage" }
```

---

## Step 5: run the three flows

The repo is cloned fresh per run, so `-C` is only a scratch directory for the run
store and the lock — not a checkout.

```bash
CFG=/path/to/echotime/ghostrail.toml
REPO=/tmp/echotime-cutover && mkdir -p "$REPO"

# a) fix — dry run: agent + gate in-container, no PR
ghostrail run -c "$CFG" -C "$REPO"
#    then set open_pr = true and run again to open a real PR

# b) respond — comment on the PR OR its Linear issue, then:
ghostrail respond -c "$CFG" -C "$REPO"

# c) triage — the large, triage-labeled issue
ghostrail triage -c "$CFG" -C "$REPO"
```

Watch progress with `ghostrail board -C "$REPO"` (loopback only).

If something looks wrong, run `/ghostrail doctor` in your coding agent: it checks
the config parses, the prompts exist, which credentials are set (set/unset only,
never values), `gh auth`, and whether the image is built.

---

## Parity checklist

- **fix, dry run:** `.ghostrail/result.json` written, every gate step green, run
  JSON reports `state: "done"`.
- **fix, real:** a `ghostrail/tj-...` branch pushed to echotime and a PR opened,
  labeled `ghostrail`, base `main`. The title carries the conventional-commit type
  the agent chose (`feat:`, `fix:`, ...).
- **The PR contains only real changes** — no `.ghostrail/` scratch files.
- **respond:** a new comment on the PR *or* the Linear issue produces a follow-up
  commit and a summary comment on the next `respond`. Ghostrail skips its own
  comments, matched on a hidden marker rather than on the author, so running as
  your own user does not create a feedback loop.
- **triage:** 2 to 6 sub-issues created unassigned, a summary comment on the
  parent, and the parent unassigned and left out of the queue. Approve one for
  work by adding the `fix` label to it.

---

## Notes and known edges

- **Subscription limits** apply to your plan (a rolling ~5-hour window plus a
  weekly cap, shared with your claude.ai usage). Confirm automated use fits your
  plan's terms before running it unattended.
- **A failed run re-enters the queue.** When the agent or the gate fails,
  ghostrail returns the issue to `Todo` and unassigns it. The `fix` label is still
  on it, so with a label-only filter it is eligible again on the very next tick.
  That is what you want while you are running ticks by hand here. Before you move
  to `ghostrail watch` or cron, pull the label off anything that keeps failing, or
  it will retry every tick forever.
- **Blocked work lands unassigned.** Ghostrail hands a blocked issue back to
  whoever held it immediately before the claim. Label-enqueued issues start
  unassigned, so a blocked one ends up In Progress and unassigned, carrying a
  comment with the agent's questions. Find it by the comment, not the assignee.
- **This is the first live container run.** Every piece is unit-tested and the
  profile staging is verified against a real container, but the full path — a real
  `claude -p` inside the toolchain image, then gating and pushing — has not been
  exercised end to end. Expect to debug something.
- **Do not delete `factory/` yet.** Retire it, and swap the host cron for
  `ghostrail run` / `respond` / `triage` (or a single `ghostrail watch`), only once
  you are satisfied with parity across a few issues.
