import { type Server, type ServerResponse, createServer } from "node:http";
import { homedir } from "node:os";
import process from "node:process";
import {
  READ_ONLY_WRITE_ERROR,
  isLoopback,
  isLoopbackHost,
  normalizeToken,
} from "../board/server.js";
import { resolveStateDir } from "../factory/state.js";
import type { Ghostrail } from "../global/registry.js";
import { repoStateDir } from "../global/state-dir.js";
import { readTickState } from "../loop/next-tick.js";
import { readLog } from "../loop/tick-log.js";
import type { PrStatus } from "../publish/githost.js";
import type { CiFixQueueStore } from "../respond/ci-fix-queue.js";
import { MERGE_COMMAND_PHRASE } from "../respond/select.js";
import type { RunRow } from "../store/events.js";
import { FileStore } from "../store/file-store.js";
import type { RunStore } from "../store/port.js";
import { DASHBOARD_PAGE_HTML } from "./page.js";
import { REVIEW_PAGE_HTML } from "./review-page.js";
import {
  isCrossOriginWrite,
  parseArtifactHash,
  parseDashboardRoute,
  parseDetailQuery,
  parseGhostrailQuery,
  parseLogLimit,
  parseRunPageQuery,
  parseWatchUpdate,
} from "./routes.js";

/** How a ghostrail stands on disk, mirroring what `status` reports. */
export type GhostrailHealth = "ok" | "no config" | "missing";

/** One row of the dashboard: registry entry plus everything observed about it. */
export interface GhostrailView extends Ghostrail {
  health: GhostrailHealth;
  /** Live unit state, e.g. `active`. `unknown` when no manager could be asked. */
  state: string;
  /** Whether this ghostrail has `[release]` configured, gating the release button. */
  releaseEnabled: boolean;
  /**
   * Most recent runs from this repo's state, newest first.
   *
   * Whole rows. The four fields this used to copy off each row were the only
   * thing standing between the dashboard and a detail panel, and narrowing them
   * saved nothing: `collectViews` has already read and sliced the rows by the
   * time it gets here (TJ-1640).
   */
  runs: RunRow[];
}

/** Everything the server needs, injected so it can be driven without a machine. */
export interface DashboardDeps {
  /** The registry, or undefined when it could not be parsed. */
  readRegistry(): Promise<Ghostrail[] | undefined>;
  writeRegistry(entries: readonly Ghostrail[]): Promise<void>;
  health(path: string): Promise<GhostrailHealth>;
  /**
   * Whether this ghostrail has `[release]` configured. Required, like
   * `health`: reading a repo's own config needs no credentials, so there is no
   * "machine with no gh" case to make this optional for.
   */
  releaseEnabled(path: string): Promise<boolean>;
  /**
   * Live display name for a ghostrail, read from its config with fallback to
   * the registry's recorded name. Optional so tests without a filesystem can
   * omit it and keep `entry.name`.
   */
  displayName?(entry: Ghostrail): Promise<string>;
  /** Live unit state per ghostrail path. */
  states(entries: readonly Ghostrail[]): Promise<Map<string, string>>;
  /**
   * Where this ghostrail's runs are, resolved the way a run resolves it.
   *
   * Injected rather than worked out here because it is the one thing the
   * dashboard and the watcher must agree on, and the way they stopped agreeing
   * was each working it out for itself.
   */
  stateDir(entry: Ghostrail): Promise<string>;
  /**
   * One ghostrail's run store. Defaults to a file store over `stateDir`, which
   * is what every real caller wants; injectable so the detail routes can be
   * driven without a filesystem.
   *
   * It goes through `stateDir` rather than working the path out for itself,
   * because that is the mistake TJ-1639 fixed: two places deriving one
   * directory is how the dashboard ended up reading an empty one.
   */
  store?(entry: Ghostrail): RunStore;
  /**
   * Live PR and CI status for a PR in one ghostrail's repo.
   *
   * It takes the entry and not just the number because the dashboard spans
   * repos, and a PR number means nothing without one. Optional for the same
   * reason the board's `gitHost` is: a dashboard on a machine with no `gh` and
   * no credentials serves everything else unchanged and reports PR status as
   * unavailable, rather than failing or refusing to start.
   */
  prStatus?(entry: Ghostrail, prNumber: number): Promise<PrStatus>;
  /**
   * Where a "Fix CI" click queues a PR number for that ghostrail's next
   * respond tick. Resolved through the entry, the same as `store` and
   * `prStatus`: the dashboard spans repos, and a PR number means nothing
   * without knowing which one. Async, like `prStatus` and unlike `store`,
   * because building it means resolving the ghostrail's state directory, which
   * `defaultStateDir` cannot always do synchronously. Without it,
   * `/api/queue-ci-fix` refuses the request rather than claiming a request it
   * cannot actually queue.
   */
  ciFixQueue?(entry: Ghostrail): Promise<CiFixQueueStore>;
  /**
   * Post the resolve-conflicts-and-merge trigger comment to a PR in one
   * ghostrail's repo, the way `/api/merge` does for the review page's and the
   * twirl-down panel's button.
   *
   * Takes the entry, not just the PR number, for the same reason `prStatus`
   * does. Optional for the same reason too: a dashboard on a machine with no
   * `gh` and no credentials serves everything else unchanged and answers the
   * route with 503 rather than failing to start.
   */
  mergeTrigger?(entry: Ghostrail, prNumber: number): Promise<void>;
  /**
   * Queue a release for one ghostrail's repo: the local file write plus store
   * event `requestRelease` does, the way `/api/release` triggers it. Optional
   * for the same reason `mergeTrigger` is, though the real implementation
   * never omits it — queuing a request needs no `gh` and no credentials.
   */
  releaseTrigger?(entry: Ghostrail): Promise<{ runId: string }>;
}

