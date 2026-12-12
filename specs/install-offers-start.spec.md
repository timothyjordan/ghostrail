# Spec: offering continuous running at install time (`ghostrail install`)

Source of intent: TJ-1546. Written before the implementation.

## Problem

`install` already handles post-install setup steps (creating the credentials
file interactively, and building the optional factory image when `--image` is
passed). Keeping a factory running is the obvious next item on that list, and
today nobody learns it is possible until they go looking for it.

Now that TJ-1545 and TJ-1547 exist, `start` is one call away.

## The offer

An additional offer, following the conventions already there
rather than inventing new ones:

- **An explicit flag decides**: `--start` and `--no-start`, with the negative
  winning over the positive whatever the order. That is exactly how `--image`
  and `--secrets` already behave, and a scripted `--no-start` must not be
  undone by a stray `--start`.
- **Otherwise ask, but only on a TTY.** A Dockerfile or CI install must never
  block on stdin.
- **Default to no.** Every other offer's default reflects how safe it is to say
  yes. This one starts background processes that poll a tracker and spend money
  on someone's machine, which is not a safe default for an installer.

On yes, it runs `start` non-interactively over the ghostrails already marked
`watch`. That is a deliberate choice over prompting per ghostrail again: the
registry already records which ones should run, and an installer is the wrong
place to relitigate that.

## Nothing to offer, nothing to ask

**The offer is skipped entirely when the registry is empty or unreadable.**
Asking "shall I start your ghostrails?" when there are none is a question with
no good answer, and an unreadable registry is a problem to report elsewhere, not
to act on.

This makes the offer mostly useful on a reinstall or an upgrade, because a first
install has nothing registered yet. Worth saying plainly rather than dressing it
up as a first-run experience: the honest first-run sequence is `install`, then
`init`, then `start`.

When the registry is non-empty, the question names how many ghostrails it would
start, so the answer is informed rather than blind.

## Failures are reported, not fatal

Consistent with the offers around it: a failed `start` prints how to retry and
`install` still reports success. A failed optional extra must not make a
successful install look like a failed one, and the CLI is installed either way.

## Public surface

```ts
export interface InstallOffers {
  image: boolean | undefined;
  secrets: boolean | undefined;
  start: boolean | undefined;
}
```

`parseInstallOffers` gains `start`, parsed exactly as the other two: `--start`
sets true, `--no-start` sets false and wins over `--start`, absent stays
`undefined`, meaning "no preference stated" rather than a refusal.

**Position is irrelevant: this is a presence scan, not a positional parse.** A
flag anywhere in argv counts, including immediately after a value-taking option
from another command. `install` forwards its argv to `skill`, which does take
values, so a positional reading would mean knowing every value-taking flag in a
shared argv and keeping that list correct forever. These three are
order-independent booleans, and an argv where one of them is genuinely meant as
some other option's value is malformed input either way.
