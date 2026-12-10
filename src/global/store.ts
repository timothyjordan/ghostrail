import { readFile, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { atomicWriteFile } from "../store/atomic-write.js";
import { type Ghostrail, REGISTRY_FILE, parseRegistry, renderRegistry } from "./registry.js";

export interface GlobalEnv {
  GHOSTRAIL_HOME?: string;
  XDG_CONFIG_HOME?: string;
  /** Where run state goes. Config and state are different XDG directories. */
  XDG_STATE_HOME?: string;
}

/**
 * Resolve the global ghostrail config directory that holds account-level
 * settings and shared artifacts across all factory instances:
 * `$GHOSTRAIL_HOME`, else `$XDG_CONFIG_HOME/ghostrail`, else
 * `<homedir>/.config/ghostrail`. Pure given the environment and home directory.
 */
export function resolveGlobalDir(env: GlobalEnv, homedir: string): string {
  if (env.GHOSTRAIL_HOME !== undefined && env.GHOSTRAIL_HOME.length > 0) return env.GHOSTRAIL_HOME;
  const base =
    env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME.length > 0
      ? env.XDG_CONFIG_HOME
      : join(homedir, ".config");
  return join(base, "ghostrail");
}

const SAFE_ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * True when `name` is a single safe filename segment without path separators,
 * NUL bytes, or `..` traversal sequences.
 */
export function isSafeArtifactName(name: string): boolean {
  if (!SAFE_ARTIFACT_NAME_RE.test(name)) return false;
  if (name.includes("..")) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  return true;
}

/** Normalize an artifact name to its `.md` file name. */
export function artifactFileName(name: string): string {
  return name.endsWith(".md") ? name : `${name}.md`;
}

/**
 * The global store: account settings (`settings.toml`) and shared artifacts
 * (`artifacts/<name>.md`) reusable by every local factory instance. An artifact
 * is looked up by name with or without the `.md` suffix.
 */
export class GlobalStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  settingsPath(): string {
    return join(this.dir, "settings.toml");
  }

  /** The `settings.toml` contents, or undefined if there is none. */
  async readSettings(): Promise<string | undefined> {
    try {
      return await readFile(this.settingsPath(), "utf8");
    } catch {
      return undefined;
    }
  }

  /** Artifact base names present in the store, sorted. */
  async listArtifacts(): Promise<string[]> {
    try {
      return (await readdir(join(this.dir, "artifacts"))).sort();
    } catch {
      return [];
    }
  }

  registryPath(): string {
    return join(this.dir, REGISTRY_FILE);
  }

  /**
   * The registered ghostrails. `undefined` means the file exists but could not
   * be trusted, which is deliberately different from `[]` (nothing registered
   * yet): a caller must be able to tell "broken" from "empty" so it can say so.
   */
  async readRegistry(): Promise<Ghostrail[] | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.registryPath(), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      return undefined;
    }
    return parseRegistry(raw);
  }

  /** Write the registry atomically, creating the global dir if this is the first entry. */
  async writeRegistry(entries: readonly Ghostrail[]): Promise<void> {
    await atomicWriteFile(this.registryPath(), renderRegistry(entries));
  }

  /** An artifact's contents by name (with or without `.md`), or undefined. */
  async readArtifact(name: string): Promise<string | undefined> {
    if (!isSafeArtifactName(name)) return undefined;
    const artifactsRoot = resolve(this.dir, "artifacts");
    for (const candidate of new Set([name, artifactFileName(name)])) {
      if (!isSafeArtifactName(candidate)) continue;
      const target = resolve(artifactsRoot, candidate);
      const rel = relative(artifactsRoot, target);
      if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
        continue;
      }
      try {
        return await readFile(target, "utf8");
      } catch {
        // try the next candidate
      }
    }
    return undefined;
  }
}
