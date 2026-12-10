import { NON_FAILING_CONCLUSIONS } from "../publish/githost.js";
import { IN_PROGRESS_STATE } from "../store/events.js";
import { STABILITY_NOTICE } from "../version.js";

/** The self-contained board page: polls the read API and renders runs + stats. */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ghostrail board</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 1.5rem; }
  h1 { font-size: 1.1rem; margin: 0 0 1rem; }
  .stats { display: flex; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
  .stat { border: 1px solid #8884; border-radius: 8px; padding: .5rem .75rem; }
  .stat b { display: block; font-size: 1.3rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid #8883; }
  .state { font-weight: 600; }
  .hist-entry { margin: 6px 0 0 0; padding-left: 8px; border-left: 2px solid #ddd; }
  .row-err { font-size: 12px; color: #b3261e; margin-top: 2px; overflow-wrap: anywhere; }
  .done, .merged, .responded { color: #2a9d3a; } .failed { color: #d33; } .blocked, .abandoned { color: #d90; }
  .noop, .skipped, .closed { opacity: .6; } .muted { opacity: .6; }
  .ci-failed { color: #d33; }
  .fix-ci {
    font: inherit; font-size: .8em; margin-left: .4rem; padding: .05rem .4rem;
    border-radius: 4px; border: 1px solid currentColor; background: none; cursor: pointer;
  }
  .fix-ci:disabled { cursor: default; opacity: .6; }
  a { color: inherit; }
  .twirl {
    background: none; border: none; cursor: pointer; font: inherit; padding: 0 .3rem;
    display: inline-block; transition: transform .15s ease;
  }
  .twirl.open { transform: rotate(90deg); }
  .detail-cell { padding: .75rem 1.5rem; background: #8881; }
  .detail-cell > div { margin-bottom: .5rem; }
  .detail-cell pre { white-space: pre-wrap; word-break: break-word; margin: .25rem 0 0; font: inherit; }
  .subtable { border-collapse: collapse; margin-top: .25rem; }
  .subtable td { padding: .15rem .5rem .15rem 0; border-bottom: none; }
  .detail-cell ul { margin: .25rem 0 0; padding-left: 1.2rem; }
  .toggle { font-size: .8rem; font-weight: normal; margin-left: .75rem; }
  footer.notice { margin-top: 1.5rem; opacity: .6; font-size: .85em; }
</style>
</head>
<body>
<h1>ghostrail board <label class="toggle"><input type="checkbox" id="running" /> running</label></h1>
<div class="stats" id="stats"></div>
<table><thead><tr><th></th><th>Run</th><th>Item</th><th>State</th><th>Backend</th><th>Gate</th><th>PR</th><th>When</th></tr></thead>
<tbody id="rows"></tbody></table>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));
// Every link on the board opens in a new tab. rel="noopener noreferrer" always
// rides along with target="_blank": without it the opened page's script can
// reach back into window.opener and repoint this tab.
const NEW_TAB = 'target="_blank" rel="noopener noreferrer"';
const link = (href, label) => '<a href="' + esc(href) + '" ' + NEW_TAB + '>' + label + "</a>";
const expanded = new Set();
const detailHtml = new Map();
const prStatusCache = new Map();
const queuedCi = new Set();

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
  if (queuedCi.has(runId)) return;
  btn.disabled = true;
  try {
    const res = await fetch("api/runs/" + encodeURIComponent(runId) + "/queue-ci-fix", {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    if (!res.ok) throw new Error("queue failed");
    queuedCi.add(runId);
    btn.textContent = "queued";
  } catch {
    btn.disabled = false;
  }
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

function artifactsHtml(artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) =>
    "<li>" + link("api/artifacts/" + a.hash, esc(a.name)) + "</li>"
  ).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function checkLineHtml(c) {
  const label = c.conclusion || c.status;
  const cls = c.conclusion === "success"
    ? "done"
    : c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion)
      ? "failed"
      : "muted";
  const name = c.url ? link(c.url, esc(c.name)) : esc(c.name);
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

function detailBodyHtml(row) {
  const parts = [];
  const itemLabel = esc(row.itemId || "");
  const item = row.url ? link(row.url, itemLabel) : itemLabel;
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
    parts.push("<div><b>PR</b> " + link(row.prUrl, esc(row.prUrl)) + "</div>");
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
    const res = await fetch("api/runs/" + encodeURIComponent(runId));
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
    status = await (await fetch("api/runs/" + encodeURIComponent(runId) + "/pr-status")).json();
  } catch {
    return;
  }
  prStatusCache.set(runId, status);
  const el = document.querySelector('.pr-status[data-run-id="' + runId + '"]');
  if (el) el.innerHTML = prStatusHtml(status);
}

// "merged" and "closed" are terminal: a PR does not come back from either, so
// once cached there is nothing to gain from asking again on every refresh.
function isTerminalPrStatus(status) {
  return Boolean(status && status.available && status.state !== "open");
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

/**
 * A failed row's reason, on the summary line. It used to live only in the
 * detail panel, so a row read "failed" with nothing to say why and the reason
 * was one click away on a page nobody thinks to click (TJ-1676). Truncated
 * here, in full on hover.
 */
function errLine(r) {
  if (!r.error) return "";
  const oneLine = String(r.error).replace(/\\s+/g, " ").trim();
  const short = oneLine.length > 120 ? oneLine.slice(0, 119) + "…" : oneLine;
  return "<div class='row-err' title='" + esc(oneLine) + "'>" + esc(short) + "</div>";
}

function rowHtml(r) {
  const isOpen = expanded.has(r.runId);
  const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
  const pr = r.prUrl ? link(r.prUrl, "#" + esc(r.prNumber)) : "";
  const when = fmtWhen(r.startedAt);
  const itemLabel = esc(r.title || r.itemId || "");
  const item = (r.url ? link(r.url, itemLabel) : itemLabel) + errLine(r);
  const state = deriveState(r);
  const stateLabel = state === "ci-failed" ? "CI failed" : state;
  const fixCi = state === "ci-failed"
    ? "<button class='fix-ci' data-run-id='" + esc(r.runId) + "'" +
      (queuedCi.has(r.runId) ? " disabled" : "") + ">" +
      (queuedCi.has(r.runId) ? "queued" : "fix CI") + "</button>"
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
    const res = await fetch("api/control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: wanted }),
    });
    if (!res.ok) throw new Error("toggle failed");
    const state = await res.json();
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
  const [runs, stats, control] = await Promise.all([
    fetch("api/runs").then((r) => r.json()),
    fetch("api/stats").then((r) => r.json()),
    fetch("api/control").then((r) => r.json()),
  ]);
  // So the summary table's State cell can show a live "merged"/"closed"
  // without the row being expanded. Skips rows already known terminal, so
  // this does not grow into "poll every PR this repo has ever had" as run
  // history accumulates.
  await Promise.all(
    runs
      .filter((r) => r.prNumber !== undefined && !isTerminalPrStatus(prStatusCache.get(r.runId)))
      .map((r) => loadPrStatus(r.runId)),
  );
  if (!toggling) runningBox.checked = control.enabled;
  document.getElementById("stats").innerHTML = [
    ["runs", stats.total],
    ["success", (stats.successRate * 100).toFixed(0) + "%"],
    ["PRs", stats.prCount],
  ].map(([k, v]) => '<div class="stat"><b>' + esc(v) + "</b>" + esc(k) + "</div>").join("");
  document.getElementById("rows").innerHTML = runs.map(rowHtml).join("");
  for (const runId of expanded) loadDetail(runId);
  // A collapsed "done" row with an open PR still needs its live status polled,
  // so "CI failed" can show up without expanding anything; an expanded one
  // already gets this via loadDetail above.
  for (const r of runs) {
    if (r.state === "done" && r.prNumber !== undefined && !expanded.has(r.runId)) {
      loadPrStatus(r.runId);
    }
  }
}
refresh();
setInterval(refresh, 5000);
</script>
<footer class="notice">${STABILITY_NOTICE}</footer>
</body>
</html>`;
