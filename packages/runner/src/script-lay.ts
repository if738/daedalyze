/**
 * Lays out what a `script` grader works on: the result of the agent, and over
 * it the files of the check. Plain Node, no dependencies; runs in a container
 * of its own, because the result can hold links that the agent made, and the
 * host must not follow them.
 *
 * `node script-lay.mjs <result> <target> <cwd> [<directory laid over it>...]`
 *
 * Nothing the agent can leave behind may end this with an error: that would
 * make the check unknown, and take the run out of the statistics.
 */
export const LAY_SCRIPT = `import { constants } from "node:fs";
import { access, chmod, copyFile, cp, lstat, mkdir, readdir, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { join, sep } from "node:path";
const [from, to, cwd, ...layers] = process.argv.slice(2);
const { R_OK, X_OK } = constants;

// Without the right to read the result there is nothing to check, not even that it is empty.
await access(from, R_OK | X_OK).catch(() => process.exit(3));

// Files, directories, links as links. No pipes, sockets or devices. What the agent
// made unreadable is left out: the check decides whether it was needed.
await cp(from, to, {
  recursive: true,
  verbatimSymlinks: true,
  preserveTimestamps: true,
  filter: async (source) => {
    const s = await lstat(source);
    if (s.isSymbolicLink()) return true;
    if (!s.isFile() && !s.isDirectory()) return false;
    return access(source, s.isDirectory() ? R_OK | X_OK : R_OK).then(() => true, () => false);
  },
});

// A directory without the right to write keeps its entries, also from \`rm -rf\`. Changed only
// where it is needed: the mount itself can belong to root.
async function unlock(dir) {
  const mode = (await stat(dir)).mode & 0o777;
  if ((mode & 0o700) !== 0o700) await chmod(dir, mode | 0o700);
}

async function clear(path) {
  if (!(await lstat(path)).isDirectory()) return unlink(path);
  await unlock(path);
  for (const name of await readdir(path)) await clear(join(path, name));
  await rmdir(path);
}

// A layer wins: whatever is in its way is removed, never written through.
async function lay(layer, dir) {
  await unlock(join(to, dir));
  for (const entry of await readdir(join(layer, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const target = join(to, path);
    const there = await lstat(target).catch(() => null);
    if (entry.isDirectory()) {
      if (there && !there.isDirectory()) await clear(target);
      await mkdir(target, { recursive: true });
      await lay(layer, path);
    } else if (entry.isFile()) {
      if (there) await clear(target);
      await copyFile(join(layer, path), target);
    }
  }
}
for (const layer of layers) await lay(layer, "");

// Docker would create a missing directory, and a test runner finds nothing to fail in an empty one.
const root = await realpath(to);
const start = await realpath(join(to, cwd)).catch(() => null);
const inside = start !== null && (start === root || start.startsWith(root + sep));
if (!inside || !(await stat(start)).isDirectory()) process.exit(3);
`;

/** Exit code of the script when the start directory is not one inside the copy, or nothing can be read. */
export const LAY_NO_CWD = 3;
