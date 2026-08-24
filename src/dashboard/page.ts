/**
 * The dashboard page. Inline, like the board's, so the package ships one file
 * and the server needs no static asset handling.
 *
 * The checkbox is desired state and the copy has to keep saying so: a ticked
 * box beside an inactive unit means "will start", not "running". Showing them
 * as one thing would be a lie the operator acts on.
 */
export const DASHBOARD_PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<title>ghostrails</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 ui-sans-serif, system-ui, sans-serif; margin: 2rem auto; max-width: 60rem; padding: 0 1rem; }
  h1 { font-size: 1.3rem; margin: 0 0 .25rem; }
  .sub { opacity: .7; margin: 0 0 1.5rem; }
  .gr { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: 8px; padding: .9rem 1rem; margin-bottom: .75rem; }
  .top { display: flex; align-items: baseline; gap: .6rem; flex-wrap: wrap; }
  .name { font-weight: 600; }
  .path { opacity: .6; font-family: ui-monospace, monospace; font-size: .85em; }
  .pill { font-size: .75em; padding: .1rem .45rem; border-radius: 99px; border: 1px solid currentColor; opacity: .8; }
  .runs { margin: .6rem 0 0; padding-left: 1.1rem; opacity: .8; font-size: .9em; }
  .runs li { margin: .1rem 0; }
  .none { opacity: .55; font-size: .9em; margin: .6rem 0 0; }
  label { display: inline-flex; align-items: center; gap: .4rem; cursor: pointer; }
  .err { color: #b00; }
</style>
<h1>ghostrails</h1>
<p class="sub">The checkbox is what <code>ghostrail start</code> should bring up. The pill beside it is what is running right now.</p>
<div id="list">loading…</div>
<script>
const tok = new URLSearchParams(location.search).get("token");
const api = (p) => p + (tok ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(tok) : "");

function render(ghostrails) {
  const list = document.getElementById("list");
  if (!ghostrails.length) {
    list.innerHTML = '<p class="none">No ghostrails registered. <code>ghostrail init &lt;template&gt;</code> registers one.</p>';
    return;
  }
  list.innerHTML = "";
  for (const g of ghostrails) {
    const el = document.createElement("div");
    el.className = "gr";
    const runs = g.runs.length
      ? '<ul class="runs">' + g.runs.map((r) => {
          const label = esc(r.itemId || r.runId);
          const item = r.url
            ? '<a href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>"
            : label;
          return "<li>" + item + " — " + esc(r.state || "?") +
            (r.title ? " — " + esc(r.title) : "") + "</li>";
        }).join("") + "</ul>"
      : '<p class="none">' + (g.health === "ok" ? "no runs yet" : esc(g.health)) + "</p>";
    el.innerHTML =
      '<div class="top">' +
      '<label><input type="checkbox" ' + (g.watch ? "checked" : "") + " data-path=\\"" + esc(g.path) + '"> watch</label>' +
      '<span class="name">' + esc(g.name) + "</span>" +
      '<span class="pill">' + esc(g.state) + "</span>" +
      '<span class="path">' + esc(g.path) + "</span>" +
      "</div>" + runs;
    list.appendChild(el);
  }
  for (const box of list.querySelectorAll("input[type=checkbox]")) {
    box.addEventListener("change", async (e) => {
      const t = e.target;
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
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function load() {
  try {
    const res = await fetch(api("/api/ghostrails"));
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    render((await res.json()).ghostrails);
  } catch (err) {
    document.getElementById("list").innerHTML = '<p class="err">' + esc(err.message) + "</p>";
  }
}
load();
setInterval(load, 10000);
</script>
`;
