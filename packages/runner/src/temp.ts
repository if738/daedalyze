import { chmod, lstat, readdir, rm, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * Leaves only files and directories in a directory that an agent wrote to:
 * links, pipes, sockets and devices go, and nothing is opened or followed. A
 * link could lead a reader to any file of this machine, and to read a pipe
 * never ends. Throws when one stays that could still be read.
 */
export async function plainOnly(dir: string): Promise<void> {
  // The agent may have locked the directory. Windows has no such bits.
  if (process.platform !== "win32") await chmod(dir, 0o700).catch(() => undefined);
  // What cannot be listed cannot be read either.
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await plainOnly(path);
    else if (!entry.isFile()) {
      try {
        // On Windows a link to a directory is removed like a directory; its target stays.
        await unlink(path).catch(() => rmdir(path));
      } catch (error) {
        if (await lstat(path).catch(() => null))
          throw new Error(
            `cannot remove ${entry.name}, which the run left: ${(error as Error).message}`,
          );
      }
    }
  }
}

/**
 * Removes a temporary directory of a run or a model call. On Windows a process
 * that is still ending, or a virus scanner, can hold it for a moment. What was
 * made in it is paid for by then: a directory that stays must not lose it, so
 * this never throws. What a short wait does not free is tried again beside the work.
 */
export async function removeTemp(dir: string): Promise<void> {
  const options = { recursive: true, force: true } as const;
  // `rm` cannot remove a link to a directory that a container made on a mount of Windows.
  if (process.platform === "win32") await plainOnly(dir).catch(() => undefined);
  try {
    await rm(dir, { ...options, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Elsewhere a directory without the right to write keeps its entries: `plainOnly` gives it back.
    if (process.platform !== "win32") await plainOnly(dir).catch(() => undefined);
    // Waits a little longer each time, 11 s in all; then it is left to the system.
    void rm(dir, { ...options, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}
