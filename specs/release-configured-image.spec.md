# Spec: the release pass provisions with the configured image (TJ-1711)

Source of intent: TJ-1711, the failure report for run
`058b519e-bad1-4a13-b2ab-d404b2812cf0`, and the identical respond fix in
TJ-1680. Written from the intended behavior, not from the code.

## Problem

Every container-backend release run failed the instant the agent started:

```
claude exited 127: OCI runtime exec failed: exec failed: unable to start
container process: exec: "claude": executable file not found in $PATH
```

The release pass asked the backend to provision a workspace without naming an
image, so the container backend substituted its own default, `alpine:3`. That
image satisfies the backend's contract (it has a shell) but carries no git, no
node, and no claude, so the first `docker exec claude ...` exits 127. The
configured image was never the problem: ordinary factory runs on the same day,
against the same `ghostrail-factory:local`, finished `done`.

This is the same defect TJ-1680 fixed for the respond pass. Respond and merge
were given an `image` on their deps and pass it through; release was not, so it
kept provisioning the default. Triage and the fix loop already read
`config.backend.image` from their own config and are unaffected.

## Behavior

**`ReleaseDeps` carries the configured container image.** An optional `image`,
alongside `backend`, `baseBranch`, and `claudeProfileDir`. Optional because a
`local-worktree` backend has no image to name and the field is meaningless
there.

**`buildReleaseDeps` sets it from `config.backend.image`.** When the config
names an image, the deps carry exactly that string. When the config names none,
the deps carry no `image` at all, rather than an explicit `undefined`, so the
backend's own default still applies and a backend that wants no image is not
handed one.

**The release run provisions with it.** The spec passed to
`backend.provision` includes `image` whenever the deps carry one, together with
the branch and `mode: "attach"` the pass already uses. When the deps carry no
image, the spec has no `image` key and the backend decides for itself.

**Nothing else about the pass changes.** The release still attaches directly to
the base branch, still stages the Claude profile when one is configured, and
still records the same `claimed` / `provisioned` / `agent_finished` / `outcome`
events with the same states. The image is plumbing; it does not alter routing,
event shape, or the release prompt.

## Why it matters

The container backend's default image is a conformance floor, not a working
factory. Any pass that runs git or the agent inside the workspace and does not
name an image is broken on arrival, and it fails at the first exec with an error
that points at PATH rather than at the missing image. Release was the last such
pass.
