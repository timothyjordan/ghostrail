import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { isCrossOriginWrite } from "../dashboard/routes.js";
import type { RunControl } from "../loop/control.js";
import type { PrStatus } from "../publish/githost.js";
import type { CiFixQueueStore } from "../respond/ci-fix-queue.js";
import { type RunFilter, type RunStore, isArtifactHash } from "../store/port.js";
import { PAGE_HTML } from "./page.js";
import { computeStats } from "./stats.js";

export type Route =
  | { kind: "page" }
  | { kind: "runs" }
  | { kind: "run"; id: string }
  | { kind: "events"; id: string }
  | { kind: "prStatus"; id: string }
  | { kind: "queueCiFix"; id: string }
  | { kind: "stats" }
  | { kind: "artifact"; hash: string }
  | { kind: "control" }
  | { kind: "badrequest" }
  | { kind: "notfound" };

function safeDecode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** Map a request pathname to a board route. Pure. */
export function parseRoute(pathname: string): Route {
  if (pathname === "/" || pathname === "") return { kind: "page" };
  const parts = pathname.split("/").filter((p) => p.length > 0);
  if (parts[0] !== "api") return { kind: "notfound" };

  if (parts[1] === "runs") {
    if (parts.length === 2) return { kind: "runs" };
    const id = safeDecode(parts[2] ?? "");
    if (id === undefined) return { kind: "badrequest" };
    if (parts.length === 3) return { kind: "run", id };
    if (parts.length === 4 && parts[3] === "events") return { kind: "events", id };
    if (parts.length === 4 && parts[3] === "pr-status") return { kind: "prStatus", id };
    if (parts.length === 4 && parts[3] === "queue-ci-fix") return { kind: "queueCiFix", id };
    return { kind: "notfound" };
  }
  if (parts[1] === "stats" && parts.length === 2) return { kind: "stats" };
  if (parts[1] === "control" && parts.length === 2) return { kind: "control" };
  if (parts[1] === "artifacts" && parts.length === 3) {
    // Decoding is what makes this dangerous: `..%2F..%2Fetc%2Fpasswd` is one
    // path segment until this call turns it back into slashes. A hash that is
    // not a sha256 digest names nothing the store holds, so it is a 404 here
    // rather than a path handed downward and hoped about.
    const hash = safeDecode(parts[2] ?? "");
    if (hash === undefined) return { kind: "badrequest" };
    return isArtifactHash(hash) ? { kind: "artifact", hash } : { kind: "notfound" };
  }
  return { kind: "notfound" };
}

/** The narrow read the board needs to show live PR/CI status; a `GitHost` satisfies it. */
export interface PrStatusReader {
  getPrStatus(prNumber: number): Promise<PrStatus>;
}

const MAX_CONTROL_BODY_BYTES = 4096;

/** Read a request body, rejecting once it exceeds a small cap. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_CONTROL_BODY_BYTES) {
        req.destroy();
        reject(new Error("body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export interface BoardOptions {
  /** Address to bind. Defaults to loopback. */
  bind?: string;
  /** When set, requests must present this token (header `x-ghostrail-token` or `?token=`). */
  token?: string;
  /**
   * Permit a non-loopback bind with no token at all. Off by default, and only
   * ever set from an explicit `--no-token`: serving the board unauthenticated
   * exposes run history, issue titles, branch names, and gate output to anyone
   * who can reach the host.
   */
  allowNoToken?: boolean;
  /** Optional live PR/CI status reader. Without it, `/api/runs/:id/pr-status` reports unavailable. */
  gitHost?: PrStatusReader;
  /**
   * The run/pause flag. Without it, `/api/control` reports the ghostrail as
   * running and refuses to change it: a board that cannot reach the flag should
   * say so rather than claim a pause it did not perform.
   */
  control?: RunControl;
  /**
   * Where a "Fix CI" click queues a PR number for the next respond tick.
   * Without it, `/api/runs/:id/queue-ci-fix` refuses the request rather than
   * claiming a request it cannot actually queue.
   */
  ciFixQueue?: CiFixQueueStore;
}

/** True for an address only this machine can reach, where a token is optional. */
export function isLoopback(bind: string): boolean {
  return bind === "127.0.0.1" || bind === "::1" || bind === "localhost";
}

/**
 * True when an HTTP `Host` header names a loopback host (`127.0.0.1`,
 * `localhost`, or `[::1]`, with an optional port).
 *
 * Used to block DNS rebinding attacks against loopback servers: an attacker's
 * domain that resolves to `127.0.0.1` still sends `Host: evil.example:<port>`,
 * which this check rejects with 403.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (host === undefined) return false;
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host.trim().toLowerCase());
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
}

/** Error message returned when a write route is called off loopback with --no-token. */
export const READ_ONLY_WRITE_ERROR =
  "write routes require a token when serving off loopback without authentication";

/**
 * Build the board's HTTP server over the store: a static page plus a small
 * read API (`/api/runs`, `/api/runs/:id`, `/api/runs/:id/events`,
 * `/api/stats`, `/api/artifacts/:hash`) and mutating routes (`/api/control`,
 * `/api/runs/:id/queue-ci-fix`). When a token is configured (required whenever
 * the bind is not loopback unless `--no-token` is set), every request must
 * present it. Off loopback with `--no-token`, read routes remain available and
 * write routes are refused with 403.
 */
