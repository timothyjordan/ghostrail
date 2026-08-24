import { dirname } from "node:path";

/**
 * Why an update that npm reported as successful left the version unchanged.
 *
 * There is more than one reason, which is the whole point. The code used to
 * know one and assert it unconditionally, printing the two paths that disprove
 * it directly above the claim and sending the operator to look for a second
 * node install that did not exist.
 */

/** Where npm installs, and which binary the shell resolves. Either may be unknown. */
export interface InstallLocations {
  /** `npm root -g`, e.g. `/usr/local/lib/node_modules`. */
  npmRoot?: string;
  /** `which ghostrail`, e.g. `/usr/local/bin/ghostrail`. */
  which?: string;
}

export type StalledUpdate =
  /** npm wrote to a prefix that is not the one PATH resolves. */
  | { kind: "split-install" }
  /** One prefix, so npm installed a version older than the one we resolved. */
  | { kind: "stale-registry" }
  /** Not enough was learned about the machine to say. */
  | { kind: "unknown" };

/**
 * The install prefix a path belongs to.
 *
 * npm's global root and its bin directory are siblings, not nested:
 * `<prefix>/lib/node_modules` and `<prefix>/bin/ghostrail`. So the two agree
 * when their grandparents match, and a naive "does the binary live under the
 * root" check would call every healthy install a split one.
 */
function prefixOf(path: string): string {
  return dirname(dirname(path));
}

/**
 * Which explanation the evidence actually supports.
 *
 * The split-install answer requires the two prefixes to differ. When they
 * agree it is disproved, and what is left is that `npm install` resolved the
 * moving `latest` tag from a cached packument while `npm view` read the
 * registry: minutes after a publish the two genuinely disagree, npm exits 0,
 * and it has reinstalled the version already present.
 */
export function diagnoseStalledUpdate(locations: InstallLocations): StalledUpdate {
  const { npmRoot, which } = locations;
  if (npmRoot === undefined || which === undefined) return { kind: "unknown" };
  return prefixOf(npmRoot) === prefixOf(which)
    ? { kind: "stale-registry" }
    : { kind: "split-install" };
}

/**
 * What to tell the operator, as lines without their trailing newlines.
 *
 * The locations are printed for the split-install case, where they are the
 * whole answer, and withheld otherwise: two agreeing paths under a claim they
 * contradict is what made the original message actively misleading.
 */
export function describeStalledUpdate(options: {
  current: string;
  /** The version resolved from the registry, when one was learned. */
  wanted?: string;
  locations: InstallLocations;
}): string[] {
  const { current, wanted, locations } = options;
  if (wanted === undefined) {
    // Nothing was learned about what should have been installed, so nothing can
    // be concluded either. The locations still go out: they are the likeliest
    // cause, and the hedged wording is honest about not knowing.
    return [
      `could not determine the latest version; ghostrail is still ${oneLine(current)}`,
      ...locationLines(locations),
      "If those disagree, you have more than one node version and the update landed under a different one.",
    ];
  }

  const diagnosis = diagnoseStalledUpdate(locations);
  if (diagnosis.kind === "stale-registry") {
    return [
      `npm exited 0 but ghostrail is still ${oneLine(current)}, not ${oneLine(wanted)}.`,
      "npm resolved `latest` from its cache while the registry already had the newer one,",
      "which happens for a few minutes after a release. Install the exact version:",
      `  npm install -g ghostrail@${oneLine(wanted)}`,
    ];
  }

  return [
    `still on ${oneLine(current)} after updating; ${oneLine(wanted)} went somewhere else`,
    ...locationLines(locations),
    diagnosis.kind === "split-install"
      ? "Those disagree: you have more than one node version, and the update landed under a different one."
      : "If those disagree, you have more than one node version and the update landed under a different one.",
  ];
}

/**
 * Flatten a value onto one line.
 *
 * These lines go to a terminal one per line, and a caller prefixes each. A
 * newline smuggled through a version string or a path would break out of that
 * framing and print as an unindented line the caller never wrote. Same reasoning
 * as `oneLine` in the unit renderer: a value entering a line-oriented format
 * gets flattened at the boundary, not trusted to behave.
 */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

/** The two locations, each omitted when it could not be learned. */
function locationLines(locations: InstallLocations): string[] {
  return [
    ...(locations.npmRoot === undefined
      ? []
      : [`npm installs into: ${oneLine(locations.npmRoot)}`]),
    ...(locations.which === undefined ? [] : [`your shell runs:   ${oneLine(locations.which)}`]),
  ];
}
