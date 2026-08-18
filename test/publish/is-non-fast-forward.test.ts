import { describe, expect, it } from "vitest";
import { isNonFastForward } from "../../src/publish/githost.js";

/**
 * Spec (GitHubPublisher):
 *   "Recognize a non-fast-forward rejection from the wording git actually uses,
 *    including the `! [rejected]` marker, `non-fast-forward`, `fetch first`, and
 *    `Updates were rejected because the remote contains work that you do not
 *    have locally`."
 *   "When the push fails for any other reason (no matching remote, permission
 *    denied, network failure), `openPullRequest` rejects with git's own output
 *    and never force-pushes."
 *
 * The oracle here is git's real output on both sides: a non-fast-forward
 * rejection is true, every other push failure is false.
 */

interface Case {
  readonly name: string;
  readonly output: string;
}

const nonFastForwardCases: readonly Case[] = [
  {
    name: "the full multi-line rejection block git prints (fetch first)",
    output: [
      "To github.com:owner/repo.git",
      " ! [rejected]        ghostrail/tj-1515 -> ghostrail/tj-1515 (fetch first)",
      "error: failed to push some refs to 'github.com:owner/repo.git'",
      "hint: Updates were rejected because the remote contains work that you do",
      "hint: not have locally. This is usually caused by another repository pushing",
      "hint: to the same ref. If you want to integrate the remote changes, use",
      "hint: 'git pull' before pushing again.",
      "hint: See the 'Note about fast-forwards' in 'git push --help' for details.",
    ].join("\n"),
  },
  {
    name: "the full multi-line rejection block git prints (non-fast-forward)",
    output: [
      "To https://github.com/owner/repo.git",
      " ! [rejected]        main -> main (non-fast-forward)",
      "error: failed to push some refs to 'https://github.com/owner/repo.git'",
      "hint: Updates were rejected because the tip of your current branch is behind",
      "hint: its remote counterpart. Integrate the remote changes (e.g.",
      "hint: 'git pull ...') before pushing again.",
      "hint: See the 'Note about fast-forwards' in 'git push --help' for details.",
    ].join("\n"),
  },
  {
    name: "the bare `! [rejected]` marker with (fetch first)",
    output: " ! [rejected]        work -> work (fetch first)",
  },
  {
    name: "the bare `! [rejected]` marker with (non-fast-forward)",
    output: " ! [rejected]        work -> work (non-fast-forward)",
  },
  {
    name: "the remote-contains-work hint on its own",
    output:
      "hint: Updates were rejected because the remote contains work that you do not have locally.",
  },
  {
    name: "the hint wrapped across lines the way git wraps it",
    output: [
      "hint: Updates were rejected because the remote contains work that you do",
      "hint: not have locally.",
    ].join("\n"),
  },
  {
    name: "git's wording in a different case (git versions and remotes vary)",
    output: " ! [REJECTED]        work -> work (NON-FAST-FORWARD)",
  },
  {
    name: "the remote-contains-work hint in a different case",
    output: "UPDATES WERE REJECTED BECAUSE THE REMOTE CONTAINS WORK THAT YOU DO NOT HAVE LOCALLY.",
  },
  {
    name: "a rejection buried in a longer, noisier output",
    output: [
      "Enumerating objects: 12, done.",
      "Counting objects: 100% (12/12), done.",
      "Delta compression using up to 8 threads",
      "Compressing objects: 100% (7/7), done.",
      "Writing objects: 100% (7/7), 1.21 KiB | 1.21 MiB/s, done.",
      "Total 7 (delta 4), reused 0 (delta 0), pack-reused 0",
      "remote: Resolving deltas: 100% (4/4), completed with 4 local objects.",
      "To github.com:owner/repo.git",
      " ! [rejected]        ghostrail/tj-1600 -> ghostrail/tj-1600 (fetch first)",
      "error: failed to push some refs to 'github.com:owner/repo.git'",
      "hint: Updates were rejected because the remote contains work that you do",
      "hint: not have locally.",
      "",
      "warning: some other unrelated noise on the way out",
    ].join("\n"),
  },
];

const otherFailureCases: readonly Case[] = [
  {
    name: "no matching remote",
    output: [
      "fatal: 'origin' does not appear to be a git repository",
      "fatal: Could not read from remote repository.",
      "",
      "Please make sure you have the correct access rights",
      "and the repository exists.",
    ].join("\n"),
  },
  {
    name: "permission denied",
    output: [
      "remote: Permission to owner/repo.git denied to some-user.",
      "fatal: unable to access 'https://github.com/owner/repo.git/': The requested URL returned error: 403",
    ].join("\n"),
  },
  {
    name: "network failure",
    output:
      "fatal: unable to access 'https://github.com/owner/repo.git/': Could not resolve host: github.com",
  },
  {
    name: "src refspec does not match any",
    output: [
      "error: src refspec ghostrail/tj-1515 does not match any",
      "error: failed to push some refs to 'github.com:owner/repo.git'",
    ].join("\n"),
  },
  {
    name: "everything up-to-date",
    output: "Everything up-to-date",
  },
  {
    name: "the empty string",
    output: "",
  },
  {
    name: "a pre-receive hook decline (a rejection, but not a non-fast-forward one)",
    output: [
      "remote: error: GH006: Protected branch update failed for refs/heads/main.",
      "To github.com:owner/repo.git",
      " ! [remote rejected] main -> main (pre-receive hook declined)",
      "error: failed to push some refs to 'github.com:owner/repo.git'",
    ].join("\n"),
  },
  {
    name: "a shallow-update rejection (a rejection, but not a non-fast-forward one)",
    output: [
      "To github.com:owner/repo.git",
      " ! [remote rejected] main -> main (shallow update not allowed)",
      "error: failed to push some refs to 'github.com:owner/repo.git'",
    ].join("\n"),
  },
];

describe("isNonFastForward", () => {
  describe("recognizes a non-fast-forward rejection", () => {
    for (const testCase of nonFastForwardCases) {
      it(`is true for ${testCase.name}`, () => {
        expect(isNonFastForward(testCase.output)).toBe(true);
      });
    }
  });

  describe("does not mistake other push failures for one", () => {
    for (const testCase of otherFailureCases) {
      it(`is false for ${testCase.name}`, () => {
        expect(isNonFastForward(testCase.output)).toBe(false);
      });
    }
  });

  it("does not depend on trailing whitespace or a trailing newline", () => {
    const rejection = " ! [rejected]        work -> work (fetch first)\n";
    expect(isNonFastForward(rejection)).toBe(true);
    expect(isNonFastForward(rejection.trim())).toBe(true);
  });

  it("does not fire on prose that merely mentions pushing", () => {
    expect(isNonFastForward("hint: use 'git pull' before pushing again")).toBe(false);
  });
});
