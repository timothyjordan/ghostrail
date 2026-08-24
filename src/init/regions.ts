/**
 * Managed and editable regions in a scaffolded prompt (TJ-1539). See
 * `specs/prompt-regions.spec.md`.
 *
 * A prompt used to be one blob with one hash, so a single reworded sentence
 * forfeited every later template improvement to that file. Marking the parts
 * ghostrail owns, and hashing each independently, lets `--update` rewrite those
 * in place and leave the rest alone. No baseline *content* is needed: ghostrail
 * owns the region outright, so what it currently says is irrelevant to
 * producing what it should say.
 *
 * Everything here is pure and takes text, so the merge is testable without a
 * filesystem, a git repo, or a scaffolded template.
 */

import { hashContent } from "./template.js";

/** One `<!-- ghostrail:managed id="..." -->` block. */
export interface ManagedRegion {
  id: string;
  /** Text between the markers, exclusive of both. */
  body: string;
  /** Offset of the opening marker. */
  start: number;
  /** Offset just past the closing marker. */
  end: number;
}

export type RegionParse = { ok: true; regions: ManagedRegion[] } | { ok: false; error: string };

/**
 * The markers. An HTML comment because the agent reads this file as its prompt,
 * and a marker must not read as an instruction to it. The shape matches
 * `GHOSTRAIL_MARKER` already used on PR and comment bodies.
 */
const OPEN = /<!--\s*ghostrail:managed\s+id="([^"]*)"\s*-->/g;
const CLOSE = /<!--\s*\/ghostrail:managed\s*-->/g;

/** Ids are matched across versions, so they are restricted to one stable shape. */
const VALID_ID = /^[a-z0-9][a-z0-9-]*$/;

interface Marker {
  kind: "open" | "close";
  id: string;
  start: number;
  end: number;
}

