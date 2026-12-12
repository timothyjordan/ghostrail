# Contributing to Ghostrail

Thanks for your interest in contributing to Ghostrail.

## License and open-core boundary

This repository is licensed under the [Apache License, Version 2.0](./LICENSE) (see also [NOTICE](./NOTICE)). The core CLI, config schema, built-in tracker and agent adapters, isolation backends, run store, and local board all live here under Apache-2.0. Any future hosted, paid, or internal components live in a separate private repository so this repository stays cleanly permissive.

## Developer Certificate of Origin (DCO)

Every commit in a pull request should include a `Signed-off-by` trailer certifying that you have the right to submit the contribution under the Apache-2.0 license:

```text
Signed-off-by: Your Name <you@example.com>
```

Git adds this automatically when you pass `-s`:

```bash
git commit -s -m "fix(config): ..."
```

For patches drafted with coding agents, the human who reviews and submits the pull request is responsible for the change and signs off on the commits.

By signing off, you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/):

1. The contribution was created in whole or in part by you and you have the right to submit it under the open source license indicated in the file; or
2. The contribution is based upon previous work that, to the best of your knowledge, is covered under an appropriate open source license and you have the right under that license to submit that work with modifications, whether created in whole or in part by you, under the same open source license (unless you are permitted to submit under a different license), as indicated in the file; or
3. The contribution was provided directly to you by some other person who certified (1), (2), or (3) and you have not modified it.
4. You understand and agree that this project and the contribution are public and that a record of the contribution (including all personal information you submit with it, including your sign-off) is maintained indefinitely and may be redistributed consistent with this project or the open source license(s) involved.

## Development setup

Requires Node.js 22+ and `pnpm` (via Corepack: `corepack enable`).

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm build
```

For UI changes to the local board or dashboard, also run the Playwright suite:

```bash
pnpm test:e2e
```

## Opening a pull request

1. Fork the repository and create a focused branch from `main`.
2. Make your changes and add tests covering new behavior or bug fixes.
3. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm build` locally and confirm they pass.
4. Commit with `-s` to include your DCO `Signed-off-by` trailer.
5. Open a pull request against `main` with a short summary of the change and how you verified it.

## Code of Conduct

Participation in this project is governed by the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Reporting security issues

Please do not open public GitHub issues for security vulnerabilities. See [SECURITY.md](./SECURITY.md) for private reporting instructions.
