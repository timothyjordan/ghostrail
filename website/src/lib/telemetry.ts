export const POSTHOG_HOST = "https://us.i.posthog.com";
export const POSTHOG_KEY = "phc_qiDNpQrV2o7YkbjLR7gzRteP2obnFXXxskQVsCDrHBM6";

const ALLOWED_COPY_SECTIONS = new Set([
  "hero-install",
  "docs-index",
  "docs-setup",
  "docs-config",
  "docs-ticks",
  "docs-backends",
  "docs-board",
  "docs-privacy",
  "other",
]);

const ALLOWED_CTA_TARGETS = new Set([
  "hero-quickstart",
  "header-docs",
  "header-ticks",
  "header-backends",
  "header-roadmap",
  "header-github",
  "header-llms",
  "footer-github",
  "footer-privacy",
  "other",
]);

type WebTelemetryEvent =
  | { event: "$pageview" }
  | { event: "docs_copy_command"; section: string }
  | { event: "cta_clicked"; target: string };

interface BrowserNavigator extends Navigator {
  globalPrivacyControl?: boolean;
  msDoNotTrack?: string;
}

interface BrowserWindow extends Window {
  doNotTrack?: string;
}

/**
 * Generate a fresh ephemeral UUID v4 held only in page memory.
 * Never reads or writes cookies, localStorage, or sessionStorage.
 */
function generateEphemeralId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let ephemeralDistinctId: string | undefined;
let initialized = false;

function getEphemeralDistinctId(): string {
  if (!ephemeralDistinctId) {
    ephemeralDistinctId = generateEphemeralId();
  }
  return ephemeralDistinctId;
}

export function isTrackingSuppressed(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") {
    return true;
  }
  const nav = navigator as BrowserNavigator;
  const win = window as BrowserWindow;
  const rawDnt = nav.doNotTrack ?? win.doNotTrack ?? nav.msDoNotTrack ?? "";
  const dnt = String(rawDnt).trim().toLowerCase();
  if (dnt === "1" || dnt === "yes") {
    return true;
  }
  if (nav.globalPrivacyControl === true) {
    return true;
  }
  return false;
}

export function sanitizePathname(raw: string): string {
  const withoutHash = raw.split("#")[0] ?? "/";
  const withoutQuery = withoutHash.split("?")[0] ?? "/";
  if (!withoutQuery || !withoutQuery.startsWith("/")) {
    return `/${withoutQuery}`;
  }
  return withoutQuery;
}

function sanitizeAllowlisted(value: string | null | undefined, allowlist: Set<string>): string {
  const normalized = (value ?? "").trim().toLowerCase();
  return allowlist.has(normalized) ? normalized : "other";
}

export function trackWebEvent(input: WebTelemetryEvent): void {
  if (isTrackingSuppressed() || !POSTHOG_KEY) {
    return;
  }

  const pathname = sanitizePathname(window.location.pathname);
  const baseProps: Record<string, string | boolean | null> = {
    $ip: null,
    $process_person_profile: false,
    $lib: "ghostrail-web",
    $pathname: pathname,
  };

  let properties: Record<string, string | boolean | null>;
  switch (input.event) {
    case "$pageview":
      properties = {
        ...baseProps,
        $current_url: `${window.location.origin}${pathname}`,
        $host: window.location.host,
      };
      break;
    case "docs_copy_command":
      properties = {
        ...baseProps,
        section: sanitizeAllowlisted(input.section, ALLOWED_COPY_SECTIONS),
      };
      break;
    case "cta_clicked":
      properties = {
        ...baseProps,
        target: sanitizeAllowlisted(input.target, ALLOWED_CTA_TARGETS),
      };
      break;
  }

  const payload = {
    api_key: POSTHOG_KEY,
    event: input.event,
    distinct_id: getEphemeralDistinctId(),
    timestamp: new Date().toISOString(),
    properties,
  };

  try {
    void fetch(`${POSTHOG_HOST}/capture/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // Silently ignore offline or blocked network errors.
    });
  } catch {
    // Never break site interactions if fetch fails synchronously.
  }
}

export function initWebTelemetry(): void {
  if (initialized || typeof document === "undefined") {
    return;
  }
  initialized = true;

  trackWebEvent({ event: "$pageview" });

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const copyEl = target.closest("[data-telemetry-copy]");
    if (copyEl) {
      const section = copyEl.getAttribute("data-telemetry-copy") ?? "other";
      trackWebEvent({ event: "docs_copy_command", section });
    }

    const ctaEl = target.closest("[data-telemetry-cta]");
    if (ctaEl) {
      const ctaTarget = ctaEl.getAttribute("data-telemetry-cta") ?? "other";
      trackWebEvent({ event: "cta_clicked", target: ctaTarget });
    }
  });

  document.addEventListener("copy", (event) => {
    const selectionNode = window.getSelection()?.anchorNode;
    const rawTarget =
      selectionNode instanceof Element
        ? selectionNode
        : (selectionNode?.parentElement ?? (event.target instanceof Element ? event.target : null));
    if (!rawTarget) return;

    const codeBlock = rawTarget.closest(".docs-article pre");
    if (!codeBlock) return;

    const article = codeBlock.closest("article[data-doc-slug]");
    const slug = article?.getAttribute("data-doc-slug") ?? "index";
    trackWebEvent({ event: "docs_copy_command", section: `docs-${slug}` });
  });
}