export interface DashboardOptions {
  bind?: string;
  /** When set, every request must present it. Inherited from the board's behaviour. */
  token?: string;
  /**
   * Permit a non-loopback bind with no token. Off by default, and only ever set
   * from an explicit `--no-token`. Serving this unauthenticated exposes run
   * history and hands anyone who can reach the host a route that rewrites which
   * ghostrails run.
   */
  allowNoToken?: boolean;
}

/** How many runs to show per ghostrail. Enough to see recent activity, not a log. */
const RUNS_PER_GHOSTRAIL = 5;

/**
 * The comment `/api/merge` posts. It carries `MERGE_COMMAND_PHRASE` (see
 * `src/respond/select.ts`) as a plain substring, worded the way a human
 * typing the instruction would word it, and deliberately carries no ghostrail
 * marker: the next respond pass has to read it as fresh human feedback, not
 * filter it out as ghostrail's own.
 */
export const MERGE_TRIGGER_COMMENT = `${
  MERGE_COMMAND_PHRASE.charAt(0).toUpperCase() + MERGE_COMMAND_PHRASE.slice(1)
}, requested from the ghostrail dashboard.`;

/**
 * One ghostrail's store: the dep when it was supplied, otherwise a file store
 * over the directory `stateDir` resolved.
 *
 * Every read goes through here, the listing and both detail routes, so nothing
 * in this server can disagree with anything else about where a ghostrail's
 * history lives. That agreement is the whole point: TJ-1639 was two places
 * deriving one directory and reaching different answers.
 */
async function storeFor(deps: DashboardDeps, entry: Ghostrail): Promise<RunStore> {
  if (deps.store !== undefined) return deps.store(entry);
  return new FileStore(await deps.stateDir(entry));
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("request body too large");
  }
}

/** Read a request body, rejecting once it exceeds the byte limit. */
async function readBody(req: NodeJS.ReadableStream, limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > limit) throw new PayloadTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Assemble the view for every registered ghostrail. */
export async function collectViews(
  deps: DashboardDeps,
  entries: readonly Ghostrail[],
): Promise<GhostrailView[]> {
  const states = await deps.states(entries);
  const views: GhostrailView[] = [];
  for (const entry of entries) {
    const health = await deps.health(entry.path);
    // A ghostrail with no state yet is still a ghostrail; it just has
    // nothing to report. Never let a missing store turn a row into an error.
    let runs: GhostrailView["runs"] = [];
    if (health === "ok") {
      try {
        runs = (await (await storeFor(deps, entry)).listRuns({})).slice(0, RUNS_PER_GHOSTRAIL);
      } catch {
        runs = [];
      }
    }
    const releaseEnabled = health === "ok" && (await deps.releaseEnabled(entry.path));
    const name = deps.displayName === undefined ? entry.name : await deps.displayName(entry);
    views.push({
      ...entry,
      name,
      health,
      state: states.get(entry.path) ?? "unknown",
      releaseEnabled,
      runs,
    });
  }
  return views;
}

