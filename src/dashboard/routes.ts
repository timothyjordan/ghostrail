import type { IncomingHttpHeaders } from "node:http";
import { isArtifactHash } from "../store/port.js";

/**
 * Pure routing and request vetting for the cross-ghostrail dashboard. Split
 * from the server so the parts worth being careful about, especially the write
 * route's guard, are testable without a socket.
 */

export type DashboardRoute =
  | { kind: "page" }
  | { kind: "review" }
  | { kind: "ghostrails" }
  | { kind: "watch" }
  | { kind: "prStatus" }
  | { kind: "artifact" }
  | { kind: "queueCiFix" }
  | { kind: "runs" }
  | { kind: "merge" }
  | { kind: "release" }
  | { kind: "log" }
  | { kind: "notfound" };

/** Map a request pathname to a route. Total; never throws. */
export function parseDashboardRoute(pathname: string): DashboardRoute {
  const parts = pathname.split("/").filter((p) => p.length > 0);
  // Nothing but slashes is the root. `//` reaching a server is unusual but a
  // proxy or a hand-built link produces it, and serving the page beats a 404
  // for something that means the root by every reading.
  if (parts.length === 0) return { kind: "page" };
  // The review page is its own top-level page, not an /api route: it is a
  // second HTML surface (own script, own polling), the same way the board's
  // page and the dashboard's page are each their own top-level route.
  if (parts.length === 1 && parts[0] === "review") return { kind: "review" };
  if (parts[0] !== "api" || parts.length !== 2) return { kind: "notfound" };
  if (parts[1] === "ghostrails") return { kind: "ghostrails" };
  if (parts[1] === "watch") return { kind: "watch" };
  // Which ghostrail and which run are query parameters, not path segments, so
  // these stay two-segment routes like the others. See `parseDetailQuery`.
  if (parts[1] === "pr-status") return { kind: "prStatus" };
  if (parts[1] === "artifact") return { kind: "artifact" };
  if (parts[1] === "queue-ci-fix") return { kind: "queueCiFix" };
  if (parts[1] === "runs") return { kind: "runs" };
  if (parts[1] === "merge") return { kind: "merge" };
  if (parts[1] === "release") return { kind: "release" };
  if (parts[1] === "log") return { kind: "log" };
  return { kind: "notfound" };
}

/**
 * The ghostrail a request names, or undefined when `path` is missing or
 * empty.
 *
 * Shares `parseDetailQuery`'s reasoning for using a query parameter rather
 * than a path segment (a ghostrail's identity does not survive one), but
 * `GET /api/runs` needs only `path`, not a second key naming a run or a
 * hash within it.
 */
export function parseGhostrailQuery(params: URLSearchParams): { path: string } | undefined {
  const path = params.get("path");
  if (path === null || path.length === 0) return undefined;
  return { path };
}

/**
 * The ghostrail a detail request is about, plus the run or artifact within it.
 *
 * The selector is `path`, matching the `watch` route and the deps map, and it
 * travels as a query parameter because a ghostrail's identity does not survive
 * a path segment: a repo identity holds slashes (`github.com/owner/name`) and
 * so does the absolute path an entry falls back to. Percent-encoding one into a
 * segment is exactly the shape that produced TJ-1641.
 *
 * Undefined for anything missing or empty, which the routes answer with 400.
 * Note that `URLSearchParams.get` returns the FIRST value for a repeated key,
 * so a duplicated `path` cannot smuggle a second one past a caller that checked
 * the first.
 */
export function parseDetailQuery(
  params: URLSearchParams,
  key: "run" | "hash",
): { path: string; value: string } | undefined {
  const path = params.get("path");
  const value = params.get(key);
  if (path === null || path.length === 0) return undefined;
  if (value === null || value.length === 0) return undefined;
  return { path, value };
}

/**
 * The artifact hash a request names, or undefined when it is not one.
 *
 * Separate from "was a hash supplied at all" because the two answers differ: a
 * missing parameter is the caller's mistake and earns a 400, while a
 * well-formed request for a hash that could never exist is simply a 404. The
 * check itself is TJ-1641's, applied here so no non-digest ever reaches a store
 * that would join it onto a directory.
 */
export function parseArtifactHash(params: URLSearchParams): string | undefined {
  const hash = params.get("hash");
  if (hash === null || !isArtifactHash(hash)) return undefined;
  return hash;
}

/** The most `/api/log` will ever return in one request, whatever `limit` asks for. */
export const MAX_LOG_LIMIT = 2000;

/** `/api/runs`'s page size when the request names none. Matches the run table's old, unpaginated cap. */
export const DEFAULT_RUN_PAGE_SIZE = 5;

/**
 * The largest `pageSize` `/api/runs` will honor, whatever a request asks for.
 * The dashboard's own dropdown never offers more than 30; this is headroom
 * above that, not a value meant to be reached in practice, so a malformed or
 * hostile `pageSize` can't force an unbounded slice.
 */
export const MAX_RUN_PAGE_SIZE = 500;

/** A parsed, defaulted `page`/`pageSize` pair for `/api/runs`. */
export interface RunPageQuery {
  page: number;
  pageSize: number;
}

