import { NON_FAILING_CONCLUSIONS } from "../publish/githost.js";
import { IN_PROGRESS_STATE, TRIAGE_RUN_KIND } from "../store/events.js";

/**
 * The review-mode page: one ghostrail's runs, one at a time, with Prev/Next.
 *
 * Inline, like the dashboard's own page, so the package ships one file and the
 * server needs no static asset handling. It reads `path` (which ghostrail),
 * `run` (which run to open first), and `token` from `location.search`, the
 * same way the dashboard page reads `token`.
 *
 * The detail rendering (gate steps, artifacts, PR status) intentionally mirrors
 * `page.ts`'s: same information, same shape, because this is the same detail
 * panel shown one run at a time instead of behind a twirl.
 *
 * Prev/Next pages through runs that need a person's attention, not every run
 * in the ghostrail's history: `needsAction` mirrors the pure predicate of the
 * same name in `src/store/events.ts` (see `specs/review-needs-action.spec.md`
 * for the full rule and why each case belongs on its side of it).
 */
export const REVIEW_PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<title>ghostrail review</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 ui-sans-serif, system-ui, sans-serif; margin: 2rem auto; max-width: 56rem; padding: 0 1rem; }
  h1 { font-size: 1.3rem; margin: 0 0 .25rem; }
  .sub { opacity: .7; margin: 0 0 1.5rem; }
  .back { display: inline-block; margin-bottom: 1rem; }
  .nav { display: flex; align-items: center; gap: .75rem; margin-bottom: 1rem; }
  .nav button { font: inherit; padding: .3rem .8rem; }
  .pos { opacity: .7; font-size: .9em; }
  .panel { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: 8px; padding: 1rem 1.25rem; }
  .panel > div { margin-bottom: .5rem; }
  .panel pre { white-space: pre-wrap; word-break: break-word; margin: .25rem 0 0; font: inherit; }
  .panel ul { margin: .25rem 0 0; padding-left: 1.2rem; }
  .title { font-weight: 600; font-size: 1.1em; }
  .state { font-weight: 600; }
  .done { color: #2a9d3a; } .failed { color: #d33; } .blocked, .abandoned { color: #d90; }
  .noop, .skipped { opacity: .6; } .muted { opacity: .6; }
  a { color: inherit; }
  .subtable { border-collapse: collapse; margin-top: .25rem; }
  .subtable td { padding: .15rem .5rem .15rem 0; border-bottom: none; }
  .merge-btn { font: inherit; }
  .merge-status { margin-left: .5rem; font-size: .85em; }
  .none { opacity: .55; }
  .err { color: #b00; }
</style>
<a class="back" href="./">&larr; back to the dashboard</a>
<h1 id="heading">review</h1>
<p class="sub" id="sub"></p>
<div class="nav" id="nav" hidden>
  <button id="prev" type="button">&larr; prev</button>
  <span class="pos" id="pos"></span>
  <button id="next" type="button">next &rarr;</button>
</div>
<div id="body">loading…</div>
<script>
const params = new URLSearchParams(location.search);
const ghostrailPath = params.get("path") || "";
const tok = params.get("token");
const api = (p) => p + (tok ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(tok) : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
const enc = encodeURIComponent;
// Every link this page renders leaves it, so it opens in a new tab, with the
// \`rel\` that stops the opened page reaching back through \`window.opener\`. Same
// rule, same reason, as the dashboard page (TJ-1653).
const NEWTAB = " target='_blank' rel='noopener noreferrer'";
// The item's label, linked to whatever the run's \`url\` points at when the row
// carries one.
const itemLink = (r, label) =>
  r.url ? "<a href='" + esc(r.url) + "'" + NEWTAB + ">" + esc(label) + "</a>" : esc(label);

// Mirrors \`needsAction\` in src/store/events.ts: whether a row is something a
// person should look at right now, not a run still going or one an automated
// pass already resolved on its own. See specs/review-needs-action.spec.md.
function needsAction(r) {
  if (!r.state) return false;
  if (r.state === "skipped") return false;
  if (r.kind === ${JSON.stringify(TRIAGE_RUN_KIND)} && r.state === "noop") return false;
  return true;
}

let runs = [];
let hadAnyRuns = false;
let index = 0;
let name = "";
const prStatus = new Map();

function fmtWhen(ts) {
  return ts ? new Date(ts).toLocaleString() : "";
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
  const items = artifacts.map((a) => {
    const href = api("/api/artifact?path=" + enc(ghostrailPath) + "&hash=" + enc(a.hash));
    return "<li><a href='" + esc(href) + "'" + NEWTAB + ">" + esc(a.name) + "</a></li>";
  }).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

const NON_FAILING_CONCLUSIONS = new Set(${JSON.stringify([...NON_FAILING_CONCLUSIONS])});

function checkLineHtml(c) {
  const label = c.conclusion || c.status;
  const cls = c.conclusion === "success"
    ? "done"
    : c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion)
      ? "failed"
      : "muted";
  const label2 = c.url
    ? "<a href='" + esc(c.url) + "'" + NEWTAB + ">" + esc(c.name) + "</a>"
    : esc(c.name);
  return "<li>" + label2 + ": <span class='" + cls + "'>" + esc(label) + "</span></li>";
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

function mergeButtonHtml(r) {
  if (r.prNumber === undefined) return "";
  return "<div><button class='merge-btn' type='button' data-run='" + esc(r.runId) +
    "'>resolve conflicts and merge</button><span class='merge-status' id='merge-status'></span></div>";
}

function detailHtml(r) {
  const parts = [];
  parts.push(
    "<div class=title>" + itemLink(r, r.title || r.itemId || "(untitled run)") + "</div>",
  );
  parts.push(
    "<div><b>Item</b> " + itemLink(r, r.itemId || "") +
    (r.kind ? " (" + esc(r.kind) + ")" : "") + "</div>",
  );
  const state = esc(r.state || ${JSON.stringify(IN_PROGRESS_STATE)});
  parts.push("<div><b>State</b> <span class='state " + state + "'>" + state + "</span></div>");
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
    parts.push(
      "<div><b>PR</b> <a href='" + esc(r.prUrl) + "'" + NEWTAB + ">" + esc(r.prUrl) + "</a></div>",
    );
  }
  parts.push(mergeButtonHtml(r));
  parts.push(artifactsHtml(r.artifacts));
  if (r.prNumber !== undefined) parts.push(prStatusHtml(prStatus.get(r.runId)));
  parts.push(
    "<div class=muted>started " + esc(fmtWhen(r.startedAt)) +
    (r.finishedAt ? ", finished " + esc(fmtWhen(r.finishedAt)) : ", still running") +
    "</div>",
  );
  return parts.join("");
}

function render() {
  document.getElementById("sub").textContent = name ? name + " — " + ghostrailPath : ghostrailPath;
  const nav = document.getElementById("nav");
  const body = document.getElementById("body");
  if (runs.length === 0) {
    nav.hidden = true;
    body.innerHTML = hadAnyRuns
      ? "<p class=none>nothing needs your attention right now</p>"
      : "<p class=none>no runs yet</p>";
    return;
  }
  nav.hidden = false;
  document.getElementById("pos").textContent = "run " + (index + 1) + " of " + runs.length;
  document.getElementById("prev").disabled = index <= 0;
  document.getElementById("next").disabled = index >= runs.length - 1;
  body.innerHTML = "<div class=panel>" + detailHtml(runs[index]) + "</div>";
  const run = runs[index];
  const next = new URLSearchParams(location.search);
  next.set("run", run.runId);
  history.replaceState(null, "", location.pathname + "?" + next.toString());
  // Fetched once per run and cached: without the guard, a successful fetch
  // triggers a re-render, which (with no guard) would ask for status again,
  // forever.
  if (run.prNumber !== undefined && !prStatus.has(run.runId)) loadPrStatus(run.runId);
}

async function loadPrStatus(runId) {
  let status;
  try {
    status = await (
      await fetch(api("/api/pr-status?path=" + enc(ghostrailPath) + "&run=" + enc(runId)))
    ).json();
  } catch {
    return;
  }
  prStatus.set(runId, status);
  if (runs[index] && runs[index].runId === runId) render();
}

async function postMerge(runId, button) {
  const status = document.getElementById("merge-status");
  button.disabled = true;
  if (status) status.textContent = "posting…";
  try {
    const res = await fetch(
      api("/api/merge?path=" + enc(ghostrailPath) + "&run=" + enc(runId)),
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

document.getElementById("body").addEventListener("click", (e) => {
  const btn = e.target.closest(".merge-btn");
  if (btn) postMerge(btn.dataset.run, btn);
});

document.getElementById("prev").addEventListener("click", () => {
  if (index > 0) { index -= 1; render(); }
});
document.getElementById("next").addEventListener("click", () => {
  if (index < runs.length - 1) { index += 1; render(); }
});

async function load() {
  if (!ghostrailPath) {
    document.getElementById("body").innerHTML = "<p class=err>no ?path= given</p>";
    return;
  }
  try {
    const res = await fetch(api("/api/runs?path=" + enc(ghostrailPath)));
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    const data = await res.json();
    name = data.name || "";
    const all = data.runs || [];
    hadAnyRuns = all.length > 0;
    runs = all.filter(needsAction);
    const wanted = params.get("run");
    const found = wanted ? runs.findIndex((r) => r.runId === wanted) : -1;
    index = found >= 0 ? found : 0;
    render();
  } catch (err) {
    document.getElementById("body").innerHTML = "<p class=err>" + esc(err.message) + "</p>";
  }
}
load();
</script>
`;
