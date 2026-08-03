# Ghostrail — open source software factory for coding agents

Config-driven loops, pluggable isolation backends (worktree, container, Firecracker, E2B), and a human merge gate. One light left on, on rails that hold.

Ghostrail turns a repo into a factory by dropping in one config file and one prompt. It finds eligible work in your tracker, isolates it, runs a sandboxed coding agent that only writes files, gates the result against a mirror of your CI, and opens a pull request. It never merges. That stays your call.

> **Status: pre-alpha.** Phase 0 (the MVP that self-hosts and replaces a bespoke bash factory) is under active construction. This scaffold is the first sub-issue; the loop, adapters, store, and board land next. See [`SPEC.md`](./SPEC.md) for the design.

## Why

A software factory is thin glue over three primitive layers: where work comes from, what agent does the work, and where the work runs in isolation. Most people rebuild that glue per repo. Ghostrail extracts it once, so the tracker, the agent job, the gate, and the isolation backend are all configuration:

- **Config-driven.** A `ghostrail.toml` plus a prompt file is the whole factory.
- **Pluggable backends.** `local-worktree` and `container-per-run` ship first-class; Firecracker, E2B, and remote sandboxes are adapters behind the same five-verb interface.
- **Pluggable agents.** Claude Code headless is the day-one agent, behind an `[agent]` seam so other agents can slot in.
- **Local and simple by default.** The quickstart runs on your own hardware with zero infrastructure and no additional cost. Cloud backends and a hosted board are opt-in.
- **Human merge gate.** `auto_merge` defaults to false. A person owns every merge.

## Quickstart

Not yet published to npm. When Phase 0 lands:

```bash
npm i -g ghostrail
ghostrail --help
```

## Development

Requires Node 22+ and pnpm (via [corepack](https://nodejs.org/api/corepack.html): `corepack enable`).

```bash
pnpm install
pnpm test:unit   # run the unit tests
pnpm typecheck   # type-check src + tests
pnpm lint        # lint + format check (Biome)
pnpm build       # compile to dist/
```

## License

[Apache-2.0](./LICENSE).
