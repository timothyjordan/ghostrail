import { IN_PROGRESS_STATE } from "../store/events.js";
import { renderSharedClientScript } from "../ui/shared-script.js";
import { FAVICON_DATA_URI, SHARED_THEME_CSS, renderGhostMarkSvg } from "../ui/theme.js";
import { STABILITY_NOTICE, VERSION } from "../version.js";

/** The self-contained board page: polls the read API and renders runs + stats. */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}" />
<title>ghostrail board</title>
<style>
${SHARED_THEME_CSS}
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.34rem 0.72rem;
    border-radius: 6px;
    background: rgba(16, 22, 43, 0.8);
    border: 1px solid rgba(167, 188, 232, 0.16);
    color: var(--ink-primary);
    font-family: var(--font-mono);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease;
  }
  .toggle:hover {
    border-color: var(--border-brass);
    background: var(--bg-timber-elevated);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 0.85rem;
    margin-bottom: 1.25rem;
  }
  .stat {
    position: relative;
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 1px solid var(--border-timber);
    border-top: 2px solid var(--border-brass);
    border-radius: var(--radius-md);
    padding: 0.85rem 1.05rem;
    box-shadow: 0 10px 24px -10px rgba(4, 7, 18, 0.65);
    font-family: var(--font-mono);
    font-size: 0.74rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }
  .stat b {
    display: block;
    font-family: var(--font-display);
    font-size: 1.65rem;
    font-weight: 800;
    letter-spacing: -0.025em;
    line-height: 1.1;
    color: var(--ink-primary);
    font-variant-numeric: tabular-nums;
    text-transform: none;
    margin-bottom: 0.25rem;
  }
  .board-deck {
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 2px solid #463326;
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-deck);
    overflow: hidden;
  }
</style>
</head>
<body>
<div class="shell">
<header class="departure-bar">
  <div class="dep-brand">
    ${renderGhostMarkSvg(30)}
    <h1>ghostrail board</h1>
  </div>
  <div class="dep-actions">
    <span class="signal-lamp" aria-hidden="true"></span>
    <label class="toggle"><input type="checkbox" id="running" /> running</label>
    <span class="version-pill">v${VERSION}</span>
  </div>
</header>
<div class="stats" id="stats"></div>
<div class="board-deck">
  <div class="table-wrap">
    <table class="board-table"><thead><tr><th></th><th>Run</th><th>Item</th><th>State</th><th>Backend</th><th>Gate</th><th>PR</th><th>When</th></tr></thead>
    <tbody id="rows"></tbody></table>
  </div>
</div>
<script>
${renderSharedClientScript({ quote: '"', includeSummaryHelpers: true })}
const expanded = new Set();
const detailHtml = new Map();
const prStatusCache = new Map();
const queuedCi = new Set();
const ciFixPending = new Set();
let refreshing = false;
let actionGen = 0;

// The summary table's State cell: the live PR status once it resolves to
// something terminal (e.g. "merged" instead of "done"); otherwise a "done"
// row with a still-open PR shows "ci-failed" once its live status confirms a
// failing check; every other row keeps its stored/fallback state.
function deriveState(r) {
  const status = prStatusCache.get(r.runId);
  if (isTerminalPrStatus(status)) return status.state;
  if (r.state === "done" && r.prNumber !== undefined && ciFailed(status)) {
    return "ci-failed";
  }
  return r.state || ${JSON.stringify(IN_PROGRESS_STATE)};
}

