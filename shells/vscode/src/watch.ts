/**
 * Files of the harness whose change makes the server reload. The glob feeds a
 * `FileSystemWatcher`; {@link isHarnessFile} filters its events (the glob
 * cannot express the exclusions).
 */
export const HARNESS_GLOB =
  "{**/CLAUDE.md,**/CLAUDE.local.md,**/AGENTS.md,**/AGENTS.override.md,**/GEMINI.md,**/CONTEXT.md,**/opencode.json,**/opencode.jsonc,.cursorrules,.mcp.json,**/.claude,**/.claude/**,**/.codex,**/.codex/**,**/.agents,**/.agents/**,**/.ai,**/.ai/**,**/.opencode,**/.opencode/**,**/.cursor,**/.cursor/**,**/.grok/**,**/.github,**/.github/**,.daedalyze,.daedalyze/**}";

const EXCLUDED = /(^|\/)(node_modules|\.git)(\/|$)/;
const INSTRUCTION =
  /(^|\/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|AGENTS\.override\.md|GEMINI\.md|CONTEXT\.md|opencode\.jsonc?)$/;
/**
 * The harness directories and everything in them. Nested directories count too:
 * skills of a subdirectory load when a file there is touched. The directory
 * itself matters as well: deleting or renaming a whole folder is reported as one
 * event for the folder, without its children.
 */
const DIRECTORY = /(^|\/)(\.claude|\.codex|\.agents|\.ai|\.opencode)(\/|$)/;
/** Directories that hold more than the harness: only the places the adapters of Cursor and Copilot CLI read. */
const SHARED =
  /(^|\/)(\.cursor|\.github|\.cursor\/(rules|skills|agents|commands)(\/.*)?|\.cursor\/(hooks|mcp|permissions|sandbox)\.json|\.grok\/(skills|agents)(\/.*)?|\.github\/(instructions|agents|skills|hooks|copilot)(\/.*)?|\.github\/(copilot-instructions\.md|mcp\.json))$/;
/** Our own trace store, run results and token cache change while we work. */
const CACHE = /^\.daedalyze\/cache(\/|$)/;

/** What a source of the config can read, when it describes the whole repository. */
const READABLE = /\.(mdc?|markdown|ya?ml|jsonc?|toml)$/i;

/** The glob for a directory that the config describes (`sourceRoots` of the server); `""` is the whole folder. */
export const sourceGlob = (root: string): string =>
  root === "" ? "**/*.{md,mdc,markdown,yaml,yml,json,jsonc,toml}" : `{${root},${root}/**}`;

/**
 * Whether a change of this workspace-relative path (either separator) can change the harness.
 * `sources` are the directories that the config describes.
 */
export function isHarnessFile(relative: string, sources: readonly string[] = []): boolean {
  const path = relative.replace(/\\/g, "/").replace(/^\.\//, "");
  if (path === "" || path.startsWith("../") || EXCLUDED.test(path)) return false;
  if (CACHE.test(path)) return false;
  if (
    sources.some((root) =>
      root === "" ? READABLE.test(path) : path === root || path.startsWith(`${root}/`),
    )
  )
    return true;
  return (
    path === ".mcp.json" ||
    path === ".cursorrules" ||
    path === ".daedalyze" ||
    path.startsWith(".daedalyze/") ||
    INSTRUCTION.test(path) ||
    DIRECTORY.test(path) ||
    SHARED.test(path)
  );
}

export interface Debounced {
  (): void;
  cancel(): void;
}

/** Calls `fn` once, `ms` after the last of a burst of calls. */
export function debounce(fn: () => void, ms: number): Debounced {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const call = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn();
    }, ms);
  };
  call.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  return call;
}
