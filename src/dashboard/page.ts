import { NON_FAILING_CONCLUSIONS } from "../publish/githost.js";
import { IN_PROGRESS_STATE } from "../store/events.js";
import { VERSION } from "../version.js";

/**
 * The dashboard page. Inline, like the board's, so the package ships one file
 * and the server needs no static asset handling.
 *
 * The checkbox is desired state and the copy has to keep saying so: a ticked
 * box beside an inactive unit means "will start", not "running". Showing them
 * as one thing would be a lie the operator acts on.
 *
 * Run detail matches the board's (TJ-1640), with two differences the dashboard
 * forces. It renders detail straight from the listing rather than fetching a
 * row per expanded run, because `/api/ghostrails` already carries whole rows.
 * And every request that names a run or an artifact carries the ghostrail's
 * `path`, since nothing here is scoped to a single repo.
 */
import { STABILITY_NOTICE } from "../version.js";

export const DASHBOARD_PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<title>ghostrails</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 ui-sans-serif, system-ui, sans-serif; margin: 2rem auto; max-width: 72rem; padding: 0 1rem; }
  h1 { font-size: 1.3rem; margin: 0 0 .25rem; }
  .sub { opacity: .7; margin: 0 0 1.5rem; }
  .ver { opacity: .5; font-size: .6em; font-weight: 400; margin-left: .5rem; }
  .gr { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: 8px; padding: .9rem 1rem; margin-bottom: .75rem; }
  .top { display: flex; align-items: baseline; gap: .6rem; flex-wrap: wrap; }
  .name { font-weight: 600; }
  .path { opacity: .6; font-family: ui-monospace, monospace; font-size: .85em; }
  .pill { font-size: .75em; padding: .1rem .45rem; border-radius: 99px; border: 1px solid currentColor; opacity: .8; }
  .none { opacity: .55; font-size: .9em; margin: .6rem 0 0; }
  label { display: inline-flex; align-items: center; gap: .4rem; cursor: pointer; }
  .err { color: #b00; }
  footer.notice { margin-top: 2rem; opacity: .55; font-size: .85em; }
  table.runs { border-collapse: collapse; width: 100%; margin: .6rem 0 0; font-size: .9em; }
  table.runs th, table.runs td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid color-mix(in oklab, currentColor 15%, transparent); }
  table.runs th { font-weight: 600; opacity: .7; font-size: .85em; }
  a { color: inherit; }
  .state { font-weight: 600; }
  .hist-entry { margin: 6px 0 0 0; padding-left: 8px; border-left: 2px solid #ddd; }
  .row-err { font-size: 12px; color: #b3261e; margin-top: 2px; overflow-wrap: anywhere; }
  .done { color: #2a9d3a; } .failed { color: #d33; } .blocked, .abandoned { color: #d90; }
  .noop, .skipped { opacity: .6; } .muted { opacity: .6; }
  .ci-failed { color: #d33; }
  .fix-ci {
    font: inherit; font-size: .8em; margin-left: .4rem; padding: .05rem .4rem;
    border-radius: 4px; border: 1px solid currentColor; background: none; cursor: pointer;
  }
  .fix-ci:disabled { cursor: default; opacity: .6; }
  .twirl {
    background: none; border: none; cursor: pointer; font: inherit; padding: 0 .3rem;
    color: inherit; display: inline-block; transition: transform .15s ease;
  }
  .twirl.open { transform: rotate(90deg); }
  .detail-cell { padding: .75rem 1.5rem; background: color-mix(in oklab, currentColor 6%, transparent); }
  .detail-cell > div { margin-bottom: .5rem; }
  .detail-cell pre { white-space: pre-wrap; word-break: break-word; margin: .25rem 0 0; font: inherit; }
  .detail-cell ul { margin: .25rem 0 0; padding-left: 1.2rem; }
  .subtable { border-collapse: collapse; margin-top: .25rem; }
  .subtable td { padding: .15rem .5rem .15rem 0; border-bottom: none; }
  .review { margin-left: auto; font-size: .85em; }
  .merge-row { display: flex; align-items: center; gap: .5rem; }
  .merge-btn { font: inherit; }
  .merge-status { font-size: .85em; opacity: .8; }
  .release-btn { font: inherit; font-size: .85em; }
  .release-status { font-size: .85em; opacity: .8; }
  .log-section { margin-top: .6rem; }
  .log-head { display: flex; align-items: center; gap: .5rem; }
  .countdown { opacity: .7; font-size: .85em; }
  .log-panel { margin-top: .4rem; max-height: 30rem; overflow-y: auto; border-radius: 6px; padding: .5rem .75rem; background: color-mix(in oklab, currentColor 6%, transparent); }
  .log-panel pre { white-space: pre-wrap; word-break: break-word; margin: 0; font: .85em/1.4 ui-monospace, monospace; }
  .load-more { display: inline-block; margin-top: .4rem; font-size: .85em; cursor: pointer; background: none; border: none; color: inherit; text-decoration: underline; padding: 0; }
  .pager { display: flex; align-items: center; gap: .5rem; margin-top: .5rem; font-size: .85em; }
  .pager button { font: inherit; padding: .1rem .5rem; background: none; border: 1px solid currentColor; border-radius: 4px; cursor: pointer; color: inherit; }
  .pager button:disabled { opacity: .4; cursor: default; }
  .pager .pos { opacity: .7; }
  .pager select { font: inherit; }
</style>
<h1>ghostrails <span class="ver">v${VERSION}</span></h1>
<p class="sub">The checkbox is what <code>ghostrail start</code> should bring up. The pill beside it is what is running right now.</p>
<div id="list">loading…</div>
<footer class="notice">${STABILITY_NOTICE}</footer>
<script>
const tok = new URLSearchParams(location.search).get("token");
const api = (p) => p + (tok ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(tok) : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const enc = encodeURIComponent;
// Every link the dashboard renders leaves the page, so it opens in a new tab.
// \`rel\` goes with it: without it the opened page's script can reach back
// through \`window.opener\` and repoint the dashboard's own tab.
const NEWTAB = " target='_blank' rel='noopener noreferrer'";
// The item's label, linked to whatever the run's \`url\` points at (the tracker
// issue for a fix-loop run, the PR for a respond pass) when the row has one.
const itemLink = (r, label) =>
  r.url ? "<a href='" + esc(r.url) + "'" + NEWTAB + ">" + esc(label) + "</a>" : esc(label);

// Expanded rows and fetched PR status outlive a re-render, so the 10s poll does
// not collapse what the operator opened. Keyed on ghostrail path plus run id,
// which is stable across renders; DOM ids are positional and are not.
const expanded = new Set();
const prStatus = new Map();
const queuedCi = new Set();
const rowKey = (path, runId) => JSON.stringify([path, runId]);
let latest = [];

// The log section's own state, keyed by ghostrail path (there is one section
// per ghostrail, not per run). Kept outside render() for the same reason
// \`expanded\` and \`prStatus\` are: it must survive the 10s poll's re-render.
const logOpen = new Set();
const logLimit = new Map();
const logData = new Map();
const LOG_PAGE = 100;

// The run table's pagination state, keyed by ghostrail path, same reason as
// \`logOpen\`/\`logLimit\`: it must survive the 10s poll's re-render. \`runsData\`
// holds the last page of runs fetched from /api/runs for that ghostrail, plus
// its total count; until it arrives, the table falls back to the five most
// recent runs /api/ghostrails already returned, matching the default page
// size below.
const RUN_PAGE_SIZES = [5, 10, 15, 20, 25, 30];
const DEFAULT_RUN_PAGE_SIZE = RUN_PAGE_SIZES[0];
const runPage = new Map();
const runPageSize = new Map();
const runsData = new Map();

function fmtWhen(ts) {
  return ts ? new Date(ts).toLocaleString() : "";
}

// Same rule as publish/githost.ts's hasFailingCheck: at least one check has
// concluded with a failing status (excluding success, skipped, and neutral).
const NON_FAILING_CONCLUSIONS = new Set(${JSON.stringify([...NON_FAILING_CONCLUSIONS])});
function ciFailed(status) {
  return !!(
    status && status.available && status.state === "open" &&
    (status.checks || []).some((c) => c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion))
  );
}

// A "done" row with a still-open PR shows "ci-failed" once its live status
// confirms a failing check; every other row keeps its stored/fallback state.
function deriveState(path, r) {
  if (r.state === "done" && r.prNumber !== undefined && ciFailed(prStatus.get(rowKey(path, r.runId)))) {
    return "ci-failed";
  }
  return r.state || ${JSON.stringify(IN_PROGRESS_STATE)};
}

async function queueCiFix(path, runId, btn) {
  const k = rowKey(path, runId);
  if (queuedCi.has(k)) return;
  btn.disabled = true;
  try {
    const res = await fetch(api("/api/queue-ci-fix?path=" + enc(path) + "&run=" + enc(runId)), {
      method: "POST",
    });
    if (!res.ok) throw new Error("queue failed");
    queuedCi.add(k);
    render(latest);
  } catch {
    btn.disabled = false;
  }
}

// \`tickStartedAt\` wins over any countdown: a tick that outlasts the interval is
// ordinary for an agent-backed repo, and the countdown has nothing left to say
// once it hits zero (\`specs/dashboard-log.spec.md\`, TJ-1683).
function fmtCountdown(nextTickAt, tickStartedAt) {
  if (tickStartedAt !== undefined) return "ticking now";
  if (nextTickAt === undefined) return "next tick: unknown";
  const ms = nextTickAt - Date.now();
  if (ms <= 0) return "next tick: due now";
  const totalSeconds = Math.round(ms / 1000);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return "next tick in " + (m > 0 ? m + "m " : "") + s + "s";
}

function gateStepsHtml(gate) {
  if (!gate || gate.length === 0) return "<div class=muted>no gate steps</div>";
  const rows = gate.map((s) => {
    const out = [s.stdout ? "stdout:\\n" + s.stdout : "", s.stderr ? "stderr:\\n" + s.stderr : ""]
      .filter(Boolean)
      .join("\\n\\n");
    const detail = out
      ? "<tr><td colspan=3><details><summary class=muted>output</summary><pre class=comment>" +
        esc(out) + "</pre></details></td></tr>"
      : "";
    return "<tr><td>" + esc(s.name) + "</td><td class='" + (s.exitCode === 0 ? "done" : "failed") + "'>" +
      (s.exitCode === 0 ? "passed" : "failed (exit " + esc(s.exitCode) + ")") + "</td><td class=muted>" +
      esc(s.durationMs) + "ms</td></tr>" + detail;
  }).join("");
  return "<table class=subtable>" + rows + "</table>";
}

function artifactsHtml(path, artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) => {
    const href = api("/api/artifact?path=" + enc(path) + "&hash=" + enc(a.hash));
    return "<li><a href='" + esc(href) + "'" + NEWTAB + ">" + esc(a.name) + "</a></li>";
  }).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function checkLineHtml(c) {
  const label = c.conclusion || c.status;
  const cls = c.conclusion === "success"
    ? "done"
    : c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion)
      ? "failed"
      : "muted";
  const name = c.url
    ? "<a href='" + esc(c.url) + "'" + NEWTAB + ">" + esc(c.name) + "</a>"
    : esc(c.name);
  return "<li>" + name + ": <span class='" + cls + "'>" + esc(label) + "</span></li>";
}

function prStatusHtml(status) {
  if (!status) return "<div class=muted>loading CI status…</div>";
  if (!status.available) {
    return "<div class=muted>PR status unknown" + (status.error ? ": " + esc(status.error) : "") + "</div>";
  }
  const merged = status.state === "merged";
  const parts = [
    "<div><b>PR state:</b> " + esc(status.state) +
    (merged && status.mergedAt ? " at " + esc(new Date(status.mergedAt).toLocaleString()) : "") + "</div>",
  ];
  if (status.checks && status.checks.length > 0) {
    parts.push("<div><b>CI checks</b><ul>" + status.checks.map(checkLineHtml).join("") + "</ul></div>");
  } else {
    parts.push("<div class=muted>no CI checks reported</div>");
  }
  return parts.join("");
}

function mergeButtonHtml(path, r) {
  if (r.prNumber === undefined) return "";
  return "<div class='merge-row'><button class='merge-btn' type='button' data-path='" + esc(path) +
    "' data-run='" + esc(r.runId) + "'>resolve conflicts and merge</button>" +
    "<span class='merge-status'></span></div>";
}

/**
 * What earlier passes said, once a later one has superseded them. The row's own
 * Error and Comment above are always the latest pass's; this is the record of
 * the ones before it, so a comment posted on the PR two passes ago is still
 * readable here (TJ-1676).
 */
function outcomeHistoryHtml(row) {
  const all = row.outcomes || [];
  if (all.length < 2) return "";
  const earlier = all.slice(0, -1).reverse();
  const items = earlier.map((o) => {
    const said = o.error || o.summary || "";
    return "<div class=hist-entry>" +
      "<span class='state " + esc(o.state) + "'>" + esc(o.state) + "</span> " +
      "<span class=muted>" + esc(fmtWhen(o.ts)) + "</span>" +
      (said ? "<pre>" + esc(said) + "</pre>" : "") +
      "</div>";
  }).join("");
  return "<div><b>Earlier passes</b>" + items + "</div>";
}

function detailHtml(path, r) {
  const parts = [];
  parts.push(
    "<div><b>Item</b> " + itemLink(r, r.itemId || "") +
    (r.kind ? " (" + esc(r.kind) + ")" : "") + "</div>",
  );
  if (r.branch) parts.push("<div><b>Branch</b> " + esc(r.branch) + "</div>");
  if (r.backend) parts.push("<div><b>Backend</b> " + esc(r.backend) + "</div>");
  if (r.costUsd !== undefined) {
    parts.push("<div><b>Cost</b> $" + esc(Number(r.costUsd).toFixed(4)) + "</div>");
  }
  if (r.tokensIn !== undefined || r.tokensOut !== undefined) {
    parts.push("<div><b>Tokens</b> in " + esc(r.tokensIn ?? 0) + " / out " + esc(r.tokensOut ?? 0) + "</div>");
  }
  parts.push("<div><b>Gate</b>" + gateStepsHtml(r.gate) + "</div>");
  if (r.error) parts.push("<div><b>Error</b><pre class=failed>" + esc(r.error) + "</pre></div>");
  if (r.summary) parts.push("<div><b>Comment</b><pre>" + esc(r.summary) + "</pre></div>");
  parts.push(outcomeHistoryHtml(r));
  if (r.prUrl) {
    parts.push(
      "<div><b>PR</b> <a href='" + esc(r.prUrl) + "'" + NEWTAB + ">" + esc(r.prUrl) + "</a></div>",
    );
  }
  parts.push(mergeButtonHtml(path, r));
  parts.push(artifactsHtml(path, r.artifacts));
  if (r.prNumber !== undefined) parts.push(prStatusHtml(prStatus.get(rowKey(path, r.runId))));
  parts.push(
    "<div class=muted>started " + esc(fmtWhen(r.startedAt)) +
    (r.finishedAt ? ", finished " + esc(fmtWhen(r.finishedAt)) : ", still running") +
    "</div>",
  );
  return parts.join("");
}

/** A failed row's reason on the summary line, truncated, full text on hover (TJ-1676). */
function errLine(r) {
  if (!r.error) return "";
  const oneLine = String(r.error).replace(/\\s+/g, " ").trim();
  const short = oneLine.length > 120 ? oneLine.slice(0, 119) + "…" : oneLine;
  return "<div class='row-err' title='" + esc(oneLine) + "'>" + esc(short) + "</div>";
}

/**
 * The pagination bar below a ghostrail's run table: first/prev/next/last and
 * a page-size dropdown, one independent set of controls per ghostrail
 * (TJ-1697).
 *
 * \`data\` is the last /api/runs response fetched for this ghostrail, or
 * undefined before the first one resolves. Until it arrives the total run
 * count is unknown, so the position reads "page N" with no "of M", and
 * next/last stay enabled rather than guessing there is nowhere further to go.
 */
function pagerHtml(g, data) {
  const pageSize = runPageSize.get(g.path) ?? DEFAULT_RUN_PAGE_SIZE;
  const page = runPage.get(g.path) ?? 1;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : undefined;
  const atStart = page <= 1;
  const atEnd = totalPages !== undefined && page >= totalPages;
  const pos = "page " + page + (totalPages !== undefined ? " of " + totalPages : "");
  const options = RUN_PAGE_SIZES.map((n) =>
    "<option value='" + n + "'" + (n === pageSize ? " selected" : "") + ">" + n + "</option>"
  ).join("");
  return "<div class='pager'>" +
    "<button class='pg-first' type='button' data-path='" + esc(g.path) + "'" +
    (atStart ? " disabled" : "") + " title='first page'>&laquo;</button>" +
    "<button class='pg-prev' type='button' data-path='" + esc(g.path) + "'" +
    (atStart ? " disabled" : "") + " title='previous page'>&lsaquo; prev</button>" +
    "<span class='pos'>" + esc(pos) + "</span>" +
    "<button class='pg-next' type='button' data-path='" + esc(g.path) + "'" +
    (atEnd ? " disabled" : "") + " title='next page'>next &rsaquo;</button>" +
    "<button class='pg-last' type='button' data-path='" + esc(g.path) + "'" +
    (atEnd ? " disabled" : "") + " title='last page'>&raquo;</button>" +
    "<label>show <select class='pg-size' data-path='" + esc(g.path) + "'>" + options +
    "</select> per page</label></div>";
}

function runsHtml(g, gi) {
  const data = runsData.get(g.path);
  const rows = data ? data.runs : g.runs;
  if (!rows.length) {
    return "<p class='none'>" + (g.health === "ok" ? "no runs yet" : esc(g.health)) + "</p>";
  }
  const body = rows.map((r, ri) => {
    const open = expanded.has(rowKey(g.path, r.runId));
    const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
    const pr = r.prUrl
      ? "<a href='" + esc(r.prUrl) + "'" + NEWTAB + ">#" + esc(r.prNumber) + "</a>"
      : "";
    const state = deriveState(g.path, r);
    const stateLabel = state === "ci-failed" ? "CI failed" : state;
    const queued = queuedCi.has(rowKey(g.path, r.runId));
    const fixCi = state === "ci-failed"
      ? "<button class='fix-ci' data-path='" + esc(g.path) + "' data-run='" + esc(r.runId) + "'" +
        (queued ? " disabled" : "") + ">" + (queued ? "queued" : "fix CI") + "</button>"
      : "";
    const main = "<tr>" +
      "<td><button class='twirl" + (open ? " open" : "") + "' id='t-" + gi + "-" + ri + "'" +
      " aria-expanded='" + open + "' data-path='" + esc(g.path) + "' data-run='" + esc(r.runId) + "'" +
      " title='show detail'>▶</button></td>" +
      "<td class=muted>" + esc(r.runId.slice(0, 8)) + "</td>" +
      "<td>" + itemLink(r, r.title || r.itemId || "") + errLine(r) + "</td>" +
      "<td class='state " + esc(state) + "'>" + esc(stateLabel) + fixCi + "</td>" +
      "<td>" + esc(r.backend || "") + "</td>" +
      "<td>" + gate + "</td>" +
      "<td>" + pr + "</td>" +
      "<td class=muted>" + esc(fmtWhen(r.startedAt)) + "</td></tr>";
    if (!open) return main;
    return main + "<tr><td colspan=8 class=detail-cell>" + detailHtml(g.path, r) + "</td></tr>";
  }).join("");
  return "<table class=runs><thead><tr><th></th><th>Run</th><th>Item</th><th>State</th>" +
    "<th>Backend</th><th>Gate</th><th>PR</th><th>When</th></tr></thead><tbody>" +
    body + "</tbody></table>" + pagerHtml(g, data);
}

// The log section: collapsed by default (\`specs/dashboard-log.spec.md\`). The
// countdown in its header is always visible, open or not; the log lines only
// render once it's expanded.
function logSectionHtml(g, gi) {
  const open = logOpen.has(g.path);
  const data = logData.get(g.path);
  const nextTickAt = data ? data.nextTickAt : undefined;
  const tickStartedAt = data ? data.tickStartedAt : undefined;
  const head = "<div class='log-head'>" +
    "<button class='twirl log-twirl" + (open ? " open" : "") + "' id='lt-" + gi + "'" +
    " aria-expanded='" + open + "' data-path='" + esc(g.path) + "' title='show log'>▶</button>" +
    "<span>log</span>" +
    "<span class='countdown' data-next='" + esc(nextTickAt === undefined ? "" : nextTickAt) +
    "' data-ticking='" + esc(tickStartedAt === undefined ? "" : tickStartedAt) + "'>" +
    fmtCountdown(nextTickAt, tickStartedAt) + "</span></div>";
  if (!open) return "<div class='log-section'>" + head + "</div>";

  const lines = data ? data.lines : [];
  const total = data ? data.total : 0;
  const body = lines.length
    ? "<div class='log-panel'><pre>" + esc(lines.join("\\n")) + "</pre></div>"
    : "<div class='log-panel muted'>no log yet</div>";
  const more = total > lines.length
    ? "<button class='load-more' type='button' data-path='" + esc(g.path) + "'>load more</button>"
    : "";
  return "<div class='log-section'>" + head + body + more + "</div>";
}

function render(ghostrails) {
  latest = ghostrails;
  const list = document.getElementById("list");
  if (!ghostrails.length) {
    list.innerHTML = '<p class="none">No ghostrails registered. <code>ghostrail init &lt;template&gt;</code> registers one.</p>';
    return;
  }
  list.innerHTML = ghostrails.map((g, gi) =>
    "<div class='gr'><div class='top'>" +
    "<label><input type='checkbox' " + (g.watch ? "checked" : "") + " data-path='" + esc(g.path) + "'> watch</label>" +
    "<span class='name'>" + esc(g.name) + "</span>" +
    "<span class='pill'>" + esc(g.state) + "</span>" +
    "<span class='path'>" + esc(g.path) + "</span>" +
    "<a class='review' href='" + esc(api("review?path=" + enc(g.path))) + "'>review</a>" +
    (g.releaseEnabled
      ? "<button class='release-btn' type='button' data-path='" + esc(g.path) +
        "'>release</button><span class='release-status'></span>"
      : "") +
    "</div>" + runsHtml(g, gi) + logSectionHtml(g, gi) + "</div>"
  ).join("");
}

/** The rows a ghostrail's table is showing right now: its fetched page of runs once one has arrived, else the five most recent /api/ghostrails already returned. */
function currentRuns(g) {
  const data = runsData.get(g.path);
  return data ? data.runs : g.runs;
}

/**
 * Fetch PR status for every expanded run with a PR, plus every collapsed
 * "done" run with a PR (so "CI failed" can show up in the summary row without
 * expanding anything), then repaint.
 */
async function refreshPrStatus() {
  const wanted = [];
  for (const g of latest) {
    for (const r of currentRuns(g)) {
      const k = rowKey(g.path, r.runId);
      if (r.prNumber === undefined) continue;
      if (expanded.has(k) || r.state === "done") wanted.push([k, g.path, r.runId]);
    }
  }
  if (!wanted.length) return;
  await Promise.all(wanted.map(async ([k, path, runId]) => {
    try {
      const res = await fetch(api("/api/pr-status?path=" + enc(path) + "&run=" + enc(runId)));
      prStatus.set(k, await res.json());
    } catch {
      // Leave whatever was last known. A dropped poll is not new information.
    }
  }));
  render(latest);
}

/**
 * Fetch the countdown (and, for an expanded section, the log lines) for every
 * ghostrail on the page. A collapsed section asks for \`limit=0\`, so a
 * ghostrail nobody has expanded costs a small JSON reply, not a log dump.
 */
async function refreshLogs() {
  if (!latest.length) return;
  await Promise.all(latest.map(async (g) => {
    const limit = logOpen.has(g.path) ? (logLimit.get(g.path) ?? LOG_PAGE) : 0;
    try {
      const res = await fetch(api("/api/log?path=" + enc(g.path) + "&limit=" + limit));
      if (res.ok) logData.set(g.path, await res.json());
    } catch {
      // Leave whatever was last known. A dropped poll is not new information.
    }
  }));
  render(latest);
}

/** One /api/runs request for one ghostrail's page, or undefined on any failure. */
async function fetchRunsPage(path, page, pageSize) {
  try {
    const res = await fetch(
      api("/api/runs?path=" + enc(path) + "&page=" + page + "&pageSize=" + pageSize),
    );
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

/**
 * Refetches every ghostrail's current page of runs (TJ-1697), keyed by
 * \`runPage\`/\`runPageSize\`, then repaints.
 *
 * A page left stranded past the real end — the page size grew past what is
 * left, or the run that anchored it was pruned — is clamped back onto the
 * real last page and refetched once, so the pager never sits on an empty page
 * while still claiming there is more.
 */
async function refreshRuns() {
  if (!latest.length) return;
  await Promise.all(latest.map(async (g) => {
    const pageSize = runPageSize.get(g.path) ?? DEFAULT_RUN_PAGE_SIZE;
    const page = runPage.get(g.path) ?? 1;
    let data = await fetchRunsPage(g.path, page, pageSize);
    if (data === undefined) return;
    const totalPages = Math.max(1, Math.ceil(data.total / pageSize));
    if (page > totalPages) {
      runPage.set(g.path, totalPages);
      data = await fetchRunsPage(g.path, totalPages, pageSize);
      if (data === undefined) return;
    }
    runsData.set(g.path, data);
  }));
  render(latest);
}

function firstRunPage(path) {
  if ((runPage.get(path) ?? 1) <= 1) return Promise.resolve();
  runPage.set(path, 1);
  return refreshRuns();
}

function prevRunPage(path) {
  const page = runPage.get(path) ?? 1;
  if (page <= 1) return Promise.resolve();
  runPage.set(path, page - 1);
  return refreshRuns();
}

function nextRunPage(path) {
  const data = runsData.get(path);
  if (data !== undefined) {
    const pageSize = runPageSize.get(path) ?? DEFAULT_RUN_PAGE_SIZE;
    const page = runPage.get(path) ?? 1;
    if (page >= Math.max(1, Math.ceil(data.total / pageSize))) return Promise.resolve();
  }
  runPage.set(path, (runPage.get(path) ?? 1) + 1);
  return refreshRuns();
}

/** Jumps to the last page, fetching once first if the total isn't known yet. */
async function lastRunPage(path) {
  let data = runsData.get(path);
  if (data === undefined) {
    await refreshRuns();
    data = runsData.get(path);
    if (data === undefined) return;
  }
  const pageSize = runPageSize.get(path) ?? DEFAULT_RUN_PAGE_SIZE;
  runPage.set(path, Math.max(1, Math.ceil(data.total / pageSize)));
  await refreshRuns();
}

function changeRunPageSize(path, size) {
  runPageSize.set(path, size);
  runPage.set(path, 1);
  return refreshRuns();
}

function toggle(path, runId, buttonId) {
  const k = rowKey(path, runId);
  if (expanded.has(k)) expanded.delete(k);
  else expanded.add(k);
  render(latest);
  // Re-render replaces the button that was clicked, so put focus back on its
  // successor. Positional ids are fine for this: the list has not changed.
  const btn = document.getElementById(buttonId);
  if (btn) btn.focus();
  if (expanded.has(k)) refreshPrStatus();
}

function toggleLog(path, buttonId) {
  if (logOpen.has(path)) {
    logOpen.delete(path);
  } else {
    logOpen.add(path);
    if (!logLimit.has(path)) logLimit.set(path, LOG_PAGE);
  }
  render(latest);
  const btn = document.getElementById(buttonId);
  if (btn) btn.focus();
  if (logOpen.has(path)) refreshLogs();
}

function loadMoreLog(path) {
  logLimit.set(path, (logLimit.get(path) ?? LOG_PAGE) + LOG_PAGE);
  refreshLogs();
}

async function postMerge(path, runId, button) {
  const status = button.parentElement.querySelector(".merge-status");
  button.disabled = true;
  if (status) status.textContent = "posting…";
  try {
    const res = await fetch(
      api("/api/merge?path=" + enc(path) + "&run=" + enc(runId)),
      { method: "POST" },
    );
    const data = await res.json();
    if (!res.ok || data.posted !== true) throw new Error(data.error || res.statusText);
    if (status) status.textContent = "posted — the next respond pass will pick it up";
  } catch (err) {
    if (status) status.textContent = "failed: " + err.message;
    button.disabled = false;
  }
}

async function postRelease(path, button) {
  const status = button.nextElementSibling;
  button.disabled = true;
  if (status) status.textContent = "queuing…";
  try {
    const res = await fetch(api("/api/release?path=" + enc(path)), { method: "POST" });
    const data = await res.json();
    if (!res.ok || data.queued !== true) throw new Error(data.error || res.statusText);
    if (status) status.textContent = "queued — the next watch tick will cut it";
  } catch (err) {
    if (status) status.textContent = "failed: " + err.message;
  } finally {
    button.disabled = false;
  }
}

const list = document.getElementById("list");

list.addEventListener("click", (e) => {
  // Checked before the generic \`.twirl\` below: a log section's twirl carries
  // both classes, and it has no \`data-run\` for \`toggle\` to key on.
  const logTwirlBtn = e.target.closest(".log-twirl");
  if (logTwirlBtn) {
    toggleLog(logTwirlBtn.dataset.path, logTwirlBtn.id);
    return;
  }
  const twirlBtn = e.target.closest(".twirl");
  if (twirlBtn) {
    toggle(twirlBtn.dataset.path, twirlBtn.dataset.run, twirlBtn.id);
    return;
  }
  const loadMoreBtn = e.target.closest(".load-more");
  if (loadMoreBtn) {
    loadMoreLog(loadMoreBtn.dataset.path);
    return;
  }
  const mergeBtn = e.target.closest(".merge-btn");
  if (mergeBtn) {
    postMerge(mergeBtn.dataset.path, mergeBtn.dataset.run, mergeBtn);
    return;
  }
  const releaseBtn = e.target.closest(".release-btn");
  if (releaseBtn) {
    postRelease(releaseBtn.dataset.path, releaseBtn);
    return;
  }
  const fixCi = e.target.closest(".fix-ci");
  if (fixCi) {
    queueCiFix(fixCi.dataset.path, fixCi.dataset.run, fixCi);
    return;
  }
  const pgFirst = e.target.closest(".pg-first");
  if (pgFirst) {
    firstRunPage(pgFirst.dataset.path);
    return;
  }
  const pgPrev = e.target.closest(".pg-prev");
  if (pgPrev) {
    prevRunPage(pgPrev.dataset.path);
    return;
  }
  const pgNext = e.target.closest(".pg-next");
  if (pgNext) {
    nextRunPage(pgNext.dataset.path);
    return;
  }
  const pgLast = e.target.closest(".pg-last");
  if (pgLast) lastRunPage(pgLast.dataset.path);
});

list.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.matches("select.pg-size")) {
    changeRunPageSize(t.dataset.path, Number(t.value));
    return;
  }
  if (!t.matches("input[type=checkbox]")) return;
  const wanted = t.checked;
  const before = !wanted;
  // Undo the browser's own flip before anything else runs: nothing is true
  // until the server confirms it, so the box shows the old value, not the
  // clicked one, for the whole width of the request.
  t.checked = before;
  t.indeterminate = true;
  t.disabled = true;
  try {
    const res = await fetch(api("/api/watch"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: t.dataset.path, watch: wanted }),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    render((await res.json()).ghostrails);
  } catch (err) {
    t.indeterminate = false;
    t.disabled = false;
    t.checked = before;
    alert("could not update: " + err.message);
  }
});

async function load() {
  try {
    const res = await fetch(api("/api/ghostrails"));
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    render((await res.json()).ghostrails);
    await refreshRuns();
    await refreshPrStatus();
    await refreshLogs();
  } catch (err) {
    document.getElementById("list").innerHTML = '<p class="err">' + esc(err.message) + "</p>";
  }
}
load();
setInterval(load, 10000);
// Ticks every countdown down by one second between polls, without touching
// anything else on the page (no re-fetch, no re-render of the log or run
// tables, so an open log panel's scroll position and an in-flight "load
// more" are both left alone).
setInterval(() => {
  for (const el of document.querySelectorAll(".countdown")) {
    const raw = el.getAttribute("data-next");
    const ticking = el.getAttribute("data-ticking");
    el.textContent = fmtCountdown(
      raw ? Number(raw) : undefined,
      ticking ? Number(ticking) : undefined,
    );
  }
}, 1000);
</script>
`;