async function queueCiFix(runId, btn) {
  if (queuedCi.has(runId) || ciFixPending.has(runId)) return;
  ciFixPending.add(runId);
  btn.disabled = true;
  try {
    const res = await fetch(api("api/runs/" + encodeURIComponent(runId) + "/queue-ci-fix"), {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    if (!res.ok) throw new Error("queue failed");
    queuedCi.add(runId);
    ciFixPending.delete(runId);
    btn.textContent = "queued";
    const live = document.querySelector && document.querySelector('.fix-ci[data-run-id="' + runId + '"]');
    if (live) {
      live.disabled = true;
      live.textContent = "queued";
    }
  } catch {
    ciFixPending.delete(runId);
    btn.disabled = false;
    const live = document.querySelector && document.querySelector('.fix-ci[data-run-id="' + runId + '"]');
    if (live) live.disabled = false;
  }
}

function artifactsHtml(artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) =>
    "<li>" + link(api("api/artifacts/" + a.hash), esc(a.name)) + "</li>"
  ).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function detailBodyHtml(row) {
  const parts = [];
  const itemLabel = esc(row.itemId || "");
  const item = row.url ? extLink(row.url, itemLabel) : itemLabel;
  parts.push("<div><b>Item</b> " + item + (row.kind ? " (" + esc(row.kind) + ")" : "") + "</div>");
  if (row.branch) parts.push("<div><b>Branch</b> " + esc(row.branch) + "</div>");
  if (row.costUsd !== undefined) {
    parts.push("<div><b>Cost</b> $" + esc(Number(row.costUsd).toFixed(4)) + "</div>");
  }
  if (row.tokensIn !== undefined || row.tokensOut !== undefined) {
    parts.push("<div><b>Tokens</b> in " + esc(row.tokensIn ?? 0) + " / out " + esc(row.tokensOut ?? 0) + "</div>");
  }
  parts.push("<div><b>Gate</b>" + gateStepsHtml(row.gate) + "</div>");
  if (row.error) parts.push("<div><b>Error</b><pre class=failed>" + esc(row.error) + "</pre></div>");
  if (row.summary) parts.push("<div><b>Comment</b><pre>" + esc(row.summary) + "</pre></div>");
  parts.push(outcomeHistoryHtml(row));
  if (row.prUrl) {
    parts.push("<div><b>PR</b> " + extLink(row.prUrl, esc(row.prUrl)) + "</div>");
  }
  parts.push(artifactsHtml(row.artifacts));
  parts.push(
    "<div class=muted>started " + esc(fmtWhen(row.startedAt)) +
    (row.finishedAt ? ", finished " + esc(fmtWhen(row.finishedAt)) : ", still running") +
    "</div>",
  );
  return parts.join("");
}

async function loadDetail(runId) {
  let row;
  try {
    const res = await fetch(api("api/runs/" + encodeURIComponent(runId)));
    if (!res.ok) return;
    row = (await res.json()).row;
  } catch {
    return;
  }
  let html = detailBodyHtml(row);
  if (row.prNumber !== undefined) {
    html += '<div class="pr-status" data-run-id="' + esc(runId) + '">' +
      prStatusHtml(prStatusCache.get(runId)) + "</div>";
  }
  detailHtml.set(runId, html);
  paintDetail(runId);
  if (row.prNumber !== undefined) await loadPrStatus(runId);
}

async function loadPrStatus(runId) {
  let status;
  try {
    status = await (await fetch(api("api/runs/" + encodeURIComponent(runId) + "/pr-status"))).json();
  } catch {
    return;
  }
  prStatusCache.set(runId, status);
  const el = document.querySelector('.pr-status[data-run-id="' + runId + '"]');
  if (el) el.innerHTML = prStatusHtml(status);
}

function paintDetail(runId) {
  const cell = document.getElementById("detail-" + runId);
  if (cell) cell.innerHTML = detailHtml.get(runId) || "<div class=muted>loading…</div>";
}

function toggle(runId) {
  if (expanded.has(runId)) {
    expanded.delete(runId);
  } else {
    expanded.add(runId);
    if (!detailHtml.has(runId)) loadDetail(runId);
  }
  const btn = document.querySelector('.twirl[data-run-id="' + runId + '"]');
  if (btn) btn.classList.toggle("open", expanded.has(runId));
  const detailRow = document.getElementById("detail-row-" + runId);
  if (detailRow) detailRow.style.display = expanded.has(runId) ? "table-row" : "none";
  if (expanded.has(runId)) paintDetail(runId);
}

function rowHtml(r) {
  const isOpen = expanded.has(r.runId);
  const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
  const pr = r.prUrl ? extLink(r.prUrl, "#" + esc(r.prNumber)) : "";
  const when = fmtWhen(r.startedAt);
  const itemLabel = esc(r.title || r.itemId || "");
  const item = (r.url ? extLink(r.url, itemLabel) : itemLabel) + errLine(r);
  const state = deriveState(r);
  const stateLabel = state === "ci-failed" ? "CI failed" : state;
  const queued = queuedCi.has(r.runId);
  const pending = ciFixPending.has(r.runId);
  const fixCi = state === "ci-failed"
    ? "<button class='fix-ci' data-run-id='" + esc(r.runId) + "'" +
      (queued || pending ? " disabled" : "") + ">" +
      (queued ? "queued" : "fix CI") + "</button>"
    : "";
  const main = "<tr class=run-row>" +
    "<td><button class='twirl" + (isOpen ? " open" : "") + "' data-run-id='" + esc(r.runId) + "'>▶</button></td>" +
    "<td class=muted>" + esc(r.runId.slice(0, 8)) + "</td>" +
    "<td>" + item + "</td>" +
    "<td class='state " + esc(state) + "'>" + esc(stateLabel) + fixCi + "</td>" +
    "<td>" + esc(r.backend || "") + "</td>" +
    "<td>" + gate + "</td>" +
    "<td>" + pr + "</td>" +
    "<td class=muted>" + esc(when) + "</td></tr>";
  const cellContent = isOpen ? (detailHtml.get(r.runId) || "<div class=muted>loading…</div>") : "";
  const detail = "<tr class=detail-row id='detail-row-" + esc(r.runId) + "'" +
    " style='display:" + (isOpen ? "table-row" : "none") + "'>" +
    "<td colspan=8 class=detail-cell id='detail-" + esc(r.runId) + "'>" + cellContent + "</td></tr>";
  return main + detail;
}

document.getElementById("rows").addEventListener("click", (e) => {
  const twirl = e.target.closest(".twirl");
  if (twirl) {
    toggle(twirl.dataset.runId);
    return;
  }
  const fixCi = e.target.closest(".fix-ci");
  if (fixCi) queueCiFix(fixCi.dataset.runId, fixCi);
});

const runningBox = document.getElementById("running");
let toggling = false;
runningBox.addEventListener("change", async () => {
  const wanted = runningBox.checked;
  const before = !wanted;
  // Undo the browser's own flip before anything else runs: nothing is true
  // until the server confirms it, so the box shows the old value, not the
  // clicked one, for the whole width of the request.
  runningBox.checked = before;
  runningBox.indeterminate = true;
  toggling = true;
  runningBox.disabled = true;
  try {
    const res = await fetch(api("api/control"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: wanted }),
    });
    if (!res.ok) throw new Error("toggle failed");
    const state = await res.json();
    actionGen++;
    runningBox.checked = state.enabled;
  } catch {
    runningBox.checked = before;
  } finally {
    runningBox.indeterminate = false;
    runningBox.disabled = false;
    toggling = false;
  }
});
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const gen = actionGen;
  try {
    const [runs, stats, control] = await Promise.all([
      fetch(api("api/runs")).then((r) => r.json()),
      fetch(api("api/stats")).then((r) => r.json()),
      fetch(api("api/control")).then((r) => r.json()),
    ]);
    // So the summary table's State cell can show a live "merged"/"closed" or
    // "ci-failed" without the row being expanded. Skips rows already known
    // terminal, so this does not grow into polling every historical PR.
    await Promise.all(
      runs
        .filter((r) => r.prNumber !== undefined && !isTerminalPrStatus(prStatusCache.get(r.runId)))
        .map((r) => loadPrStatus(r.runId)),
    );
    if (!toggling && gen === actionGen) runningBox.checked = control.enabled;
    document.getElementById("stats").innerHTML = [
      ["runs", stats.total],
      ["success", (stats.successRate * 100).toFixed(0) + "%"],
      ["PRs", stats.prCount],
    ].map(([k, v]) => '<div class="stat"><b>' + esc(v) + "</b>" + esc(k) + "</div>").join("");
    document.getElementById("rows").innerHTML = runs.map(rowHtml).join("");
    for (const runId of expanded) loadDetail(runId);
  } finally {
    refreshing = false;
  }
}
refresh();
setInterval(refresh, 5000);
</script>
<footer class="notice">${STABILITY_NOTICE}</footer>
</div>
</body>
</html>`;
