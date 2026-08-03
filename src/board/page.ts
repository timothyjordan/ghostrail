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
  .done { color: #2a9d3a; } .failed { color: #d33; } .blocked { color: #d90; }
  .noop, .skipped { opacity: .6; } .muted { opacity: .6; }
  a { color: inherit; }
</style>
</head>
<body>
<h1>ghostrail board</h1>
<div class="stats" id="stats"></div>
<table><thead><tr><th>Run</th><th>Item</th><th>State</th><th>Backend</th><th>Gate</th><th>PR</th><th>When</th></tr></thead>
<tbody id="rows"></tbody></table>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
async function refresh() {
  const [runs, stats] = await Promise.all([
    fetch("api/runs").then((r) => r.json()),
    fetch("api/stats").then((r) => r.json()),
  ]);
  document.getElementById("stats").innerHTML = [
    ["runs", stats.total],
    ["success", (stats.successRate * 100).toFixed(0) + "%"],
    ["PRs", stats.prCount],
  ].map(([k, v]) => '<div class="stat"><b>' + esc(v) + "</b>" + esc(k) + "</div>").join("");
  document.getElementById("rows").innerHTML = runs.map((r) => {
    const gate = (r.gate || []).map((s) => (s.exitCode === 0 ? "✓" : "✗")).join("");
    const pr = r.prUrl ? '<a href="' + esc(r.prUrl) + '">#' + esc(r.prNumber) + "</a>" : "";
    const when = r.startedAt ? new Date(r.startedAt).toLocaleString() : "";
    const state = esc(r.state || "in-progress");
    return "<tr><td class=muted>" + esc(r.runId.slice(0, 8)) + "</td><td>" + esc(r.title || r.itemId || "") +
      '</td><td class="state ' + state + '">' + state + "</td><td>" + esc(r.backend || "") +
      "</td><td>" + gate + "</td><td>" + pr + "</td><td class=muted>" + esc(when) + "</td></tr>";
  }).join("");
}
refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`;
