# Choosing a backend

The backend is ghostrail's isolation seam. Every backend implements the same five
verbs (provision, exec, stream, result, teardown) and passes one shared
conformance suite, so the loop, the agent, and the gate never care where a run
physically executes. Swapping backends is a one-line config change:

```toml
[backend]
kind = "local-worktree"   # or: container
```

Two ship today. The rest are declared in the schema but not implemented yet:
selecting one fails loudly rather than silently degrading.

## What ships today

| | `local-worktree` | `container` |
|---|---|---|
| **Workspace** | A git worktree (or a full clone with `[factory].source`) in the system temp dir | A fresh container per item, with a clone copied in |
| **Setup** | None. Git is all you need | Docker, plus a toolchain image you build once |
| **Isolation** | Process-level only. The agent runs on the host, in a directory | Filesystem and process isolated from the host |
| **Host environment** | Inherited: the agent sees your env and your Claude profile | Inherited by nothing. Only the built-in `DEFAULT_FORWARD_ENV` allowlist (excluding `LINEAR_API_KEY`) plus the active agent's auth env vars cross, along with a Claude profile if configured (copied in) |
| **Speed** | Fastest. No image pull, no container start | Slower per item: clone, copy, start, tear down |
| **Blast radius** | Whatever the agent's allowed tools permit on your machine | The container, which is destroyed on teardown |
| **Concurrency** | N worktrees | N containers |
| **Good for** | A repo you trust, on a machine you control | Untrusted work, a shared runner, or anything unattended |

Both are ephemeral: the workspace is destroyed at teardown either way. The
difference is what the agent can reach *while* it runs.

### local-worktree

The zero-infrastructure default. Provisioning adds a git worktree on a fresh
branch; teardown removes it. Because the agent runs as you, on your machine, it
inherits your environment, and a composed ghostrail Claude profile works
directly. That convenience is also the tradeoff: the sandbox is the agent's tool
allowlist, not the operating system.

Reach for it when you are iterating locally on a repo you trust.

### container

A clean, disposable container per item. The repo is cloned on the host and copied
in, so the image only needs the toolchain, not git-over-SSH credentials. The
container inherits nothing from the host by default: the only environment that
crosses automatically is the built-in `DEFAULT_FORWARD_ENV` allowlist (excluding
`LINEAR_API_KEY`, since Linear API calls run on the host) plus the active
agent's auth env vars, and only those that are actually set. Teardown
force-removes the container.

For content or research factories that invoke read-only external connectors
(for example analytics scripts or API clients), operators can opt in to extra
forwarded env var names and read-only host mounts from operator-owned config
layers (`~/.config/ghostrail/settings.toml`,
`~/.config/ghostrail/repos/<repo-key>/config.toml`, or a greenroom config):

```toml
[backend]
kind = "container"
image = "ghostrail-factory:local"
forward_env = ["GA4_PROPERTY_ID", "LINEAR_API_KEY"]
mounts = [
  "/srv/keys/ga-service-account.json:/secrets/ga.json:ro",
]
```

Both `backend.forward_env` and `backend.mounts` are stripped from repo-committed
`ghostrail.toml` files so untrusted repositories cannot escalate host access.
Forwarded env var values are inherited by name (`-e KEY`) through the host
`docker` child process environment (never passed inline in `docker` argv) and
are registered with Ghostrail's secret redactor. Mounts default to read-only
(`readonly = true`) and reject unsafe container targets such as `/`, `/work`,
`/workspace`, `/ghostrail-profile`, `/tmp`, `/proc`, `/sys`, `/dev`, or paths containing
`..`.

Two things to know before you pick it:

- **The agent and the gate run inside the workspace**, so the image needs the real
  toolchain (node, pnpm, git, gh, the Claude CLI), not a bare shell. Build or
  refresh the factory image with `ghostrail image build` (or its alias
  `ghostrail image update`, or `scripts/build-factory-image.sh` from a repo
  checkout) and point `[backend].image` at it. Rebuilds pass `--pull --no-cache`
  by default and report the installed toolchain versions; pass `--cached` when
  iterating on the Dockerfile itself. The conformance default, `alpine:3`, is
  only enough for the test suite.
- **A composed Claude profile does cross into the container.** It is copied in at
  provision, outside the repo directory so it is never committed, and the agent's
  `HOME` points at the in-container copy. Agent *authentication* is still an env
  var (`ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`); the profile carries
  pinned skills, `CLAUDE.md`, and settings, not credentials.

Reach for it when a run should not be able to touch the host: unattended
schedules, shared machines, or work you have not reviewed.

## Pairing with an ephemeral source

Backends control *where* a run executes; `[factory].source` controls *what it
starts from*. Set it to a git URL and each run clones fresh and tears the copy
down, so no persisted checkout exists to disturb:

```toml
[factory]
source = "https://github.com/owner/repo.git"

[backend]
kind  = "container"
image = "ghostrail-factory:local"
```

`local-worktree` honors `source` too, cloning instead of adding a worktree. The
combination above is the fully-ephemeral setup: fresh clone, fresh container,
nothing left behind. See the [setup guide](setup.md) for the credential
details.

## Not implemented yet

`firecracker`, `e2b`, and `remote` are reserved for future use.
