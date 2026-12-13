import fs from "node:fs";
import path from "node:path";
import { Marked } from "marked";

export interface DocPage {
  slug: string;
  navTitle: string;
  title: string;
  description: string;
  sourceFile: string;
  mdEndpoint: string;
  lastUpdated: string;
  rawMarkdown: string;
  html: string;
  headings: Array<{ depth: number; text: string; id: string }>;
}

const REPO_ROOT = path.resolve(process.cwd(), "..");

interface DocDefinition {
  slug: string;
  navTitle: string;
  description: string;
  relativePath: string;
  mdEndpoint: string;
}

const ALL_DOC_DEFINITIONS: DocDefinition[] = [
  {
    slug: "",
    navTitle: "Overview & Quickstart",
    description:
      "What Ghostrail is, quickstart commands, how a tick works, and driving it from your coding agent.",
    relativePath: "docs/index.md",
    mdEndpoint: "/index.md",
  },
  {
    slug: "setup",
    navTitle: "Setup Guide",
    description:
      "End-to-end setup guide for configuring Ghostrail on a new or existing repository.",
    relativePath: "docs/setup.md",
    mdEndpoint: "/setup.md",
  },
  {
    slug: "config",
    navTitle: "Configuration Reference",
    description:
      "Every ghostrail.toml table, key, type, default, merge layer, and shipped agent connector capability.",
    relativePath: "docs/config.md",
    mdEndpoint: "/config.md",
  },
  {
    slug: "ticks",
    navTitle: "How a Tick Works",
    description:
      "The exact sequence inside a Ghostrail tick and how guardrails, claims, and concurrency interact.",
    relativePath: "docs/ticks.md",
    mdEndpoint: "/ticks.md",
  },
  {
    slug: "backends",
    navTitle: "Isolation Backends",
    description:
      "Choosing between local-worktree, container, Firecracker, E2B, and remote isolation backends.",
    relativePath: "docs/backends.md",
    mdEndpoint: "/backends.md",
  },
  {
    slug: "board",
    navTitle: "Board & Dashboard",
    description:
      "Using ghostrail board and ghostrail dashboard for live run detail, PR CI state, review mode, pausing, releases, and remote access.",
    relativePath: "docs/board.md",
    mdEndpoint: "/board.md",
  },
  {
    slug: "factory-research",
    navTitle: "Factory Research",
    description:
      "Weekly software factory research log, refresh cadence, and recommendations mapped to Ghostrail defaults.",
    relativePath: "docs/factory-research.md",
    mdEndpoint: "/factory-research.md",
  },
  {
    slug: "privacy",
    navTitle: "Telemetry & Privacy",
    description:
      "Anonymous usage telemetry defaults, opt-out controls, and privacy guidelines for Ghostrail.",
    relativePath: "docs/privacy.md",
    mdEndpoint: "/privacy.md",
  },
];

export const DOC_DEFINITIONS: DocDefinition[] = ALL_DOC_DEFINITIONS.filter((d) =>
  fs.existsSync(path.join(REPO_ROOT, d.relativePath)),
);

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function rewriteDocHref(href: string): string {
  if (!href || href.startsWith("http://") || href.startsWith("https://") || href.startsWith("#")) {
    return href;
  }
  const clean = href.replace(/^\.\//, "");
  const map: Record<string, string> = {
    "index.md": "/docs/",
    "docs/index.md": "/docs/",
    "setup.md": "/docs/setup/",
    "docs/setup.md": "/docs/setup/",
    "config.md": "/docs/config/",
    "docs/config.md": "/docs/config/",
    "ticks.md": "/docs/ticks/",
    "docs/ticks.md": "/docs/ticks/",
    "backends.md": "/docs/backends/",
    "docs/backends.md": "/docs/backends/",
    "board.md": "/docs/board/",
    "docs/board.md": "/docs/board/",
    "factory-research.md": "/docs/factory-research/",
    "docs/factory-research.md": "/docs/factory-research/",
    "privacy.md": "/docs/privacy/",
    "docs/privacy.md": "/docs/privacy/",
    "SPEC.md": "https://github.com/timothyjordan/ghostrail/blob/main/SPEC.md",
    "../SPEC.md": "https://github.com/timothyjordan/ghostrail/blob/main/SPEC.md",
    "README.md": "https://github.com/timothyjordan/ghostrail/blob/main/README.md",
    "../README.md": "https://github.com/timothyjordan/ghostrail/blob/main/README.md",
  };

  const [filePart, hashPart] = clean.split("#");
  if (filePart && map[filePart]) {
    return hashPart ? `${map[filePart]}#${hashPart}` : map[filePart];
  }
  if (
    filePart &&
    (filePart.startsWith("../specs/") ||
      filePart.startsWith("../src/") ||
      filePart.startsWith("../prompts/"))
  ) {
    const repoRel = filePart.replace(/^\.\.\//, "");
    const ghUrl = `https://github.com/timothyjordan/ghostrail/blob/main/${repoRel}`;
    return hashPart ? `${ghUrl}#${hashPart}` : ghUrl;
  }
  return href;
}

export function readRepoFile(relativePath: string): { content: string; lastUpdated: string } {
  const fullPath = path.join(REPO_ROOT, relativePath);
  const content = fs.readFileSync(fullPath, "utf8");
  const stat = fs.statSync(fullPath);
  const lastUpdated = stat.mtime.toISOString().slice(0, 10);
  return { content, lastUpdated };
}

export function getPackageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version?: string;
    };
    return pkg.version ?? "0.24.0";
  } catch {
    return "0.24.0";
  }
}

export function loadDocPages(): DocPage[] {
  return DOC_DEFINITIONS.map((def) => {
    const { content, lastUpdated } = readRepoFile(def.relativePath);
    const headings: Array<{ depth: number; text: string; id: string }> = [];
    const seenIds = new Map<string, number>();

    const marked = new Marked({
      gfm: true,
      breaks: false,
    });

    marked.use({
      renderer: {
        heading({ tokens, depth }) {
          const text = this.parser.parseInline(tokens);
          const plain = text.replace(/<[^>]+>/g, "");
          const baseId = slugify(plain);
          const count = seenIds.get(baseId) ?? 0;
          seenIds.set(baseId, count + 1);
          const id = count === 0 ? baseId : `${baseId}-${count}`;
          if (depth === 2 || depth === 3) {
            headings.push({ depth, text: plain, id });
          }
          return `<h${depth} id="${id}">${text}</h${depth}>\n`;
        },
        link({ href, title, tokens }) {
          const rewritten = rewriteDocHref(href ?? "");
          const text = this.parser.parseInline(tokens);
          const titleAttr = title ? ` title="${title}"` : "";
          const external = rewritten.startsWith("http")
            ? ' target="_blank" rel="noopener noreferrer"'
            : "";
          return `<a href="${rewritten}"${titleAttr}${external}>${text}</a>`;
        },
      },
    });

    const firstHeadingMatch = content.match(/^#\s+(.+)$/m);
    const title = firstHeadingMatch ? firstHeadingMatch[1].trim() : def.navTitle;
    const html = marked.parse(content) as string;

    return {
      slug: def.slug,
      navTitle: def.navTitle,
      title,
      description: def.description,
      sourceFile: def.relativePath,
      mdEndpoint: def.mdEndpoint,
      lastUpdated,
      rawMarkdown: content,
      html,
      headings,
    };
  });
}