/** Every marker in the text, in the order they appear. */
function scanMarkers(text: string): Marker[] {
  const markers: Marker[] = [];
  for (const match of text.matchAll(OPEN)) {
    markers.push({
      kind: "open",
      id: match[1] as string,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  for (const match of text.matchAll(CLOSE)) {
    markers.push({ kind: "close", id: "", start: match.index, end: match.index + match[0].length });
  }
  return markers.sort((a, b) => a.start - b.start);
}

/**
 * Every managed region in the text, in document order.
 *
 * A malformed file is an error rather than a partial parse: the caller's only
 * safe response is to write nothing and fall back to the signal report, and it
 * cannot make that choice from a region list that silently dropped something.
 */
export function parseRegions(text: string): RegionParse {
  const regions: ManagedRegion[] = [];
  const seen = new Set<string>();
  let open: Marker | undefined;

  for (const marker of scanMarkers(text)) {
    if (marker.kind === "open") {
      if (open !== undefined) {
        return {
          ok: false,
          error: `region "${open.id}" is not closed before "${marker.id}" opens`,
        };
      }
      if (!VALID_ID.test(marker.id)) {
        return { ok: false, error: `region id "${marker.id}" is not [a-z0-9][a-z0-9-]*` };
      }
      if (seen.has(marker.id)) return { ok: false, error: `duplicate region id "${marker.id}"` };
      seen.add(marker.id);
      open = marker;
      continue;
    }
    if (open === undefined) return { ok: false, error: "a managed region closes without opening" };
    regions.push({
      id: open.id,
      body: text.slice(open.end, marker.start),
      start: open.start,
      end: marker.end,
    });
    open = undefined;
  }

  if (open !== undefined) return { ok: false, error: `region "${open.id}" is never closed` };
  return { ok: true, regions };
}

/**
 * sha256 per region body, keyed by id.
 *
 * The body, not the block: hashing the markers too would make re-indenting a
 * marker line read as an edit to text the repo never touched.
 */
export function regionHashes(regions: ManagedRegion[]): Record<string, string> {
  // Null prototype on purpose. Ids are free-form text from a template, and
  // `hashes["__proto__"] = h` on a plain object silently sets the prototype
  // instead of recording the hash, losing that region's baseline. It also stops
  // a lookup for an unrecorded id like `constructor` from returning an
  // inherited function that reads as a value.
  const hashes: Record<string, string> = Object.create(null);
  for (const region of regions) hashes[region.id] = hashContent(region.body);
  return hashes;
}

export interface RegionMerge {
  /** The file's new text. Strictly equal to `current` when nothing was written. */
  text: string;
  /** Ids rewritten from the template. */
  updated: string[];
  /** Ids the template has, this file lacked, and that were placed. */
  inserted: string[];
  /** Ids left alone because the repo edited them. */
  conflicted: string[];
  /** Ids the template has that could not be anchored anywhere. */
  unplaceable: string[];
  /** Hashes to record: written regions and already-current ones only. */
  hashes: Record<string, string>;
}

/** An edit to apply to `current`, resolved before anything is spliced. */
interface Splice {
  start: number;
  end: number;
  text: string;
  /** Position in template order, used only to break offset ties. */
  order: number;
}

/**
 * Where a region the repo lacks should go, anchored on the regions it does
 * have. Line numbers and headings are no use here: the editable text around a
 * region is exactly what a customized repo has rewritten. Region order is the
 * only structure both copies still share.
 *
 * Returns the offset to insert at, or undefined when this file shares no
 * managed region with the template and there is nothing to anchor on.
 */
function placementFor(
  missing: string,
  templateOrder: string[],
  byId: Map<string, ManagedRegion>,
): { at: number; after: boolean } | undefined {
  const index = templateOrder.indexOf(missing);

  for (let i = index - 1; i >= 0; i--) {
    const anchor = byId.get(templateOrder[i] as string);
    if (anchor !== undefined) return { at: anchor.end, after: true };
  }
  for (let i = index + 1; i < templateOrder.length; i++) {
    const anchor = byId.get(templateOrder[i] as string);
    if (anchor !== undefined) return { at: anchor.start, after: false };
  }
  return undefined;
}

/** The template's full block for a region, markers included. */
function blockFor(template: string, region: ManagedRegion): string {
  return template.slice(region.start, region.end);
}

/**
 * Merge the template's managed regions into `current`, leaving every editable
 * byte untouched.
 *
 * `recorded` is the per-region baseline from the manifest. A region with
 * nothing recorded is treated as conflicted, not as up to date: a repo adopted
 * with no manifest has no proof any region is untouched, and guessing toward
 * writing is the one mistake this must not make.
 *
 * Returns `{ error }` when either side is malformed. The caller writes nothing
 * and falls back to the signal report, which is always available and safe.
 */
export function mergeRegions(
  current: string,
  template: string,
  recorded: Record<string, string> | undefined,
): RegionMerge | { error: string } {
  const templateParse = parseRegions(template);
  if (!templateParse.ok) return { error: `template: ${templateParse.error}` };
  const currentParse = parseRegions(current);
  if (!currentParse.ok) return { error: currentParse.error };

  const byId = new Map(currentParse.regions.map((region) => [region.id, region]));
  const templateOrder = templateParse.regions.map((region) => region.id);

  if (currentParse.regions.length === 0) {
    // A file scaffolded before regions existed. There is nothing to anchor an
    // insertion to, and nothing here is evidence of anything, so this is not a
    // finding: it is the migration case. Reporting every template region as
    // unplaceable would put three lines of noise on every prompt of every repo
    // that exists today. Say nothing and let the signal report do its job.
    return {
      text: current,
      updated: [],
      inserted: [],
      conflicted: [],
      unplaceable: [],
      hashes: {},
    };
  }

  const merge: RegionMerge = {
    text: current,
    updated: [],
    inserted: [],
    conflicted: [],
    unplaceable: [],
    hashes: Object.create(null),
  };
  const splices: Splice[] = [];

  for (const wanted of templateParse.regions) {
    const mine = byId.get(wanted.id);

    if (mine === undefined) {
      if (recorded === undefined) {
        // Nothing is recorded for this file, so nothing about it is provable,
        // including whether the repo removed this section deliberately. An
        // insert is still a write, and `--update` writes only what it can
        // prove. Already-current regions below are still hashed, so adopting a
        // baseline once makes the next run able to merge.
        merge.conflicted.push(wanted.id);
        continue;
      }
      const spot = placementFor(wanted.id, templateOrder, byId);
      if (spot === undefined) {
        merge.unplaceable.push(wanted.id);
        continue;
      }
      const block = blockFor(template, wanted);
      splices.push({
        start: spot.at,
        end: spot.at,
        text: spot.after ? `\n\n${block}` : `${block}\n\n`,
        order: splices.length,
      });
      merge.inserted.push(wanted.id);
      merge.hashes[wanted.id] = hashContent(wanted.body);
      continue;
    }

    if (mine.body === wanted.body) {
      // Already current, however it got that way: scaffolded, or ported by hand
      // after an earlier run reported it. Recording the hash is what lets a
      // resolved conflict go quiet instead of being reported forever.
      merge.hashes[mine.id] = hashContent(mine.body);
      continue;
    }

    // Own properties only: `recorded` comes from parsed JSON, so an id like
    // `constructor` would otherwise find an inherited function and be compared
    // against a hash string.
    const baseline =
      recorded !== undefined && Object.hasOwn(recorded, mine.id) ? recorded[mine.id] : undefined;
    if (baseline !== undefined && baseline === hashContent(mine.body)) {
      splices.push({
        start: mine.start,
        end: mine.end,
        text: blockFor(template, wanted),
        order: splices.length,
      });
      merge.updated.push(mine.id);
      merge.hashes[mine.id] = hashContent(wanted.body);
      continue;
    }

    // Edited here, or never recorded. Left alone, and deliberately not
    // recorded: recording it would make the edit look like the baseline, and
    // the next run would overwrite it silently.
    merge.conflicted.push(mine.id);
  }

  // Right to left, so an earlier splice cannot shift a later one's offsets.
  //
  // Ties matter, in two ways.
  //
  // Inserting a region *before* an anchor that is itself being rewritten puts a
  // zero-width splice at the same offset as that rewrite. The insertion must go
  // second, or it lands inside text the rewrite then replaces from stale
  // offsets, which corrupts the file rather than merging it. Longer range first
  // orders those two.
  //
  // Two regions missing from the same anchor produce two zero-width splices at
  // one offset. Applying them in template order would emit them backwards, so
  // for an exact tie the later region goes first and the earlier one lands in
  // front of it.
  splices.sort((a, b) => b.start - a.start || b.end - a.end || b.order - a.order);
  for (const splice of splices) {
    merge.text = merge.text.slice(0, splice.start) + splice.text + merge.text.slice(splice.end);
  }

  return merge;
}
