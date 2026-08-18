# Ghostrail factory toolchain image.
#
# The agent and the gate run INSIDE the backend workspace, so a container run
# needs the full toolchain, not a bare shell:
#   - node + pnpm  -> the gate (CI-mirror commands)
#   - git + gh     -> commit, push, and open the PR
#   - claude       -> the agent's inner loop (`claude -p`)
#
# Build it (see scripts/build-factory-image.sh) and point the config at it:
#   [backend]
#   kind  = "container"
#   image = "ghostrail-factory:local"
#
# Credentials are never baked in; they are forwarded per run from the host
# environment (ANTHROPIC_API_KEY, GH_TOKEN/GITHUB_TOKEN, LINEAR_API_KEY).
FROM node:22-slim

# git, the GitHub CLI, and TLS roots. gh comes from its own apt repository.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

# pnpm via corepack (bundled with Node), and the Claude Code CLI for the agent.
RUN corepack enable \
 && npm install -g @anthropic-ai/claude-code

# Route GitHub https auth through gh's credential helper, so an in-container
# `git push` authenticates from the forwarded GH_TOKEN (no token in any URL).
RUN git config --system credential."https://github.com".helper "!gh auth git-credential"

# `docker cp` preserves host ownership, and this image runs as root, so the
# copied-in repo looks foreign to git and every command fails with "detected
# dubious ownership". The backend also applies this at provision time, so an
# older image still works after upgrading; setting it here means a freshly built
# image is correct on its own.
RUN git config --system --add safe.directory /work

# A fresh container has no git identity, and git refuses to commit without one,
# so the publish step of an otherwise green run fails with "Author identity
# unknown". The factory is the author; the human's attribution comes from
# merging the PR. The backend applies this at provision time as well, so an
# older image still works after upgrading the CLI.
RUN git config --system user.name "ghostrail" \
 && git config --system user.email "ghostrail@users.noreply.github.com"

WORKDIR /work