/**
 * The dashboard's HTTP server: one page, one listing, two read routes for a
 * single run's live PR status and its artifacts, and one write route that sets
 * a ghostrail's `watch` flag and does nothing else.
 *
 * It never starts or stops anything. `start` and the service units act on the
 * flag, which keeps process control off an HTTP surface: the worst a
 * compromised dashboard can do is change which ghostrails come up next time.
 */
export function createDashboardServer(deps: DashboardDeps, options: DashboardOptions = {}): Server {
  const bind = options.bind ?? "127.0.0.1";
  // Normalized with the board's own helper, not a copy of it. An empty token
  // satisfies "is auth configured" and then matches every request, so the
  // server looks authenticated while accepting everyone; the two servers
  // diverging on this rule is exactly how that got past once already.
  const token = normalizeToken(options.token);

  // The board refuses this for a read-only view. This surface can write, so
  // refusing it here is the least it can do.
  if (!isLoopback(bind) && token === undefined && options.allowNoToken !== true) {
    throw new Error(
      "a token is required to bind the dashboard to a non-loopback address (or pass --no-token to serve it unauthenticated)",
    );
  }

  const readOnlyUnauthenticated =
    !isLoopback(bind) && token === undefined && options.allowNoToken === true;

  // Serializes POST /api/watch read-modify-write cycles so concurrent toggles
  // cannot read the same stale registry and overwrite each other's updates.
  let watchQueue: Promise<void> = Promise.resolve();
  function enqueueWatch<T>(fn: () => Promise<T>): Promise<T> {
    const run = watchQueue.then(fn, fn);
    watchQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return createServer((req, res) => {
    void (async () => {
      if (isLoopback(bind) && !isLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { error: "forbidden host" });
      }

      const url = new URL(req.url ?? "/", "http://localhost");

      if (token !== undefined) {
        const presented = req.headers["x-ghostrail-token"] ?? url.searchParams.get("token") ?? "";
        if (presented !== token) return sendJson(res, 401, { error: "unauthorized" });
      }

      const route = parseDashboardRoute(url.pathname);

      if (route.kind === "page") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-frame-options": "DENY",
          "content-security-policy": "frame-ancestors 'none'",
        });
        return res.end(DASHBOARD_PAGE_HTML);
      }

      if (route.kind === "review") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-frame-options": "DENY",
          "content-security-policy": "frame-ancestors 'none'",
        });
        return res.end(REVIEW_PAGE_HTML);
      }

      const entries = await deps.readRegistry();
      if (entries === undefined) {
        return sendJson(res, 500, { error: "the ghostrails registry could not be parsed" });
      }

      if (route.kind === "ghostrails") {
        return sendJson(res, 200, { ghostrails: await collectViews(deps, entries) });
      }

      if (route.kind === "prStatus" || route.kind === "artifact") {
        // Both are reads. The write route states its verb and these did not,
        // which left a form POST able to reach a store read: harmless on its
        // own, since a cross-origin page cannot read the response either way,
        // but a route that accepts verbs it does not mean is the kind of thing
        // a later guard gets reasoned about wrongly.
        if (req.method !== "GET") return sendJson(res, 405, { error: "use GET" });
        const key = route.kind === "prStatus" ? "run" : "hash";
        const query = parseDetailQuery(url.searchParams, key);
        if (query === undefined) {
          return sendJson(res, 400, { error: `expected ?path=<ghostrail path>&${key}=<id>` });
        }
        // Same rule the write route holds to: a ghostrail must already be
        // registered. Reading a store under a path supplied by the request
        // would let a caller name any directory on the machine.
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }

        if (route.kind === "artifact") {
          // A hash that is not a digest is a 404, not a 400: the request is
          // well formed, it just names something no store could hold (TJ-1641).
          const hash = parseArtifactHash(url.searchParams);
          if (hash === undefined) return sendJson(res, 404, { error: "not found" });
          const blob = await (await storeFor(deps, entry)).getArtifact(hash);
          if (blob === undefined) return sendJson(res, 404, { error: "not found" });
          res.writeHead(200, { "content-type": "application/octet-stream" });
          return res.end(blob);
        }

        const row = await (await storeFor(deps, entry)).getRun(query.value);
        if (row === undefined) return sendJson(res, 404, { error: "not found" });
        if (row.prNumber === undefined) {
          return sendJson(res, 404, { error: "no pull request for this run" });
        }
        if (deps.prStatus === undefined) return sendJson(res, 200, { available: false });
        try {
          return sendJson(res, 200, {
            available: true,
            ...(await deps.prStatus(entry, row.prNumber)),
          });
        } catch (error) {
          // Never a 500. A route whose whole job is "tell me what is known"
          // answers "not known" when the lookup fails, and the page renders
          // that as a muted line rather than an alarm.
          return sendJson(res, 200, {
            available: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (route.kind === "queueCiFix") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
        if (readOnlyUnauthenticated) {
          return sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
        }
        // Same hygiene the `watch` write route already applies: a mutating
        // route refuses a request that looks like a cross-origin form post.
        if (isCrossOriginWrite(req.headers)) {
          return sendJson(res, 403, { error: "cross-origin writes are refused" });
        }
        const query = parseDetailQuery(url.searchParams, "run");
        if (query === undefined) {
          return sendJson(res, 400, { error: "expected ?path=<ghostrail path>&run=<id>" });
        }
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        const row = await (await storeFor(deps, entry)).getRun(query.value);
        if (row === undefined) return sendJson(res, 404, { error: "not found" });
        if (row.prNumber === undefined) {
          return sendJson(res, 404, { error: "no pull request for this run" });
        }
        if (deps.ciFixQueue === undefined) {
          return sendJson(res, 503, { error: "this dashboard cannot queue a CI fix" });
        }
        await (await deps.ciFixQueue(entry)).add(row.prNumber);
        return sendJson(res, 200, { queued: true });
      }

      if (route.kind === "runs") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "use GET" });
        const query = parseGhostrailQuery(url.searchParams);
        if (query === undefined) {
          return sendJson(res, 400, { error: "expected ?path=<ghostrail path>" });
        }
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        // Unsliced by default, unlike /api/ghostrails: the review page pages
        // through a ghostrail's whole history, not the five-row fleet
        // overview, and never sends `page`/`pageSize`. The run table's own
        // pagination (specs/dashboard-run-pagination.spec.md) opts into a
        // slice by sending either.
        const all = await (await storeFor(deps, entry)).listRuns({});
        const paging = parseRunPageQuery(url.searchParams);
        const runs =
          paging === undefined
            ? all
            : all.slice((paging.page - 1) * paging.pageSize, paging.page * paging.pageSize);
        return sendJson(res, 200, { name: entry.name, path: entry.path, runs, total: all.length });
      }

      if (route.kind === "log") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "use GET" });
        const query = parseGhostrailQuery(url.searchParams);
        if (query === undefined) {
          return sendJson(res, 400, { error: "expected ?path=<ghostrail path>" });
        }
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        const limit = parseLogLimit(url.searchParams);
        const dir = await deps.stateDir(entry);
        const [tick, page] = await Promise.all([readTickState(dir), readLog(dir, limit)]);
        return sendJson(res, 200, { ...tick, ...page });
      }

      if (route.kind === "merge") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
        if (readOnlyUnauthenticated) {
          return sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
        }
        // Same hygiene as the write route below: a form on any site can POST
        // here cross-origin, and by inherited board behaviour there is no
        // token in the way on loopback.
        if (isCrossOriginWrite(req.headers)) {
          return sendJson(res, 403, { error: "cross-origin writes are refused" });
        }
        const query = parseDetailQuery(url.searchParams, "run");
        if (query === undefined) {
          return sendJson(res, 400, { error: "expected ?path=<ghostrail path>&run=<id>" });
        }
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        const row = await (await storeFor(deps, entry)).getRun(query.value);
        if (row === undefined) return sendJson(res, 404, { error: "not found" });
        if (row.prNumber === undefined) {
          return sendJson(res, 404, { error: "no pull request for this run" });
        }
        if (deps.mergeTrigger === undefined) {
          return sendJson(res, 503, { error: "this dashboard cannot post PR comments" });
        }
        try {
          await deps.mergeTrigger(entry, row.prNumber);
          return sendJson(res, 200, { posted: true });
        } catch (error) {
          // Not a 500: this is a real, named failure of the one thing the
          // route does (a revoked token, `gh` missing, the API down), not an
          // unexpected server error.
          return sendJson(res, 502, {
            posted: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (route.kind === "release") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
        if (readOnlyUnauthenticated) {
          return sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
        }
        // Same hygiene as /api/merge and /api/watch: a form on any site can
        // POST here cross-origin, and by inherited board behaviour there is
        // no token in the way on loopback.
        if (isCrossOriginWrite(req.headers)) {
          return sendJson(res, 403, { error: "cross-origin writes are refused" });
        }
        const query = parseGhostrailQuery(url.searchParams);
        if (query === undefined) {
          return sendJson(res, 400, { error: "expected ?path=<ghostrail path>" });
        }
        const entry = entries.find((e) => e.path === query.path);
        if (entry === undefined) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        if (!(await deps.releaseEnabled(entry.path))) {
          return sendJson(res, 404, {
            error: "no [release] section configured for this ghostrail",
          });
        }
        if (deps.releaseTrigger === undefined) {
          return sendJson(res, 503, { error: "this dashboard cannot trigger a release" });
        }
        try {
          const { runId } = await deps.releaseTrigger(entry);
          return sendJson(res, 200, { queued: true, runId });
        } catch (error) {
          return sendJson(res, 502, {
            queued: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (route.kind === "watch") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
        if (readOnlyUnauthenticated) {
          return sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
        }
        // Hygiene for a mutating route, not the token decision (TJ-1554). A
        // form on any site can POST here cross-origin, and by inherited board
        // behaviour there is no token in the way on loopback.
        if (isCrossOriginWrite(req.headers)) {
          return sendJson(res, 403, { error: "cross-origin writes are refused" });
        }
        let rawBody: string;
        try {
          rawBody = await readBody(req);
        } catch (error) {
          if (error instanceof PayloadTooLargeError) {
            return sendJson(res, 413, { error: "request body too large" });
          }
          throw error;
        }
        const update = parseWatchUpdate(rawBody);
        if (update === undefined) {
          return sendJson(res, 400, { error: "expected {path: string, watch: boolean}" });
        }
        const result = await enqueueWatch(async () => {
          const latestEntries = await deps.readRegistry();
          if (latestEntries === undefined) {
            return {
              kind: "error" as const,
              status: 500,
              error: "the ghostrails registry could not be parsed",
            };
          }
          // Must already be registered. Registering an arbitrary filesystem path
          // over HTTP is a far larger surface than this route wants to be, and
          // registration is `init`'s job.
          if (!latestEntries.some((e) => e.path === update.path)) {
            return {
              kind: "error" as const,
              status: 404,
              error: "no registered ghostrail at that path",
            };
          }
          const next = latestEntries.map((e) =>
            e.path === update.path ? { ...e, watch: update.watch } : e,
          );
          await deps.writeRegistry(next);
          return { kind: "ok" as const, next };
        });
        if (result.kind === "error") {
          return sendJson(res, result.status, { error: result.error });
        }
        return sendJson(res, 200, { ghostrails: await collectViews(deps, result.next) });
      }

      return sendJson(res, 404, { error: "not found" });
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    });
  });
}

/**
 * The default state-dir resolver: the registry's identity when it has one, else
 * the repo itself.
 *
 * The fast path matters because a listing asks once per ghostrail per request,
 * and an entry that already knows its identity has nothing to look up. The slow
 * path is the one that has to be right: a registry written before identities
 * existed has no `repo`, and falling back to its path keys a directory nothing
 * ever writes to, which is exactly how the dashboard came to show no runs.
 */
export function defaultStateDir(entry: Ghostrail): Promise<string> {
  return entry.repo === undefined
    ? resolveStateDir(entry.path)
    : Promise.resolve(repoStateDir(entry.repo, process.env, homedir()));
}
