import { IN_PROGRESS_STATE } from "../store/events.js";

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
<meta charset="utf-8">
<title>ghostrails</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 ui-sans-serif, system-ui, sans-serif; margin: 2rem auto; max-width: 72rem; padding: 0 1rem; }
  h1 { font-size: 1.3rem; margin: 0 0 .25rem; }
  .sub { opacity: .7; margin: 0 0 1.5rem; }
  .gr { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: 8px; padding: .9rem 1rem; margin-bottom: .75rem; }
  .top { display: flex; align-items: baseline; gap: .6rem; flex-wrap: wrap; }
  .name { font-weight: 600; }
  .path { opacity: .6; font-family: ui-monospace, monospace; font-size: .85em; }
  .pill { font-size: .75em; padding: .1rem .45rem; border-radius: 99px; border: 1px solid currentColor; opacity: .8; }
  .none { opacity: .55; font-size: .9em; margin: .6rem 0 0; }
  label { display: inline-flex; align-items: center; gap: .4rem; cursor: pointer; }
  .err { color: #b00; }
  table.runs { border-collapse: collapse; width: 100%; margin: .6rem 0 0; font-size: .9em; }
  table.runs th, table.runs td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid color-mix(in oklab, currentColor 15%, transparent); }
  table.runs th { font-weight: 600; opacity: .7; font-size: .85em; }
  a { color: inherit; }
  .state { font-weight: 600; }
  .done { color: #2a9d3a; } .failed { color: #d33; } .blocked { color: #d90; }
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
</style>
<h1>ghostrails</h1>
<p class="sub">The checkbox is what <code>ghostrail start</code> should bring up. The pill beside it is what is running right now.</p>
<div id="list">loading…</div>
<script>
const tok = new URLSearchParams(location.search).get("token");
const api = (p) => p + (tok ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(tok) : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const enc = encodeURIComponent;

// Expanded rows and fetched PR status outlive a re-render, so the 10s poll does
// not collapse what the operator opened. Keyed on ghostrail path plus run id,
// which is stable across renders; DOM ids are positional and are not.
const expanded = new Set();
const prStatus = new Map();
const queuedCi = new Set();
const rowKey = (path, runId) => JSON.stringify([path, runId]);
let latest = [];

function fmtWhen(ts) {
  return ts ? new Date(ts).toLocaleString() : "";
}

// Same rule as publish/githost.ts's hasFailingCheck: at least one check has
// concluded and did not succeed. Restated here because this inline script
// cannot import that module.
function ciFailed(status) {
  return !!(
    status && status.available && status.state === "open" &&
    (status.checks || []).some((c) => c.conclusion && c.conclusion !== "success")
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

function gateStepsHtml(gate) {
  if (!gate || gate.length === 0) return "<div class=muted>no gate steps</div>";
  const rows = gate.map((s) =>
    "<tr><td>" + esc(s.name) + "</td><td class='" + (s.exitCode === 0 ? "done" : "failed") + "'>" +
    (s.exitCode === 0 ? "passed" : "failed (exit " + esc(s.exitCode) + ")") + "</td><td class=muted>" +
    esc(s.durationMs) + "ms</td></tr>"
  ).join("");
  return "<table class=subtable>" + rows + "</table>";
}

function artifactsHtml(path, artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) => {
    const href = api("/api/artifact?path=" + enc(path) + "&hash=" + enc(a.hash));
    return "<li><a href='" + esc(href) + "'>" + esc(a.name) + "</a></li>";
  }).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function checkLineHtml(c) {
  const label = c.conclusion || c.status;
  const cls = c.conclusion === "success" ? "done" : c.conclusion ? "failed" : "muted";
  const name = c.url ? "<a href='" + esc(c.url) + "'>" + esc(c.name) + "</a>" : esc(c.name);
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

function detailHtml(path, r) {
  const parts = [];
  parts.push("<div><b>Item</b> " + esc(r.itemId || "") + (r.kind ? " (" + esc(r.kind) + ")" : "") + "</div>");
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
  if (r.prUrl) {
    parts.push("<div><b>PR</b> <a href='" + esc(r.prUrl) + "'>" + esc(r.prUrl) + "</a></div>");
  }
  parts.push(artifactsHtml(path, r.artifacts));
  if (r.prNumber !== undefined) parts.push(prStatusHtml(prStatus.get(rowKey(path, r.runId))));
  parts.push(
    "<div class=muted>started " + esc(fmtWhen(r.startedAt)) +
    ", finished " + esc(fmtWhen(r.finishedAt)) + "</div>",
  );
  return parts.join("");
}

function runsHtml(g, gi) {
  if (!g.runs.length) {
    return "<p class='none'>" + (g.health === "ok" ? "no runs yet" : esc(g.health)) + "</p>";
  }
  const body = g.runs.map((r, ri) => {
    const open = expanded.has(rowKey(g.path, r.runId));
    const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
    const pr = r.prUrl ? "<a href='" + esc(r.prUrl) + "'>#" + esc(r.prNumber) + "</a>" : "";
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
      "<td>" + esc(r.title || r.itemId || "") + "</td>" +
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
    body + "</tbody></table>";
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
    "</div>" + runsHtml(g, gi) + "</div>"
  ).join("");
}

/**
 * Fetch PR status for every expanded run with a PR, plus every collapsed
 * "done" run with a PR (so "CI failed" can show up in the summary row without
 * expanding anything), then repaint.
 */
async function refreshPrStatus() {
  const wanted = [];
  for (const g of latest) {
    for (const r of g.runs) {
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

const list = document.getElementById("list");

list.addEventListener("click", (e) => {
  const twirl = e.target.closest(".twirl");
  if (twirl) {
    toggle(twirl.dataset.path, twirl.dataset.run, twirl.id);
    return;
  }
  const fixCi = e.target.closest(".fix-ci");
  if (fixCi) queueCiFix(fixCi.dataset.path, fixCi.dataset.run, fixCi);
});

list.addEventListener("change", async (e) => {
  const t = e.target;
  if (!t.matches("input[type=checkbox]")) return;
  try {
    const res = await fetch(api("/api/watch"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: t.dataset.path, watch: t.checked }),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    render((await res.json()).ghostrails);
  } catch (err) {
    t.checked = !t.checked;
    alert("could not update: " + err.message);
  }
});

async function load() {
  try {
    const res = await fetch(api("/api/ghostrails"));
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    render((await res.json()).ghostrails);
    await refreshPrStatus();
  } catch (err) {
    document.getElementById("list").innerHTML = '<p class="err">' + esc(err.message) + "</p>";
  }
}
load();
setInterval(load, 10000);
</script>
`;
