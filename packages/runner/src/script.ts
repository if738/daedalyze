import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, posix } from "node:path";

/** What a check or a solution may bring: it is copied for every command. */
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;

/** One file of a check or a solution. */
export interface CheckFile {
  /** Relative to the directory, POSIX. */
  path: string;
  size: number;
}

/**
 * The files of a `files` or `solution` directory, or what is wrong with it.
 * Links are refused, also on the way to the directory: the files are laid over
 * the result in a container, where a link would lead somewhere else, and a
 * link must not bring a file from outside the repository into it. Unlike the
 * parsers, this skips no directory: a check may bring its own `node_modules`.
 */
export async function listCheckFiles(
  root: string,
  dir: string,
  field: "files" | "solution",
): Promise<{ files: CheckFile[] } | { problem: string }> {
  const rel = posix.normalize(dir.replace(/\\/g, "/")).replace(/\/$/, "");
  const link = (path: string) => ({ problem: `check files cannot be links: ${path}` });
  const parts = rel.split("/");
  for (let n = 1; n <= parts.length; n++) {
    const path = parts.slice(0, n).join("/");
    const found = await lstat(join(root, path)).catch(() => null);
    if (!found) {
      const what = field === "files" ? "check" : "solution";
      return { problem: `${what} directory ${dir} does not exist` };
    }
    if (found.isSymbolicLink()) return link(path);
    if (!found.isDirectory()) return { problem: `${field} must be a directory` };
  }

  const files: CheckFile[] = [];
  let bytes = 0;
  const open = [""];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, rel, at), { withFileTypes: true });
    } catch (error) {
      return { problem: `cannot read ${posix.join(rel, at)}: ${(error as Error).message}` };
    }
    for (const entry of entries) {
      const path = posix.join(at, entry.name);
      const shown = posix.join(rel, path);
      if (entry.isSymbolicLink()) return link(shown);
      if (entry.isDirectory()) {
        open.push(path);
        continue;
      }
      // Reading a pipe would wait for ever.
      if (!entry.isFile()) return { problem: `not a regular file: ${shown}` };
      const { size } = await lstat(join(root, rel, path));
      bytes += size;
      files.push({ path, size });
      if (files.length > MAX_FILES || bytes > MAX_BYTES)
        return { problem: "the check files are too large (limit 500 files, 20 MB)" };
    }
  }
  return { files: files.sort((a, b) => a.path.localeCompare(b.path, "en")) };
}