/** A positive integer parsed from a query value, or undefined for anything else (missing, non-numeric, zero, negative, non-integer). */
function positiveInt(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * `/api/runs`'s `page`/`pageSize` query parameters, or undefined when neither
 * is present at all.
 *
 * Undefined is a distinct answer from "defaults", because the route reads it
 * that way: no pagination parameters at all means the caller (the review
 * page) wants the whole, unsliced run history, exactly as `/api/runs` has
 * always returned it. Supplying either parameter opts into paging, and each
 * one that is missing, non-numeric, non-integer, or non-positive falls back
 * to its own default rather than failing the request — the same forgiving
 * rule `parseLogLimit` already applies to `/api/log`'s `limit`.
 */
export function parseRunPageQuery(params: URLSearchParams): RunPageQuery | undefined {
  if (params.get("page") === null && params.get("pageSize") === null) return undefined;
  const page = positiveInt(params.get("page")) ?? 1;
  const pageSize = Math.min(
    positiveInt(params.get("pageSize")) ?? DEFAULT_RUN_PAGE_SIZE,
    MAX_RUN_PAGE_SIZE,
  );
  return { page, pageSize };
}

/**
 * The `limit` query param for `/api/log`: how many of the most recent log
 * lines to return, oldest first. Absent, non-numeric, negative, or
 * non-integer all mean `0` — the collapsed section's request, which still
 * wants `nextTickAt` and `total` but no line content. A supplied value is
 * clamped to {@link MAX_LOG_LIMIT}, so a malformed or hostile value can't
 * force an unbounded read.
 */
export function parseLogLimit(params: URLSearchParams): number {
  const raw = params.get("limit");
  if (raw === null) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return 0;
  return Math.min(n, MAX_LOG_LIMIT);
}

/**
 * Every value for a header, case-insensitively.
 *
 * All of them, not the first. Node hands back an array for a repeated header,
 * and a guard that inspects only `value[0]` can be walked past by sending the
 * innocent spelling first. For a check whose whole job is refusing a request,
 * "any value looks like an attack" is the only safe reading.
 *
 * Case-insensitive on the name because Node lowercases them but a hand-built
 * object does not have to.
 */
function headerValues(headers: IncomingHttpHeaders, name: string): string[] {
  const wanted = name.toLowerCase();
  const values: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted || value === undefined) continue;
    if (Array.isArray(value)) values.push(...value);
    else values.push(String(value));
  }
  return values;
}

/** The three content types a form can send without a CORS preflight. */
const FORM_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"];

/**
 * True when a request looks cross-origin, which mutating routes refuse.
 *
 * This is not the token decision (TJ-1554 owns that). It is hygiene for a
 * mutating route: a plain HTML form or cross-origin fetch on any website can
 * POST to a loopback port, and by inherited board behaviour there is no token
 * in the way unless the bind is non-loopback. Without this, any page the
 * operator visits could trigger mutating dashboard or board actions.
 *
 * Rejects when:
 *   1. `Sec-Fetch-Site` is present and not `same-origin`,
 *   2. `Origin` is present and either `Host` is missing/empty, any `Origin`
 *      value is not a valid URL, or its host does not match `Host`, or
 *   3. `Content-Type` is one of the three form types.
 *
 * A request with none of these signals, such as `curl` sending JSON, is
 * allowed. Locking that out is a token's job: anything able to set arbitrary
 * headers can also read a token, so refusing it would break scripting for no
 * gain.
 */
export function isCrossOriginWrite(headers: IncomingHttpHeaders): boolean {
  // Browsers send this unconditionally and script cannot forge it. Any value
  // that is not same-origin rejects, so a repeated header cannot smuggle one
  // past by leading with the innocent spelling.
  const sites = headerValues(headers, "sec-fetch-site");
  if (sites.some((site) => site.trim().toLowerCase() !== "same-origin")) return true;

  // Reject any cross-origin, unparseable, or host-less Origin header.
  const origins = headerValues(headers, "origin");
  if (origins.length > 0) {
    const host = headerValues(headers, "host")[0]?.trim().toLowerCase();
    if (!host) return true;
    for (const origin of origins) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        return true;
      }
      if (parsed.host.toLowerCase() !== host) return true;
    }
  }

  // Requiring a non-form content type forces a preflight a form cannot satisfy.
  return headerValues(headers, "content-type").some((value) => {
    const media = value.split(";")[0]?.trim().toLowerCase() ?? "";
    return FORM_TYPES.includes(media);
  });
}

/** True if `value` is a plain object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse the write body: `{ path, watch }`. Undefined for anything else, which
 * the route answers with 400.
 *
 * An empty `path` is rejected rather than passed through: it can never match a
 * registered ghostrail, so accepting it would only produce a confusing 404.
 */
/**
 * Unknown keys alongside the two it needs are ignored, and the entry still
 * parses. Same forward compatibility the registry uses: a later dashboard that
 * sends an extra field must not make an older server reject the write outright.
 */
export function parseWatchUpdate(body: string): { path: string; watch: boolean } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { path, watch } = value;
  if (typeof path !== "string" || path.length === 0) return undefined;
  if (typeof watch !== "boolean") return undefined;
  return { path, watch };
}
