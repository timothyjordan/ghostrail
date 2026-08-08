# EchoTime cutover to ghostrail (TJ-1417)

The final, scaffold-based flow. No token goes in the config; the container clone
and push authenticate from `GH_TOKEN`. Run this on a Claude-authed machine.

Paths below assume the ghostrail repo is at `/workspace/ghostrail` and echotime is
checked out separately. Adjust as needed.

---

## Step 1: scaffold ghostrail into echotime

`init` is non-clobbering, so it is safe in the existing repo.

```bash
cd /path/to/echotime
npx ghostrail init code-local
# writes ghostrail.toml + prompts/{resolve-issue,respond,triage}.md (skips any that exist)
```

Then edit the two things `init` can't know:

- **`prompts/*.md`** — add echotime specifics (pnpm/TS monorepo: `apps/app` React
  Router SPA, `apps/marketing` Astro, `apps/api` Hono; shared in `packages/`). The
  scaffolded prompts already emit the right `.ghostrail/result.json` /
  `.ghostrail/triage.json`.
- **`ghostrail.toml`** — replace it with the block in Step 3 (or edit to match).

Commit `prompts/` to echotime `main` so the container clone has them.

---

## Step 2: the bot user + test issues

1. Create a dedicated Linear user ("EchoTime Bot") and generate **its** API key.
2. Create labels `fix` and `triage` if missing.
3. Two test issues in team **TJ**, state **Todo**, **assigned to the bot**:
   - one small, labeled `fix` (the fix queue),
   - one deliberately large, labeled `triage` (the triage queue).

Assign-to-bot is the enqueue signal; the label picks which queue.

---

## Step 3: credentials + config

```bash
export CLAUDE_CODE_OAUTH_TOKEN=...   # from `claude setup-token` (subscription billing)
unset ANTHROPIC_API_KEY              # so it bills the subscription, not the API
export GH_TOKEN=ghp_...              # PAT with repo + pull-request write on echotime
export LINEAR_API_KEY=lin_api_...    # the BOT user's Linear API key
export GHOSTRAIL_HOME=/tmp/echotime-cutover   # empty -> no host Claude profile leaks in

# One-time: build the factory container image. The CLI itself comes from npm
# (npx ghostrail), but the image build needs the Dockerfile, so clone once.
git clone --depth 1 https://github.com/timothyjordan/ghostrail /tmp/ghostrail-src
/tmp/ghostrail-src/scripts/build-factory-image.sh   # -> ghostrail-factory:local
```

`ghostrail.toml` in echotime (plain source URL, no token):

```toml
[factory]
name = "echotime"
base_branch = "main"
source = "https://github.com/timothyjordan/echotime.git"

[source]                       # the FIX queue
kind = "linear"
team = "TJ"
# project = "EchoTime"         # optional: tighten scope to a Linear project
eligible = { state = "Todo", label = "fix", assignee = "me" }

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
eligible = { state = "Todo", label = "triage", assignee = "me" }
```

---

## Step 4: run the three flows

```bash
CFG=/path/to/echotime/ghostrail.toml
REPO=/tmp/echotime-cutover && mkdir -p "$REPO"

# a) fix -- dry run (agent + gate in-container, no PR)
npx ghostrail run -c "$CFG" -C "$REPO"
#    then set open_pr = true in the config and run again to open a real PR

# b) respond -- after a PR exists, comment on the PR OR its Linear issue, then:
npx ghostrail respond -c "$CFG" -C "$REPO"

# c) triage -- the large, triage-labeled issue
npx ghostrail triage -c "$CFG" -C "$REPO"
```

---

## Parity checklist

- **fix (dry):** `.ghostrail/result.json` written, the gate ran all steps green,
  run JSON says `state: "done"`.
- **fix (real):** a `ghostrail/tj-...` branch pushed to echotime and a PR opened,
  labeled `ghostrail`, base `main`. The PR title carries the conventional-commit
  type the agent chose (`feat:` / `fix:` / ...).
- **respond:** a new comment on the PR or the Linear issue triggers a follow-up
  commit + summary comment on the next `respond`; the bot ignores its own comments.
- **triage:** 2 to 6 sub-issues created (unassigned) with a summary comment, and
  the parent unassigned from the bot. Approve a sub-issue for fixing by assigning
  it to the bot and labeling it `fix`.

---

## Notes / known edges

- **Subscription usage limits** apply to the bot's plan (rolling ~5-hour window +
  weekly cap, shared with your claude.ai usage). Confirm automated use fits your
  plan's terms.
- **Live container run** needs the built image + real credentials (done above);
  this is the last unverified path.
- **Do not delete `factory/` yet.** Retire it (and swap the host cron for
  `ghostrail run` / `respond` / `triage`, or a single `ghostrail watch`) only
  after you're satisfied with parity across a few issues.
