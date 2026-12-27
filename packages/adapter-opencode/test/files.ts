import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const bases: string[] = [];

/** Files in a new directory; `cleanUp` deletes them all. */
export function write(files: Record<string, string | object>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-opencode-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(
      join(root, file),
      typeof text === "string" ? text : JSON.stringify(text, null, 2),
    );
  }
  return root;
}

export function cleanUp(): void {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
}