export function createBoardServer(store: RunStore, options: BoardOptions = {}): Server {
  const bind = options.bind ?? "127.0.0.1";
  // An empty or whitespace-only token is no token. Treating it as one would be
  // the worst of both: it satisfies the guard below, and then every request
  // presents "" and matches, so the board looks authenticated while accepting
  // everyone. `GHOSTRAIL_BOARD_TOKEN=` left blank in a profile reaches this.
  const token = normalizeToken(options.token);
  const { token: _discarded, ...rest } = options;
  const effective: BoardOptions = { ...rest, bind, ...(token === undefined ? {} : { token }) };

  if (!isLoopback(bind) && token === undefined && options.allowNoToken !== true) {
    throw new Error(
      "a token is required to bind the board to a non-loopback address (or pass --no-token to serve it unauthenticated)",
    );
  }

  const readOnlyUnauthenticated =
    !isLoopback(bind) && token === undefined && options.allowNoToken === true;

  return createServer((req, res) => {
    handle(store, effective, readOnlyUnauthenticated, req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    });
  });
}

/** A token that is absent, empty, or only whitespace is no token at all. */
/**
 * An empty or whitespace-only token is no token.
 *
 * Exported so the dashboard uses this exact rule rather than restating it. The
 * two servers diverging on their auth handling is precisely how the dashboard
 * ended up accepting everyone when `GHOSTRAIL_BOARD_TOKEN=` was left blank.
 */
export function normalizeToken(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  return token.trim().length === 0 ? undefined : token;
}

async function handle(
  store: RunStore,
  options: BoardOptions,
  readOnlyUnauthenticated: boolean,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (isLoopback(options.bind ?? "127.0.0.1") && !isLoopbackHost(req.headers.host)) {
    sendJson(res, 403, { error: "forbidden host" });
    return;
  }

  const url = new URL(req.url ?? "/", "http://localhost");

  if (options.token !== undefined) {
    const presented = req.headers["x-ghostrail-token"] ?? url.searchParams.get("token") ?? "";
    if (presented !== options.token) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
  }

  const route = parseRoute(url.pathname);
  switch (route.kind) {
    case "page":
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'",
      });
      res.end(PAGE_HTML);
      return;
    case "runs": {
      const filter: RunFilter = {};
      const state = url.searchParams.get("state");
      const since = url.searchParams.get("since");
      if (state !== null) filter.state = state;
      if (since !== null && Number.isFinite(Number(since))) filter.since = Number(since);
      sendJson(res, 200, await store.listRuns(filter));
      return;
    }
    case "run": {
      const row = await store.getRun(route.id);
      if (row === undefined) {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      sendJson(res, 200, { row, events: await store.getEvents(route.id) });
      return;
    }
    case "events":
      sendJson(res, 200, await store.getEvents(route.id));
      return;
    case "prStatus": {
      const row = await store.getRun(route.id);
      if (row === undefined) {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      if (row.prNumber === undefined) {
        sendJson(res, 404, { error: "no pull request for this run" });
        return;
      }
      if (options.gitHost === undefined) {
        sendJson(res, 200, { available: false });
        return;
      }
      try {
        const status = await options.gitHost.getPrStatus(row.prNumber);
        sendJson(res, 200, { available: true, ...status });
      } catch (error) {
        sendJson(res, 200, {
          available: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    case "queueCiFix": {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "use POST" });
        return;
      }
      if (readOnlyUnauthenticated) {
        sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
        return;
      }
      if (isCrossOriginWrite(req.headers)) {
        sendJson(res, 403, { error: "cross-origin writes are refused" });
        return;
      }
      const row = await store.getRun(route.id);
      if (row === undefined) {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      if (row.prNumber === undefined) {
        sendJson(res, 404, { error: "no pull request for this run" });
        return;
      }
      if (options.ciFixQueue === undefined) {
        sendJson(res, 503, { error: "this board cannot queue a CI fix" });
        return;
      }
      await options.ciFixQueue.add(row.prNumber);
      sendJson(res, 200, { queued: true });
      return;
    }
    case "stats":
      sendJson(res, 200, computeStats(await store.listRuns()));
      return;
    case "control": {
      // From the options this request was handed, not a closure: `handle` is a
      // module-level function, and a free `control` here silently resolved to a
      // global at compile time and threw at runtime.
      const control = options.control;
      if (req.method === "POST") {
        if (readOnlyUnauthenticated) {
          sendJson(res, 403, { error: READ_ONLY_WRITE_ERROR });
          return;
        }
        if (isCrossOriginWrite(req.headers)) {
          sendJson(res, 403, { error: "cross-origin writes are refused" });
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(await readBody(req));
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const enabled =
          typeof payload === "object" && payload !== null && "enabled" in payload
            ? (payload as { enabled: unknown }).enabled
            : undefined;
        if (typeof enabled !== "boolean") {
          sendJson(res, 400, { error: "enabled must be a boolean" });
          return;
        }
        if (control === undefined) {
          sendJson(res, 503, { error: "this board cannot change the run flag" });
          return;
        }
        await control.write({ enabled });
      }
      sendJson(res, 200, control === undefined ? { enabled: true } : await control.read());
      return;
    }
    case "artifact": {
      const blob = await store.getArtifact(route.hash);
      if (blob === undefined) {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(blob);
      return;
    }
    case "badrequest":
      sendJson(res, 400, { error: "malformed request path" });
      return;
    case "notfound":
      sendJson(res, 404, { error: "not found" });
      return;
  }
}
