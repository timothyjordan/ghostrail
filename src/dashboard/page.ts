import { IN_PROGRESS_STATE } from "../store/events.js";
import { renderSharedClientScript } from "../ui/shared-script.js";
import { FAVICON_DATA_URI, SHARED_THEME_CSS, renderGhostMarkSvg } from "../ui/theme.js";
import { STABILITY_NOTICE, VERSION } from "../version.js";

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
export const DASHBOARD_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}" />
<title>ghostrails</title>
<style>
${SHARED_THEME_CSS}
  .gr {
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 2px solid #463326;
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-deck);
    margin-bottom: 1.15rem;
    overflow: hidden;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    flex-wrap: wrap;
    padding: 0.78rem 1.05rem;
    background: linear-gradient(180deg, #241b15 0%, #1b1512 100%);
    border-bottom: 1px solid var(--border-timber);
  }
  .top label {
    display: inline-flex;
    align-items: center;
    gap: 0.42rem;
    padding: 0.25rem 0.6rem;
    border-radius: 6px;
    background: rgba(16, 22, 43, 0.78);
    border: 1px solid rgba(167, 188, 232, 0.14);
    font-family: var(--font-mono);
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--ink-primary);
    cursor: pointer;
    transition: border-color 140ms ease;
  }
  .top label:hover {
    border-color: var(--border-brass);
  }
  .name {
    font-family: var(--font-display);
    font-size: 1.05rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink-primary);
  }
  .path {
    font-family: var(--font-mono);
    font-size: 0.76rem;
    color: var(--ink-muted);
    background: rgba(16, 22, 44, 0.72);
    border: 1px solid var(--border-subtle);
    border-radius: 5px;
    padding: 0.14rem 0.48rem;
    overflow-wrap: anywhere;
  }
  .pill {
    font-family: var(--font-mono);
    font-size: 0.72rem;
    font-weight: 600;
    padding: 0.16rem 0.54rem;
    border-radius: var(--radius-pill);
    background: rgba(132, 147, 181, 0.14);
    color: var(--ink-secondary);
    border: 1px solid var(--border-subtle);
  }
  .pill[data-state="active"] {
    background: rgba(74, 222, 128, 0.14);
    color: var(--signal-green);
    border-color: rgba(74, 222, 128, 0.34);
  }
  .pill[data-state="failed"] {
    background: rgba(248, 113, 113, 0.14);
    color: var(--signal-rose);
    border-color: rgba(248, 113, 113, 0.36);
  }
  .pill[data-state="activating"],
  .pill[data-state="reloading"],
  .pill[data-state="deactivating"] {
    background: rgba(245, 184, 65, 0.14);
    color: var(--lantern-bright);
    border-color: rgba(245, 184, 65, 0.36);
  }
  .review {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    padding: 0.3rem 0.68rem;
    border-radius: 6px;
    background: rgba(16, 22, 43, 0.8);
    border: 1px solid rgba(167, 188, 232, 0.16);
    color: var(--ink-secondary);
    font-family: var(--font-mono);
    font-size: 0.78rem;
    font-weight: 600;
    text-decoration: none;
    transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
  }
  .review:hover {
    border-color: var(--border-brass);
    color: var(--lantern-bright);
    background: var(--bg-timber-elevated);
  }
  .none {
    color: var(--ink-muted);
    font-size: 0.9rem;
    margin: 0;
    padding: 0.95rem 1.1rem;
  }
  #list > .none {
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 1px solid var(--border-timber);
    border-radius: var(--radius-md);
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    cursor: pointer;
  }
  .merge-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
    margin-top: 0.3rem;
  }
  .merge-status,
  .release-status {
    font-family: var(--font-mono);
    font-size: 0.78rem;
    color: var(--ink-secondary);
  }
  .pager {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    padding: 0.65rem 1.05rem;
    border-top: 1px solid rgba(167, 188, 232, 0.1);
    background: rgba(11, 16, 38, 0.35);
    font-family: var(--font-mono);
    font-size: 0.78rem;
    color: var(--ink-secondary);
  }
  .pager .pos {
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
    padding-inline: 0.25rem;
  }
  .pager label {
    margin-left: auto;
    color: var(--ink-muted);
    font-size: 0.76rem;
  }
  .pager select {
    font-family: var(--font-mono);
    font-size: 0.78rem;
    background: var(--bg-rail-slot);
    color: var(--ink-primary);
    border: 1px solid var(--border-timber);
    border-radius: 6px;
    padding: 0.22rem 0.45rem;
  }
  .log-section {
    padding: 0.65rem 1.05rem 0.8rem;
    border-top: 1px solid var(--border-timber);
    background: rgba(7, 11, 25, 0.36);
  }
  .log-head {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    font-family: var(--font-mono);
    font-size: 0.8rem;
    color: var(--ink-secondary);
  }
  .countdown {
    color: var(--ink-muted);
    font-size: 0.76rem;
    font-variant-numeric: tabular-nums;
  }
  .log-panel {
    margin-top: 0.55rem;
    max-height: 30rem;
    overflow-y: auto;
    border-radius: var(--radius-sm);
    padding: 0.7rem 0.9rem;
    background: var(--bg-void);
    border: 1px solid var(--border-timber);
  }
  .log-panel pre {
    white-space: pre-wrap;
    word-break: break-word;
    margin: 0;
    font: 0.8rem/1.48 var(--font-mono);
    color: var(--ink-secondary);
  }
  .load-more {
    display: inline-block;
    margin-top: 0.55rem;
    font-family: var(--font-mono);
    font-size: 0.78rem;
    cursor: pointer;
    background: none;
    border: none;
    color: var(--lantern-bright);
    text-decoration: underline;
    text-underline-offset: 0.22em;
    padding: 0;
  }
  .load-more:hover {
    color: var(--ink-primary);
  }
