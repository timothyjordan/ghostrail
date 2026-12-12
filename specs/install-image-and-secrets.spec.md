# Spec: image build + install offers (`src/image/build.ts`, `src/cli/prompt.ts`)

Source of intent: TJ-1506. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

Setting ghostrail up on a new machine has two manual steps the CLI never
mentions. The container backend needs a toolchain image that nothing builds for
you, and the credentials file needs creating. `ghostrail install` does neither,
so a first-time user finishes `install` with a CLI that cannot run a container
factory and has no credentials.

The Dockerfile already ships inside the npm package, but the script that builds
it does not, so the cutover runbook tells people to clone the repo just to reach
a file they already have installed.

Three changes: ship `scripts/`, add a `ghostrail image build` command, and let
`install` offer the secrets file interactively (while still supporting an
explicit `--image` flag for operators opting into the container backend).

## Public surface

```ts
// src/image/build.ts
export const DEFAULT_FACTORY_IMAGE = "ghostrail-factory:local";

export interface DockerBuildOptions {
  cached?: boolean;
}

export function dockerBuildArgs(
  dockerfile: string,
  context: string,
  tag: string,
  options?: DockerBuildOptions,
): string[];

export function dockerInspectVersionsArgs(tag: string): string[];

export interface ImageFlags {
  tag: string;
  cached: boolean;
}
export function parseImageFlags(argv: readonly string[]): ImageFlags;

// src/cli/prompt.ts
export function interpretAnswer(input: string, defaultYes: boolean): boolean;

export interface InstallOffers {
  image: boolean | undefined;   // opt-in only: explicit `--image` builds; undefined skips without prompting
  secrets: boolean | undefined; // undefined means "ask on a TTY"
}
export function parseInstallOffers(argv: readonly string[]): InstallOffers;
```

## `DEFAULT_FACTORY_IMAGE`

The tag `ghostrail-factory:local`. It is the tag the cutover runbook and the
example configs already reference, so changing it would break existing configs.

## `dockerBuildArgs`

Returns the argv for the build, not counting the `docker` executable itself.

- By default (when `options?.cached` is not `true`), the result is exactly
  `["build", "--pull", "--no-cache", "-f", dockerfile, "-t", tag, context]`, in
  that order. `--pull` refreshes the base image and `--no-cache` reinstalls the
  toolchain layers so rebuilding actually updates the software inside the image.
- When `options?.cached === true`, the result is exactly
  `["build", "-f", dockerfile, "-t", tag, context]`, omitting `--pull` and
  `--no-cache` for fast iteration on the Dockerfile itself.
- In both modes, `-f` names the Dockerfile, `-t` the tag, and the context
  directory comes last, which is what `docker build` requires.
- Every value is passed as its own array element, never concatenated or shell
  quoted. A path containing a space must survive as a single element, since the
  command is spawned directly rather than through a shell.
- Pure: no I/O, and the same inputs always produce the same array.
- The returned array is fresh on every call, so a caller mutating one result
  cannot affect another.

## `dockerInspectVersionsArgs`

Returns the argv to inspect installed toolchain versions (`node`, `gh`,
`claude`) inside a built image, not counting the `docker` executable itself.

- Runs a disposable container (`run --rm --entrypoint sh <tag> -c ...`) so
  nothing is left behind.
- Falls back to `unknown` if any tool fails or is missing.
- Pure and returns a fresh array on every call.

## `parseImageFlags`

Parses the flags for `ghostrail image build` and `ghostrail image update`.

- `--tag <value>` sets the tag. So does `-t <value>`.
- With no tag flag, `tag` is {@link DEFAULT_FACTORY_IMAGE}.
- `--cached` sets `cached` to `true`; otherwise `cached` is `false`.
- A tag flag with no following value is ignored, leaving the default, matching
  how the repo's other flag parsers treat a value-less flag.
- An empty-string value is ignored the same way: an empty tag would produce an
  unusable `docker build -t ""`, so the default stands.
- Unknown tokens are ignored, including the inline `--tag=value` form. Only the
  separate-argument form is supported, matching the repo's other flag parsers.
