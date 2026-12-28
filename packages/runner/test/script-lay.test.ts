import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LAY_NO_CWD, LAY_SCRIPT } from "../src/index.ts";
import { removeTemp } from "../src/temp.ts";

const temp: string[] = [];
afterAll(async () => {
  for (const d of temp) await removeTemp(d);
});

function tree(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "dz-lay-"));
  temp.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

/** Runs the script as the container does, into a new empty directory. */
function lay(result: string, cwd = ".", ...layers: string[]) {
  const script = join(tree({ "script-lay.mjs": LAY_SCRIPT }), "script-lay.mjs");
  const to = tree();
  const { status, stderr } = spawnSync(process.execPath, [script, result, to, cwd, ...layers], {
    encoding: "utf8",
  });
  const text = (rel: string) => readFileSync(join(to, rel), "utf8");
  return { status, stderr, to, text, has: (rel: string) => existsSync(join(to, rel)) };
}

const root = process.getuid?.() === 0;

// It runs in a Linux container only; Windows has other links and no modes.
describe.skipIf(process.platform === "win32")("laying the files of a check", () => {
  it("copies the result, with modes, and links as links", () => {
    const result = tree({ "src/a.js": "a", "run.sh": "#!/bin/sh\n", "locked.txt": "r" });
    chmodSync(join(result, "run.sh"), 0o755);
    chmodSync(join(result, "locked.txt"), 0o444);
    symlinkSync("src/a.js", join(result, "in"));
    symlinkSync("/nowhere/x", join(result, "out"));
    const r = lay(result);
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect(r.text("src/a.js")).toBe("a");
    expect(statSync(join(r.to, "run.sh")).mode & 0o777).toBe(0o755);
    expect(readlinkSync(join(r.to, "in"))).toBe("src/a.js");
    expect(readlinkSync(join(r.to, "out"))).toBe("/nowhere/x");
  });

  it("never writes through a link of the agent", () => {
    const outside = tree({ "file.js": "mine", "dir/t.js": "mine" });
    const result = tree({ "checks/keep.js": "agent" });
    symlinkSync(join(outside, "file.js"), join(result, "checks/t.js"));
    symlinkSync(join(outside, "dir"), join(result, "linked"));
    const r = lay(result, ".", tree({ "checks/t.js": "check", "linked/t.js": "check" }));
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect(r.text("checks/t.js")).toBe("check");
    expect(r.text("linked/t.js")).toBe("check");
    expect(lstatSync(join(r.to, "linked")).isDirectory()).toBe(true);
    // What else the agent has there stays.
    expect(r.text("checks/keep.js")).toBe("agent");
    expect(readFileSync(join(outside, "file.js"), "utf8")).toBe("mine");
    expect(readFileSync(join(outside, "dir/t.js"), "utf8")).toBe("mine");
  });

  it("replaces a file by a directory and a directory by a file", () => {
    const result = tree({ a: "file", "b/deep/x": "dir" });
    const r = lay(result, ".", tree({ "a/t.js": "check", b: "check" }));
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect([r.text("a/t.js"), r.text("b")]).toEqual(["check", "check"]);
  });

  it("lets the check win over the solution, and the solution over the result", () => {
    const solution = tree({ "a.js": "solution", "b.js": "solution" });
    const files = tree({ "b.js": "check" });
    const r = lay(tree({ "a.js": "agent", "b.js": "agent" }), ".", solution, files);
    expect([r.text("a.js"), r.text("b.js")]).toEqual(["solution", "check"]);
  });

  it("leaves out pipes", () => {
    const result = tree({ "a.js": "a" });
    execFileSync("mkfifo", [join(result, "pipe")]);
    const r = lay(result);
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect([r.has("a.js"), r.has("pipe")]).toEqual([true, false]);
  });

  it.skipIf(root)("leaves out what the agent made unreadable", () => {
    const result = tree({ "a.js": "a", "locked.js": "x", "dir/x.js": "x" });
    chmodSync(join(result, "locked.js"), 0);
    chmodSync(join(result, "dir"), 0);
    const r = lay(result);
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect([r.has("a.js"), r.has("locked.js"), r.has("dir")]).toEqual([true, false, false]);
    // A check cannot pass because there is nothing left to fail.
    chmodSync(result, 0);
    expect(lay(result).status).toBe(LAY_NO_CWD);
  });

  it.skipIf(root)("is not stopped by directories without the right to write", () => {
    const result = tree({ "checks/old.js": "agent", "gone/deep/x.js": "agent" });
    for (const dir of ["checks", "gone/deep", "gone"]) chmodSync(join(result, dir), 0o555);
    const r = lay(result, ".", tree({ "checks/t.js": "check", gone: "check" }));
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect([r.text("checks/t.js"), r.text("checks/old.js"), r.text("gone")]).toEqual([
      "check",
      "agent",
      "check",
    ]);
  });

  it("wants a start directory inside the copy", () => {
    const outside = tree();
    const result = tree({ "packages/api/a.js": "a", file: "x" });
    symlinkSync("packages/api", join(result, "api"));
    symlinkSync(".", join(result, "self"));
    symlinkSync(outside, join(result, "out"));
    symlinkSync("nowhere", join(result, "broken"));
    const status = (cwd: string) => lay(result, cwd).status;
    for (const cwd of [".", "packages/api", "api", "self"])
      expect([cwd, status(cwd)]).toEqual([cwd, 0]);
    for (const cwd of ["packages/web", "file", "out", "broken"])
      expect([cwd, status(cwd)]).toEqual([cwd, LAY_NO_CWD]);
    // The files of the check may bring it.
    expect(lay(result, "checks", tree({ "checks/t.js": "check" })).status).toBe(0);
  });
});
