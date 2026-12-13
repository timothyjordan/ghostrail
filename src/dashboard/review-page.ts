import { IN_PROGRESS_STATE, LEARN_RUN_KIND, TRIAGE_RUN_KIND } from "../store/events.js";
import { renderSharedClientScript } from "../ui/shared-script.js";
import { FAVICON_DATA_URI, SHARED_THEME_CSS, renderGhostMarkSvg } from "../ui/theme.js";
import { STABILITY_NOTICE, VERSION } from "../version.js";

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
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}" />
<title>ghostrail review</title>
<style>
${SHARED_THEME_CSS}
  .shell {
    max-width: 960px;
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.34rem 0.72rem;
    border-radius: 6px;
    background: rgba(16, 22, 43, 0.8);
    border: 1px solid rgba(167, 188, 232, 0.16);
    color: var(--ink-secondary);
    font-family: var(--font-mono);
    font-size: 0.8rem;
    font-weight: 600;
    text-decoration: none;
    transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
  }
  .back:hover {
    border-color: var(--border-brass);
    color: var(--lantern-bright);
    background: var(--bg-timber-elevated);
  }
  .nav {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }
  .pos {
    font-family: var(--font-mono);
    font-size: 0.82rem;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
    padding: 0.25rem 0.65rem;
    background: var(--bg-rail-slot);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-pill);
  }
  .panel {
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 2px solid #463326;
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-deck);
    padding: 1.35rem 1.5rem;
  }
  .title {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 1.25rem;
    letter-spacing: -0.02em;
    color: var(--ink-primary);
    padding-bottom: 0.75rem;
    margin-bottom: 0.85rem;
    border-bottom: 1px solid var(--border-timber);
  }
  .merge-status {
    margin-left: 0.6rem;
    font-family: var(--font-mono);
    font-size: 0.8rem;
    color: var(--ink-secondary);
  }
  .none {
    color: var(--ink-muted);
    background: linear-gradient(180deg, #151b31 0%, #101526 100%);
    border: 1px solid var(--border-timber);
    border-radius: var(--radius-md);
    padding: 1.1rem 1.25rem;
  }
</style>
</head>
<body>
<div class="shell">
<header class="departure-bar">
  <div class="dep-brand">
    ${renderGhostMarkSvg(30)}
    <h1 id="heading">review</h1>
  </div>
  <div class="dep-actions">
    <a class="back" href="./">&larr; back to the dashboard</a>
    <span class="version-pill">v${VERSION}</span>
  </div>
</header>
<p class="sub" id="sub"></p>
<div class="nav" id="nav" hidden>
  <button id="prev" type="button">&larr; prev</button>
  <span class="pos" id="pos"></span>
  <button id="next" type="button">next &rarr;</button>
</div>
<div id="body"><span class="muted">loading…</span></div>
<footer class="notice">${STABILITY_NOTICE}</footer>
</div>
<script>
${renderSharedClientScript({ quote: "'", includeSummaryHelpers: false })}
const params = new URLSearchParams(location.search);
const ghostrailPath = params.get("path") || "";
// The item's label, linked to whatever the run's \`url\` points at when the row
// carries one.
const itemLink = (r, label) => extLink(r.url, esc(label));

// Mirrors \`needsAction\` in src/store/events.ts: whether a row is something a
// person should look at right now, not a run still going or one an automated
// pass already resolved on its own. See specs/review-needs-action.spec.md.
function needsAction(r) {
  if (!r.state) return false;
  if (r.state === "skipped") return false;
  if ((r.kind === ${JSON.stringify(TRIAGE_RUN_KIND)} || r.kind === ${JSON.stringify(LEARN_RUN_KIND)}) && r.state === "noop") return false;
  return true;
}

let runs = [];
let hadAnyRuns = false;
let index = 0;
let name = "";
const prStatus = new Map();
const mergeState = new Map();

function artifactsHtml(artifacts) {
  if (!artifacts || artifacts.length === 0) return "";
  const items = artifacts.map((a) => {
    const href = api("/api/artifact?path=" + enc(ghostrailPath) + "&hash=" + enc(a.hash));
    return "<li>" + link(href, esc(a.name)) + "</li>";
  }).join("");
  return "<div><b>Artifacts</b><ul>" + items + "</ul></div>";
}

function mergeButtonHtml(r) {
  if (r.prNumber === undefined) return "";
  const st = mergeState.get(r.runId);
  return "<div><button class='merge-btn' type='button' data-run='" + esc(r.runId) + "'" +
    (st && st.disabled ? " disabled" : "") + ">resolve conflicts and merge</button>" +
    "<span class='merge-status' id='merge-status'>" + esc(st ? st.text : "") + "</span></div>";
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
    parts.push("<div><b>PR</b> " + extLink(r.prUrl, esc(r.prUrl)) + "</div>");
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
  const cur = mergeState.get(runId);
  if (cur && cur.disabled) return;
  const status = document.getElementById("merge-status");
  mergeState.set(runId, { disabled: true, text: "posting…" });
  button.disabled = true;
  if (status) status.textContent = "posting…";
  try {
    const res = await fetch(
      api("/api/merge?path=" + enc(ghostrailPath) + "&run=" + enc(runId)),
      { method: "POST" },
    );
    const data = await res.json();
    if (!res.ok || data.posted !== true) throw new Error(data.error || res.statusText);
    const msg = "posted — the next respond pass will pick it up";
    mergeState.set(runId, { disabled: true, text: msg });
    if (runs[index] && runs[index].runId === runId) render();
    else if (status) status.textContent = msg;
  } catch (err) {
    const msg = "failed: " + err.message;
    mergeState.set(runId, { disabled: false, text: msg });
    if (runs[index] && runs[index].runId === runId) render();
    else {
      if (status) status.textContent = msg;
      button.disabled = false;
    }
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
</body>
</html>`;
