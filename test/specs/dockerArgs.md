# Docker argument builders

Pure functions that build `docker` CLI argument arrays. All are in the same
module and are exported together. None mutate their inputs or throw for ordinary
string inputs. The container work directory is `/work`.

## dockerRunArgs(name, image)

Returns exactly:
`["run", "-d", "--name", name, "-w", "/work", image, "sleep", "infinity"]`.

## dockerExecArgs(name, command, options?)

Builds `docker exec` arguments:
- Always starts with `"exec"`, then `"-w"` and a working directory.
- The working directory is `/work` when `options.cwd` is undefined, and
  `` `/work/${options.cwd}` `` when `options.cwd` is set.
- For each entry of `options.env` (in insertion order), append `"-e"` then
  `` `${key}=${value}` ``.
- Then append `name`, then every element of `command` in order.
- Example: `dockerExecArgs("c", ["echo", "hi"])` is
  `["exec", "-w", "/work", "c", "echo", "hi"]`.
- Example with cwd + env:
  `dockerExecArgs("c", ["ls"], { cwd: "sub", env: { A: "1" } })` is
  `["exec", "-w", "/work/sub", "-e", "A=1", "c", "ls"]`.
- With an empty command, the result ends at `name`:
  `dockerExecArgs("c", [])` is `["exec", "-w", "/work", "c"]`.

## dockerCpArgs(source, name)

Returns exactly `["cp", source, `${name}:/work`]`.

## dockerRmArgs(name)

Returns exactly `["rm", "-f", name]`.

## Acceptance criteria

- All return a fresh `string[]`; inputs are not mutated.
- Never throw for ordinary string/array inputs.
- Argument order is exactly as specified (order is significant to the docker CLI).
