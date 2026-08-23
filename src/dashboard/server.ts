import { type Server, type ServerResponse, createServer } from "node:http";
import { homedir } from "node:os";
import process from "node:process";
import { isLoopback, normalizeToken } from "../board/server.js";
import { resolveStateDir } from "../factory/state.js";
import type { Ghostrail } from "../global/registry.js";
import { repoStateDir } from "../global/state-dir.js";
import { FileStore } from "../store/file-store.js";
import { DASHBOARD_PAGE_HTML } from "./page.js";
import { isCrossOriginWrite, parseDashboardRoute, parseWatchUpdate } from "./routes.js";

/** How a ghostrail stands on disk, mirroring what `status` reports. */
export type GhostrailHealth = "ok" | "no config" | "missing";

/** One row of the dashboard: registry entry plus everything observed about it. */
export interface GhostrailView extends Ghostrail {
  health: GhostrailHealth;
  /** Live unit state, e.g. `active`. `unknown` when no manager could be asked. */
  state: string;
  /** Most recent runs from this repo's state, newest first. */
  runs: { runId: string; itemId?: string; state?: string; title?: string }[];
}

/** Everything the server needs, injected so it can be driven without a machine. */
export interface DashboardDeps {
  /** The registry, or undefined when it could not be parsed. */
  readRegistry(): Promise<Ghostrail[] | undefined>;
  writeRegistry(entries: readonly Ghostrail[]): Promise<void>;
  health(path: string): Promise<GhostrailHealth>;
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

/** The store dir inside a ghostrail. */

/** How many runs to show per ghostrail. Enough to see recent activity, not a log. */
const RUNS_PER_GHOSTRAIL = 5;

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

/** Read a request body, bounded so a stray large POST cannot exhaust memory. */
async function readBody(req: NodeJS.ReadableStream, limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > limit) break;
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
        const rows = await new FileStore(await deps.stateDir(entry)).listRuns({});
        runs = rows.slice(0, RUNS_PER_GHOSTRAIL).map((row) => ({
          runId: row.runId,
          ...(row.itemId === undefined ? {} : { itemId: row.itemId }),
          ...(row.state === undefined ? {} : { state: row.state }),
          ...(row.title === undefined ? {} : { title: row.title }),
        }));
      } catch {
        runs = [];
      }
    }
    views.push({ ...entry, health, state: states.get(entry.path) ?? "unknown", runs });
  }
  return views;
}

/**
 * The dashboard's HTTP server: one page, one listing, and one write route that
 * sets a ghostrail's `watch` flag and does nothing else.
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

  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (token !== undefined) {
        const presented = req.headers["x-ghostrail-token"] ?? url.searchParams.get("token") ?? "";
        if (presented !== token) return sendJson(res, 401, { error: "unauthorized" });
      }

      const route = parseDashboardRoute(url.pathname);

      if (route.kind === "page") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(DASHBOARD_PAGE_HTML);
      }

      const entries = await deps.readRegistry();
      if (entries === undefined) {
        return sendJson(res, 500, { error: "the ghostrails registry could not be parsed" });
      }

      if (route.kind === "ghostrails") {
        return sendJson(res, 200, { ghostrails: await collectViews(deps, entries) });
      }

      if (route.kind === "watch") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
        // Hygiene for a mutating route, not the token decision (TJ-1554). A
        // form on any site can POST here cross-origin, and by inherited board
        // behaviour there is no token in the way on loopback.
        if (isCrossOriginWrite(req.headers)) {
          return sendJson(res, 403, { error: "cross-origin writes are refused" });
        }
        const update = parseWatchUpdate(await readBody(req));
        if (update === undefined) {
          return sendJson(res, 400, { error: "expected {path: string, watch: boolean}" });
        }
        // Must already be registered. Registering an arbitrary filesystem path
        // over HTTP is a far larger surface than this route wants to be, and
        // registration is `init`'s job.
        if (!entries.some((e) => e.path === update.path)) {
          return sendJson(res, 404, { error: "no registered ghostrail at that path" });
        }
        const next = entries.map((e) =>
          e.path === update.path ? { ...e, watch: update.watch } : e,
        );
        await deps.writeRegistry(next);
        return sendJson(res, 200, { ghostrails: await collectViews(deps, next) });
      }

      return sendJson(res, 404, { error: "not found" });
    })().catch(() => sendJson(res, 500, { error: "internal error" }));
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
