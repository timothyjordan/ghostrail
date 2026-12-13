import { type Key, emitKeypressEvents } from "node:readline";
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

/** One selectable row in an interactive multiselect checklist. */
export interface MultiSelectItem<K extends string = string> {
  id: K;
  label: string;
  detail?: string;
  selected: boolean;
}

/** Pure state of an interactive multiselect checklist. */
export interface MultiSelectState<K extends string = string> {
  items: MultiSelectItem<K>[];
  cursor: number;
  status: "active" | "confirmed" | "cancelled";
}

/** Logical key actions handled by {@link reduceMultiSelect}. */
export type MultiSelectKey = "up" | "down" | "space" | "toggle_all" | "enter" | "cancel";

/**
 * Pure state transition for a multiselect checklist. Never mutates `state` or
 * its items. Once confirmed or cancelled, further keys are ignored.
 */
export function reduceMultiSelect<K extends string>(
  state: MultiSelectState<K>,
  key: MultiSelectKey,
): MultiSelectState<K> {
  if (state.status !== "active") return state;

  if (key === "enter") {
    return { ...state, items: state.items.map((item) => ({ ...item })), status: "confirmed" };
  }
  if (key === "cancel") {
    return { ...state, items: state.items.map((item) => ({ ...item })), status: "cancelled" };
  }

  const count = state.items.length;
  if (count === 0) return state;

  const cursor = ((state.cursor % count) + count) % count;

  if (key === "up") {
    return {
      ...state,
      items: state.items.map((item) => ({ ...item })),
      cursor: (cursor - 1 + count) % count,
    };
  }
  if (key === "down") {
    return {
      ...state,
      items: state.items.map((item) => ({ ...item })),
      cursor: (cursor + 1) % count,
    };
  }
  if (key === "space") {
    return {
      ...state,
      cursor,
      items: state.items.map((item, idx) =>
        idx === cursor ? { ...item, selected: !item.selected } : { ...item },
      ),
    };
  }
  // toggle_all: select all if any item is unselected; otherwise unselect all.
  const selectAll = state.items.some((item) => !item.selected);
  return {
    ...state,
    cursor,
    items: state.items.map((item) => ({ ...item, selected: selectAll })),
  };
}

/** Render a multiselect checklist frame (no trailing newline). Pure. */
export function renderMultiSelect<K extends string>(
  title: string,
  state: MultiSelectState<K>,
): string {
  const maxLabel = state.items.reduce((max, item) => Math.max(max, item.label.length), 0);
  const rows = state.items.map((item, idx) => {
    const pointer = idx === state.cursor ? ">" : " ";
    const box = item.selected ? "[x]" : "[ ]";
    if (item.detail !== undefined && item.detail.length > 0) {
      return `${pointer} ${box} ${item.label.padEnd(maxLabel)}  ${item.detail}`;
    }
    return `${pointer} ${box} ${item.label}`;
  });
  return [title, ...rows, "  (up/down move, space toggle, a all, enter confirm, q cancel)"].join(
    "\n",
  );
}

/** Map a Node readline keypress event to a logical {@link MultiSelectKey}. */
export function mapKeypressToMultiSelectKey(
  str: string | undefined,
  key: Key | undefined,
): MultiSelectKey | undefined {
  if (key?.ctrl === true && key.name === "c") return "cancel";
  if (key?.name === "escape" || key?.name === "q" || str === "q") return "cancel";
  if (key?.name === "return" || key?.name === "enter") return "enter";
  if (key?.name === "up" || key?.name === "k" || str === "k") return "up";
  if (key?.name === "down" || key?.name === "j" || str === "j") return "down";
  if (key?.name === "space" || str === " ") return "space";
  if (key?.name === "a" || str === "a") return "toggle_all";
  return undefined;
}

/**
 * Interactive multiselect prompt. Returns the confirmed IDs (possibly empty),
 * or `undefined` if the user cancelled. Injectable so tests never read stdin.
 */
export type MultiSelectAsker = <K extends string>(
  title: string,
  items: readonly MultiSelectItem<K>[],
) => Promise<K[] | undefined>;

