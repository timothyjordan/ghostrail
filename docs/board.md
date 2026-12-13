# Using the board and dashboard

`ghostrail dashboard` serves Ghostrail's local web UI over your run store. By default it shows every factory registered on your machine; passing `-C <path>` (or `--repo <path>`) scopes it to a single repository's run store without touching the global registry. It binds to `127.0.0.1` by default and requires no cloud service.

## Fleet view vs. single-repo view

Both views share the same run detail, live PR status, and Ghostrail theme:

| Command | Scope | Default URL | Started by `ghostrail start`? |
| --- | --- | --- | --- |
| `ghostrail dashboard` | Every registered ghostrail | `http://127.0.0.1:5051/` (`?token=...` when started by `ghostrail start`) | yes (unless `--no-dashboard`) |
| `ghostrail dashboard -C <path>` | One repo (`-C <path>` or `--repo <path>`) | `http://127.0.0.1:5051/` | no |
| `ghostrail board` (alias) | One repo (`-C <path>` or cwd) | `http://127.0.0.1:5050/` | no |

If the default port is busy, the server tries the next available port and prints the URL it bound. A port you specify with `--port` is never shifted silently. `ghostrail board` remains available as a backwards-compatible alias for single-repo mode.

Run history, events, lock files, and respond watermarks live outside the repository under `<XDG_STATE_HOME or ~/.local/state>/ghostrail/repos/<repo-key>/` (or `$GHOSTRAIL_HOME/state` when `GHOSTRAIL_HOME` is set), so two clones of the same repository share one store.

## Run detail and live GitHub state

Every row in the summary table expands into full run detail: per-step gate results, error or comment text posted back to the tracker, and the pull request link. Every external link opens in a new tab.

For runs that opened a pull request, the board reads live GitHub PR state (open, merged, or closed) and CI check status via `gh`, refreshed on the same polling interval as the rest of the page. Once a PR merges or closes, the **State** cell updates to reflect that live state (for example `merged` rather than `done`). If `gh` is unavailable or unauthenticated for a repository, PR status reports as unknown while the rest of the board keeps working.

Pass types remain distinct in the summary table:

- **Fix-loop runs** link their **Item** cell to the tracker issue and finish in `done`, `blocked`, `noop`, or `failed`.
- **Respond passes** continue the item's existing run row (or appear as "respond to PR #N"), link to the PR, and finish in `responded`, `blocked`, `noop`, or `failed`, keeping total agent spend on one row across review rounds.
- **Learn passes** appear as separate rows (`kind: "learn"`), link to the opened or updated learn PR, and finish in `learned`, `blocked`, `noop`, or `failed`. Like `triage`, a `learn` `noop` means the pass inspected the edits and found no instruction update worth proposing, so review mode does not flag it as needing action.

Inside any run detail panel that has an open PR, a **resolve conflicts and merge** button posts the same trigger comment a human typing that phrase would. The button never merges directly; the next `ghostrail respond` or `ghostrail watch` tick performs the conflict resolution and merge.

### Watch logs and countdown

On the cross-ghostrail dashboard, each factory includes a collapsed **log** section whose header shows a countdown to the next tick. Expanding it displays recent output from the `ghostrail watch` process (up to 100 lines by default, with a **load more** control for older entries). Factories triggered by external cron with `ghostrail run` have no `watch` process, so they show no countdown or log stream.

## Review mode

Each factory header on the dashboard has a **review** link that opens `/review?path=<ghostrail path>`. Review mode steps through that factory's full run history one item at a time with **Prev** and **Next**, rather than limiting you to the five most recent rows in the summary table. Each view shows the same full detail panel, including the merge trigger button.

## Pausing and resuming

The **running** checkbox on the board or dashboard toggles whether `ghostrail watch` picks up new work for that repository. `watch` checks the flag before every tick: unchecking it lets an in-progress tick finish, skips new ticks, and idles until checked again. It does not terminate the `watch` process; use `ghostrail stop`, `Ctrl-C`, or `SIGTERM` to stop the service.

## Cutting a release from the dashboard

A factory with a `[release]` section in `ghostrail.toml` gets a **release** button next to **review** on the dashboard (off by default when `[release]` is absent). Clicking **release** queues a release as an `in-progress` row right away; the next `watch` tick (or a manual `ghostrail release` run) executes `[release].prompt` directly against the base branch and moves the row to `released`, `blocked`, `noop`, or `failed`.

A release never opens a pull request and never runs on a schedule. Because what a release does belongs to your prompt (bumping a version, updating a changelog, pushing a tag that triggers CI publish), a `released` row means the prompt finished its part, not that downstream CI publication has completed.

## Reaching the dashboard from another machine

Because the dashboard exposes run history, issue titles, branch names, and gate output over plain HTTP, prefer SSH port-forwarding on any network you do not control:

```bash
ssh -L 5051:127.0.0.1:5051 your_server_host
```

Then open `http://127.0.0.1:5051/` locally. That keeps the bind on loopback, encrypts traffic over SSH, and needs no token.

If you need to bind a routable interface directly, Ghostrail refuses to start on a non-loopback address unless you pass a token or explicitly opt out:

```bash
ghostrail dashboard --bind 0.0.0.0 --token "$(openssl rand -hex 24)"
ghostrail dashboard --bind 0.0.0.0 --no-token     # read-only; POST write routes return 403
```

Open `http://your_server_host:5051/?token=your_board_token`, or send the token in the `x-ghostrail-token` HTTP header. Setting `GHOSTRAIL_BOARD_TOKEN` in the environment supplies the token without passing `--token` on the command line. When both a token and `--no-token` are provided, the token wins.

Passing `--no-token` on a non-loopback bind exposes the board or dashboard read-only: anyone who can reach the host can read run history and fleet status, while all mutating `POST` write routes return HTTP `403`. Binding off loopback with a token emits a plain-HTTP warning recommending SSH port-forwarding or a TLS reverse proxy on untrusted networks.

For the cross-ghostrail dashboard managed by `ghostrail start`, Ghostrail automatically generates a mode `0600` token at `<globalDir>/dashboard-token` (under `$GHOSTRAIL_HOME` or `<XDG_CONFIG_HOME or ~/.config>/ghostrail`) when no token is configured via `--dashboard-token`, `GHOSTRAIL_BOARD_TOKEN`, or `secrets.env`. Both `ghostrail start` and `ghostrail status` print the dashboard URL with `?token=...`. You can customize the service with `--dashboard-bind`, `--dashboard-port`, `--dashboard-token`, or `--dashboard-no-token`.
