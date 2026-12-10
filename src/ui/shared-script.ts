import { NON_FAILING_CONCLUSIONS } from "../publish/githost.js";

/**
 * Shared client-side JS helpers embedded into the inline HTML pages
 * (board, dashboard, and review). Kept as a single source of truth so
 * escaping, URL validation, and detail-panel formatting stay in sync.
 */

export interface SharedScriptOptions {
  /** Attribute quote character used by the host page's HTML templates. */
  quote: "'" | '"';
  /** Whether to include summary-table helpers (ciFailed, isTerminalPrStatus, outcomeHistoryHtml, errLine). */
  includeSummaryHelpers?: boolean;
}

const SUMMARY_HELPERS = `
// Same rule as publish/githost.ts's hasFailingCheck: at least one check has
// concluded with a failing status (excluding success, skipped, and neutral).
function ciFailed(status) {
  return !!(
    status && status.available && status.state === "open" &&
    (status.checks || []).some((c) => c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion))
  );
}
// "merged" and "closed" are terminal: once cached, no need to keep polling.
function isTerminalPrStatus(status) {
  return Boolean(status && status.available && status.state !== "open");
}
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
function errLine(r) {
  if (!r.error) return "";
  const oneLine = String(r.error).replace(/\\s+/g, " ").trim();
  const short = oneLine.length > 120 ? oneLine.slice(0, 119) + "…" : oneLine;
  return "<div class='row-err' title='" + esc(oneLine) + "'>" + esc(short) + "</div>";
}`;

/**
 * Render the shared inline JS helper block for a page's `<script>`.
 *
 * Uses `typeof location !== "undefined"` and `typeof URL === "function"` guards
 * so the script also runs cleanly in minimal Node `vm` test harnesses that omit
 * browser globals.
 */
export function renderSharedClientScript(options: SharedScriptOptions): string {
  const q = options.quote;
  const newTabAttr =
    q === '"'
      ? 'target="_blank" rel="noopener noreferrer"'
      : "target='_blank' rel='noopener noreferrer'";
  const linkFn =
    q === '"'
      ? `const link = (href, label) => '<a href="' + esc(href) + '" ' + NEW_TAB + '>' + label + "</a>";`
      : `const link = (href, label) => "<a href='" + esc(href) + "' " + NEW_TAB + ">" + label + "</a>";`;

  return `const tok = typeof location !== "undefined" && location.search && typeof URLSearchParams !== "undefined"
  ? new URLSearchParams(location.search).get("token")
  : null;
const api = (p) => p + (tok ? (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(tok) : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));
const enc = encodeURIComponent;
function safeHref(u) {
  if (typeof u !== "string" || !u) return "";
  if (typeof URL === "function") {
    try {
      const parsed = new URL(u);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? u : "";
    } catch {
      return "";
    }
  }
  return /^https?:\\/\\/\\S+$/i.test(u.trim()) ? u : "";
}
// Every external link opens in a new tab with rel="noopener noreferrer"
// so the opened page cannot reach back through window.opener.
const NEW_TAB = ${JSON.stringify(newTabAttr)};
${linkFn}
const extLink = (href, label) => {
  const safe = safeHref(href);
  return safe ? link(safe, label) : label;
};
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
const NON_FAILING_CONCLUSIONS = new Set(${JSON.stringify([...NON_FAILING_CONCLUSIONS])});
function checkLineHtml(c) {
  const label = c.conclusion || c.status;
  const cls = c.conclusion === "success"
    ? "done"
    : c.conclusion && !NON_FAILING_CONCLUSIONS.has(c.conclusion)
      ? "failed"
      : "muted";
  const name = extLink(c.url, esc(c.name));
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
}${options.includeSummaryHelpers ? SUMMARY_HELPERS : ""}`;
}