</style>
</head>
<body>
<div class="shell">
<header class="departure-bar">
  <div class="dep-brand">
    ${renderGhostMarkSvg(30)}
    <h1>ghostrails <span class="ver">v${VERSION}</span></h1>
  </div>
  <div class="dep-actions">
    <span class="signal-lamp" aria-hidden="true"></span>
  </div>
</header>
<p class="sub">The checkbox is what <code>ghostrail start</code> should bring up. The pill beside it is what is running right now.</p>
<div id="list"><span class="muted">loading…</span></div>
<footer class="notice">${STABILITY_NOTICE}</footer>
</div>
<script>
${renderSharedClientScript({ quote: "'", includeSummaryHelpers: true })}
// The item's label, linked to whatever the run's \`url\` points at (the tracker
// issue for a fix-loop run, the PR for a respond pass) when the row has one.
const itemLink = (r, label) => extLink(r.url, esc(label));

// Expanded rows, fetched PR status, and in-flight control states outlive a
// re-render so the 10s poll never collapses detail panels, wipes status text,
// re-enables in-flight buttons, or reverts confirmed checkbox toggles.
const expanded = new Set();
const prStatus = new Map();
const queuedCi = new Set();
const ciFixPending = new Set();
const watchPending = new Map();
const mergeState = new Map();
const releaseState = new Map();
const rowKey = (path, runId) => JSON.stringify([path, runId]);
let latest = [];
let loading = false;
let actionGen = 0;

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

// Live terminal PR status ("merged"/"closed") wins over "done"; otherwise a
// "done" row with a still-open PR shows "ci-failed" once its live status
// confirms a failing check; every other row keeps its stored/fallback state.
function deriveState(path, r) {
  const status = prStatus.get(rowKey(path, r.runId));
  if (isTerminalPrStatus(status)) return status.state;
  if (r.state === "done" && r.prNumber !== undefined && ciFailed(status)) {
    return "ci-failed";
  }
  return r.state || ${JSON.stringify(IN_PROGRESS_STATE)};
}