/**
 * Truncate each line of a rendered frame to fit within a single terminal row
 * (`columns - 1` chars) so ANSI cursor-up redraws never drift when a detail
 * path is wider than the terminal. Pure.
 */
export function fitFrameToWidth(frame: string, columns: number | undefined): string {
  if (columns === undefined || !Number.isFinite(columns) || columns < 2) return frame;
  const maxWidth = Math.floor(columns) - 1;
  return frame
    .split("\n")
    .map((line) => {
      if (line.length <= maxWidth) return line;
      if (maxWidth <= 3) return line.slice(0, maxWidth);
      return `${line.slice(0, maxWidth - 3)}...`;
    })
    .join("\n");
}

/**
 * Render an interactive raw-mode multiselect checklist on stdin/stdout.
 * Always restores raw mode, listeners, and cursor visibility on exit.
 */
export const askMultiSelectOnTerminal: MultiSelectAsker = async <K extends string>(
  title: string,
  items: readonly MultiSelectItem<K>[],
): Promise<K[] | undefined> => {
  if (items.length === 0) return [];
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    return items.filter((item) => item.selected).map((item) => item.id);
  }

  let state: MultiSelectState<K> = {
    items: items.map((item) => ({ ...item })),
    cursor: 0,
    status: "active",
  };

  emitKeypressEvents(process.stdin);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();

  let renderedLines = 0;
  const draw = (): void => {
    const frame = fitFrameToWidth(renderMultiSelect(title, state), process.stdout.columns);
    if (renderedLines > 0) {
      process.stdout.write(`\x1b[${renderedLines}A\r\x1b[J`);
    }
    process.stdout.write(`${frame}\n`);
    renderedLines = frame.split("\n").length;
  };

  process.stdout.write("\x1b[?25l");
  draw();

  return new Promise<K[] | undefined>((resolve) => {
    let settled = false;
    const finish = (value: K[] | undefined): void => {
      if (settled) return;
      settled = true;
      process.stdin.off("keypress", onKeypress);
      process.stdin.off("end", onClose);
      process.stdin.off("close", onClose);
      try {
        process.stdin.setRawMode(wasRaw ?? false);
      } catch {
        // Ignore if stdin closed before cleanup.
      }
      process.stdin.pause();
      process.stdout.write("\x1b[?25h");
      resolve(value);
    };

    const onClose = (): void => {
      finish(undefined);
    };

    const onKeypress = (str: string | undefined, key: Key | undefined): void => {
      const action = mapKeypressToMultiSelectKey(str, key);
      if (action === undefined) return;
      state = reduceMultiSelect(state, action);
      draw();
      if (state.status === "confirmed") {
        finish(state.items.filter((item) => item.selected).map((item) => item.id));
      } else if (state.status === "cancelled") {
        finish(undefined);
      }
    };

    process.stdin.on("keypress", onKeypress);
    process.stdin.once("end", onClose);
    process.stdin.once("close", onClose);
  });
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

/** Copy-pasteable prompt for continuing setup inside a coding agent after install. */
export const INSTALL_AGENT_NEXT_STEP_PROMPT =
  "Use /ghostrail to walk me through setting up Ghostrail in this repo.";

/** Command-line commands for continuing setup in a repository after install. */
export const INSTALL_CLI_NEXT_STEPS: readonly string[] = [
  "ghostrail init code && ghostrail doctor",
  "ghostrail start --interval 5m",
];

/**
 * Render the post-install next steps block offering both the coding-agent
 * prompt and the command-line quickstart (without repeating the install step).
 * Pure: performs no I/O and returns the block without leading or trailing blank
 * lines so the caller controls spacing.
 */
export function renderInstallNextSteps(): string {
  return [
    "Next steps:",
    "",
    "  Option 1: Continue in your coding agent (Claude Code, Cursor, Codex, Antigravity)",
    "    Paste this prompt in your repo:",
    `    ${INSTALL_AGENT_NEXT_STEP_PROMPT}`,
    "",
    "  Option 2: Continue on the command line",
    "    From your repo, run:",
    ...INSTALL_CLI_NEXT_STEPS.map((cmd) => `    ${cmd}`),
  ].join("\n");
}
