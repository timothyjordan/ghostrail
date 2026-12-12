import { createInterface } from "node:readline/promises";

/**
 * Read one line of a yes/no answer.
 *
 * Empty input takes the default, which is what makes `[y/N]` and `[Y/n]` mean
 * what their capitalized letter advertises. Anything unrecognized takes the
 * default too: a prompt during an install must never become a trap, and both
 * things we ask about are safe either way.
 */
export function interpretAnswer(input: string, defaultYes: boolean): boolean {
  const answer = input.trim().toLowerCase();
  if (answer === "y" || answer === "yes") return true;
  if (answer === "n" || answer === "no") return false;
  return defaultYes;
}

/** Asks a yes/no question on the terminal. Injectable so tests never read stdin. */
export type Asker = (question: string, defaultYes: boolean) => Promise<boolean>;

/** Ask on stdin/stdout, closing the readline interface whatever happens. */
export const askOnTerminal: Asker = async (question, defaultYes) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultYes ? "[Y/n]" : "[y/N]";
    return interpretAnswer(await rl.question(`${question} ${suffix} `), defaultYes);
  } finally {
    rl.close();
  }
};

/**
 * The optional setup steps `install` can run.
 * For `secrets` and `start`, `undefined` means "ask on a TTY".
 * For `image`, only an explicit `--image` builds; `undefined` skips without prompting.
 */
export interface InstallOffers {
  image: boolean | undefined;
  secrets: boolean | undefined;
  /** Keep the registered ghostrails running as services. */
  start: boolean | undefined;
}

/**
 * Parse `--image`/`--no-image`, `--secrets`/`--no-secrets`, and
 * `--start`/`--no-start`. A negative flag wins over a positive one whatever the
 * order, so a scripted `--no-image` cannot be undone by a stray `--image`.
 * Unset stays `undefined`, which is "no preference stated" rather than a
 * refusal.
 */
export function parseInstallOffers(argv: readonly string[]): InstallOffers {
  const decide = (yes: string, no: string): boolean | undefined => {
    if (argv.includes(no)) return false;
    if (argv.includes(yes)) return true;
    return undefined;
  };
  return {
    image: decide("--image", "--no-image"),
    secrets: decide("--secrets", "--no-secrets"),
    start: decide("--start", "--no-start"),
  };
}