async function queueCiFix(path, runId, btn) {
  const k = rowKey(path, runId);
  if (queuedCi.has(k) || ciFixPending.has(k)) return;
  ciFixPending.add(k);
  btn.disabled = true;
  try {
    const res = await fetch(api("/api/queue-ci-fix?path=" + enc(path) + "&run=" + enc(runId)), {
      method: "POST",
    });
    if (!res.ok) throw new Error("queue failed");
    queuedCi.add(k);
    ciFixPending.delete(k);
    if (latest.length) render(latest);
  } catch {
    ciFixPending.delete(k);
    btn.disabled = false;
    if (latest.length) render(latest);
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

function artifactsHtml(path, artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) => {
    const href = api("/api/artifact?path=" + enc(path) + "&hash=" + enc(a.hash));
    return "<li>" + link(href, esc(a.name)) + "</li>";
  }).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function mergeButtonHtml(path, r) {
  if (r.prNumber === undefined) return "";
  const st = mergeState.get(rowKey(path, r.runId));
  return "<div class='merge-row'><button class='merge-btn' type='button' data-path='" + esc(path) +
    "' data-run='" + esc(r.runId) + "'" + (st && st.disabled ? " disabled" : "") +
    ">resolve conflicts and merge</button>" +
    "<span class='merge-status'>" + esc(st ? st.text : "") + "</span></div>";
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
    parts.push("<div><b>PR</b> " + extLink(r.prUrl, esc(r.prUrl)) + "</div>");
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
    const k = rowKey(g.path, r.runId);
    const open = expanded.has(k);
    const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
    const pr = r.prUrl ? extLink(r.prUrl, "#" + esc(r.prNumber)) : "";
    const state = deriveState(g.path, r);
    const stateLabel = state === "ci-failed" ? "CI failed" : state;
    const queued = queuedCi.has(k);
    const pending = ciFixPending.has(k);
    const fixCi = state === "ci-failed"
      ? "<button class='fix-ci' data-path='" + esc(g.path) + "' data-run='" + esc(r.runId) + "'" +
        (queued || pending ? " disabled" : "") + ">" + (queued ? "queued" : "fix CI") + "</button>"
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
    return main + "<tr class=detail-row><td colspan=8 class=detail-cell>" + detailHtml(g.path, r) + "</td></tr>";
  }).join("");
  return "<div class='table-wrap'><table class=runs><thead><tr><th></th><th>Run</th><th>Item</th><th>State</th>" +
    "<th>Backend</th><th>Gate</th><th>PR</th><th>When</th></tr></thead><tbody>" +
    body + "</tbody></table></div>" + pagerHtml(g, data);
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
  list.innerHTML = ghostrails.map((g, gi) => {
    const pendingWatch = watchPending.has(g.path);
    const checked = pendingWatch ? watchPending.get(g.path) : g.watch;
    const rel = releaseState.get(g.path);
    return "<div class='gr'><div class='top'>" +
      "<label><input type='checkbox'" + (checked ? " checked" : "") +
      (pendingWatch ? " disabled" : "") + " data-path='" + esc(g.path) + "'> watch</label>" +
      "<span class='name'>" + esc(g.name) + "</span>" +
      "<span class='pill' data-state='" + esc(g.state) + "'>" + esc(g.state) + "</span>" +
      "<span class='path'>" + esc(g.path) + "</span>" +
      "<a class='review' href='" + esc(api("review?path=" + enc(g.path))) + "'>review</a>" +
      (g.releaseEnabled
        ? "<button class='release-btn' type='button' data-path='" + esc(g.path) + "'" +
          (rel && rel.disabled ? " disabled" : "") + ">release</button><span class='release-status'>" +
          esc(rel ? rel.text : "") + "</span>"
        : "") +
      "</div>" + runsHtml(g, gi) + logSectionHtml(g, gi) + "</div>";
  }).join("");
  if (watchPending.size > 0 && typeof list.querySelectorAll === "function") {
    for (const box of list.querySelectorAll("input[type=checkbox]")) {
      if (watchPending.has(box.dataset.path)) box.indeterminate = true;
    }
  }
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
      if (isTerminalPrStatus(prStatus.get(k))) continue;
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
  const k = rowKey(path, runId);
  const cur = mergeState.get(k);
  if (cur && cur.disabled) return;
  const status = button.parentElement && button.parentElement.querySelector(".merge-status");
  mergeState.set(k, { disabled: true, text: "posting…" });
  button.disabled = true;
  if (status) status.textContent = "posting…";
  try {
    const res = await fetch(
      api("/api/merge?path=" + enc(path) + "&run=" + enc(runId)),
      { method: "POST" },
    );
    const data = await res.json();
    if (!res.ok || data.posted !== true) throw new Error(data.error || res.statusText);
    const msg = "posted — the next respond pass will pick it up";
    mergeState.set(k, { disabled: true, text: msg });
    if (latest.length) render(latest);
    else if (status) status.textContent = msg;
  } catch (err) {
    const msg = "failed: " + err.message;
    mergeState.set(k, { disabled: false, text: msg });
    if (latest.length) render(latest);
    else {
      if (status) status.textContent = msg;
      button.disabled = false;
    }
  }
}