- The last **valid** occurrence wins when the flag is repeated. An ignored
  occurrence (value-less or empty) does not reset an earlier valid one: given
  `["--tag", "keep:me", "--tag"]` the tag stays `keep:me`. "Ignored" means the
  parser passes over it, not that it clears what came before.
- The value is simply the next argument, whatever it looks like. A value
  starting with a dash is still a value, so `["--tag", "-t", "x"]` sets the tag
  to `-t` and leaves `x` an unknown token. There is no lookahead that refuses
  flag-shaped values.

## `interpretAnswer`

Reads one line of a yes/no prompt.

- Case-insensitive. Surrounding whitespace is ignored.
- `y` and `yes` are true. `n` and `no` are false.
- Empty or whitespace-only input takes `defaultYes`, which is what makes
  `[y/N]` and `[Y/n]` behave the way their capitalized letter advertises.
- Any other input takes `defaultYes` as well, rather than throwing or looping.
  A prompt during an install must never become a trap the user cannot escape,
  and each interactive offer (secrets, start) is safe in either direction.

## `parseInstallOffers`

Parses the offer flags for `ghostrail install`.

- `--image` sets `image` to true; `--no-image` sets it to false.
- `--secrets` sets `secrets` to true; `--no-secrets` sets it to false.
- A field left unset by any flag is `undefined`, meaning "no preference stated"
  rather than an explicit refusal (`false`). For `secrets` (and `start`),
  `undefined` tells `install` to ask on a TTY; for `image`, `undefined` skips
  without prompting so only an explicit `--image` builds the optional container
  image.
- A negative flag wins over a positive one regardless of order, so a scripted
  `--no-image` cannot be undone by a stray `--image` earlier in the arguments.
- Unknown tokens are ignored, and flags for other parts of `install` (the skill
  flags it forwards) must not be misread as offers.

## Command behavior

### `ghostrail image build|update [--tag <tag>] [--cached]`

Builds or refreshes the factory toolchain image from the Dockerfile that ships
inside the installed package, so no repo checkout is needed. `update` is an
alias for `build`.

- Resolves the Dockerfile as `docker/factory.Dockerfile` relative to the
  installed package root, and uses that `docker` directory as the build context.
- Runs `docker` with {@link dockerBuildArgs} (passing `--pull --no-cache` by
  default, or omitting them when `--cached` is given), streaming its output so a
  long build shows progress rather than appearing hung.
- Exit code is docker's own. A missing Docker daemon or CLI must produce a clear
  message naming docker, not a stack trace.
- Reports the tag it built on success, then inspects the built image and prints
  the installed `node`, `gh`, and `claude` versions if available. If inspection
  fails or returns nothing, the build still exits 0.

### `ghostrail install [--image] [--secrets]`

After the existing global install and skill install, it handles the optional
setup steps. The existing behavior is unchanged when none are requested and
nothing can be asked.

- **Never blocks unattended.** A non-interactive `ghostrail install` with no
  offer flags must complete without waiting on stdin. This is the load-bearing
  property: the command runs inside Dockerfiles and CI.
- **The image step is opt-in only.** Default worktree-first isolation
  (`local-worktree`) relies on each coding agent's built-in sandbox and does
  not need a Docker container image, so `ghostrail install` never prompts to
  build the factory image on a TTY. Passing `--image` (without `--no-image`)
  builds the image without prompting; omitting it or passing `--no-image` skips
  the build silently.
- **The secrets offer** decides from an explicit flag (`--secrets` /
  `--no-secrets`), or asks on a TTY (defaulting to yes) because every factory
  needs credentials whatever the backend, or skips when stdin is not a TTY.
- **The secrets prompt names what it will create**, showing the resolved file
  path so the answer is informed rather than leaving the user guessing where it
  lands.
- **Ordering.** Offers run after the CLI and skill are installed, so a failure
  in either is reported before the user is asked anything.
- **Failure is not fatal to the install.** If the image build or the secrets
  step fails, the command reports it and still reflects the install result in
  its exit code. A failed optional extra must not make a successful install look
  like a failed one.