async function postRelease(path, button) {
  const cur = releaseState.get(path);
  if (cur && cur.disabled) return;
  const status = button.nextElementSibling;
  releaseState.set(path, { disabled: true, text: "queuing…" });
  button.disabled = true;
  if (status) status.textContent = "queuing…";
  try {
    const res = await fetch(api("/api/release?path=" + enc(path)), { method: "POST" });
    const data = await res.json();
    if (!res.ok || data.queued !== true) throw new Error(data.error || res.statusText);
    const msg = "queued — the next watch tick will cut it";
    releaseState.set(path, { disabled: false, text: msg });
    if (latest.length) render(latest);
    else {
      if (status) status.textContent = msg;
      button.disabled = false;
    }
  } catch (err) {
    const msg = "failed: " + err.message;
    releaseState.set(path, { disabled: false, text: msg });
    if (latest.length) render(latest);
    else {
      if (status) status.textContent = msg;
      button.disabled = false;
    }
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
  const path = t.dataset.path;
  const wanted = t.checked;
  const before = !wanted;
  // Undo the browser's own flip before anything else runs: nothing is true
  // until the server confirms it, so the box shows the old value, not the
  // clicked one, for the whole width of the request.
  t.checked = before;
  t.indeterminate = true;
  t.disabled = true;
  watchPending.set(path, before);
  try {
    const res = await fetch(api("/api/watch"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, watch: wanted }),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    const data = await res.json();
    watchPending.delete(path);
    actionGen++;
    render(data.ghostrails);
  } catch (err) {
    watchPending.delete(path);
    t.indeterminate = false;
    t.disabled = false;
    t.checked = before;
    if (latest.length) render(latest);
    alert("could not update: " + err.message);
  }
});

async function load() {
  if (loading) return;
  loading = true;
  const gen = actionGen;
  try {
    const res = await fetch(api("/api/ghostrails"));
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    const data = await res.json();
    // If a user watch toggle confirmed while /api/ghostrails was in flight,
    // preserve the confirmed watch flags from latest rather than reverting
    // them to the stale snapshot, while still refreshing runs and logs.
    const ghostrails = gen === actionGen
      ? data.ghostrails
      : data.ghostrails.map((g) => {
          const prev = latest.find((p) => p.path === g.path);
          return prev ? { ...g, watch: prev.watch } : g;
        });
    render(ghostrails);
    await refreshRuns();
    await refreshPrStatus();
    await refreshLogs();
  } catch (err) {
    if (gen === actionGen) {
      document.getElementById("list").innerHTML = '<p class="err">' + esc(err.message) + "</p>";
    }
  } finally {
    loading = false;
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
</body>
</html>`;
