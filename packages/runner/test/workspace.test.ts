import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareWorkspace } from "../src/index.ts";
import { plainOnly, removeTemp } from "../src/temp.ts";

const POSIX = process.platform !== "win32";

let base = "";
let root = "";
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "dz-ws-"));
  root = join(base, "repo");
  for (const dir of ["shared/x", "links", ".daedalyze/fixture/data"])
    mkdirSync(join(root, dir), { recursive: true });
  mkdirSync(join(base, "outside"));
  writeFileSync(join(root, "shared/x/a.md"), "original\n");
  writeFileSync(join(root, ".daedalyze/secret.yaml"), "expect: nothing\n");
  writeFileSync(join(base, "outside/o.md"), "o\n");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("links of the copy lead into the copy, and never to the scenarios", async () => {
  symlinkSync(join(root, "shared/x"), join(root, "links/x"), "junction");
  symlinkSync(join(root, "gone"), join(root, "links/gone"), "junction");
  symlinkSync(join(root, ".daedalyze"), join(root, "links/dz"), "junction");
  symlinkSync(join(base, "outside"), join(root, "links/out"), "junction");
  const workspace = await prepareWorkspace(root);
  try {
    const at = (path: string) => join(workspace.dir, path);
    expect(lstatSync(at("links/x")).isSymbolicLink()).toBe(true);
    expect(realpathSync(at("links/x"))).toBe(realpathSync(at("shared/x")));
    writeFileSync(at("links/x/a.md"), "changed\n");
    expect(readFileSync(join(root, "shared/x/a.md"), "utf8")).toBe("original\n");
    expect(existsSync(at("links/dz/secret.yaml"))).toBe(false);
    expect(existsSync(at("links/gone"))).toBe(false);
    // A link out of the repository stays what it is.
    expect(realpathSync(at("links/out"))).toBe(realpathSync(join(base, "outside")));
  } finally {
    await workspace.dispose();
  }
  expect(existsSync(join(base, "outside/o.md"))).toBe(true);
});

it("links of a fixture lead into the copy too", async () => {
  const fixture = join(root, ".daedalyze/fixture");
  writeFileSync(join(fixture, "data/f.md"), "f\n");
  symlinkSync(join(fixture, "data"), join(fixture, "linked"), "junction");
  const workspace = await prepareWorkspace(root, { fixture: ".daedalyze/fixture" });
  try {
    expect(realpathSync(join(workspace.dir, "linked"))).toBe(
      realpathSync(join(workspace.dir, "data")),
    );
    expect(readFileSync(join(workspace.dir, "linked/f.md"), "utf8")).toBe("f\n");
  } finally {
    await workspace.dispose();
  }
});

it("a file behind a link out of the copy is not read", async () => {
  const workspace = await prepareWorkspace(root);
  try {
    symlinkSync(join(base, "outside"), join(workspace.dir, "out"), "junction");
    symlinkSync(join(workspace.dir, "shared"), join(workspace.dir, "in"), "junction");
    expect(await workspace.readFile("out/o.md")).toBeNull();
    expect(await workspace.readFile("in/x/a.md")).toBe("original\n");
    expect(await workspace.readFile("shared")).toBeNull();
    expect(await workspace.linkTo("out")).toContain("outside");
    expect(await workspace.linkTo("shared/x/a.md")).toBeNull();
    // The links are new, what they lead to is not.
    expect(await workspace.changedFiles()).toEqual(["in", "out"]);
  } finally {
    await workspace.dispose();
  }
});

it.runIf(POSIX)("links and pipes that a run leaves are listed, not opened", async () => {
  symlinkSync("shared/x/a.md", join(root, "same.md"));
  const workspace = await prepareWorkspace(root);
  try {
    const at = (path: string) => join(workspace.dir, path);
    symlinkSync(join(base, "outside/o.md"), at("secret.md"));
    execFileSync("mkfifo", [at("pipe")]);
    expect(await workspace.readFile("secret.md")).toBeNull();
    expect(await workspace.readFile("pipe")).toBeNull();
    expect(await workspace.readFile("same.md")).toBe("original\n");
    writeFileSync(at("shared/x/a.md"), "changed by the run\n");
    // Not `same.md`: the link is as it was.
    expect(await workspace.changedFiles()).toEqual(["pipe", "secret.md", "shared/x/a.md"]);
    rmSync(at("same.md"));
    symlinkSync(join(base, "outside/o.md"), at("same.md"));
    expect(await workspace.changedFiles()).toContain("same.md");
  } finally {
    await workspace.dispose();
  }
});

it("only files and directories stay, and what a link led to is as it was", async () => {
  const dir = join(base, "home");
  mkdirSync(join(dir, "logs/deep"), { recursive: true });
  writeFileSync(join(dir, "logs/deep/s.jsonl"), "{}\n");
  symlinkSync(join(base, "outside"), join(dir, "logs/out"), "junction");
  symlinkSync(join(base, "gone"), join(dir, "logs/gone"), "junction");
  if (POSIX) {
    symlinkSync(join(base, "outside/o.md"), join(dir, "logs/deep/o.jsonl"));
    execFileSync("mkfifo", [join(dir, "logs/deep/pipe.jsonl")]);
    // Locked by the agent, so that nothing in it can be removed.
    chmodSync(join(dir, "logs/deep"), 0o500);
  }
  await plainOnly(dir);
  expect(readdirSync(join(dir, "logs"))).toEqual(["deep"]);
  expect(readdirSync(join(dir, "logs/deep"))).toEqual(["s.jsonl"]);
  expect(readFileSync(join(base, "outside/o.md"), "utf8")).toBe("o\n");
  await removeTemp(dir);
  expect(existsSync(dir)).toBe(false);
});

it.skipIf(!POSIX)("removes a directory that a run left without the right to write", async () => {
  const dir = join(base, "left");
  mkdirSync(join(dir, "cache/mod"), { recursive: true });
  writeFileSync(join(dir, "cache/mod/a.go"), "x");
  chmodSync(join(dir, "cache/mod"), 0o555);
  chmodSync(join(dir, "cache"), 0o555);
  await removeTemp(dir);
  // The last attempt goes on beside the work.
  for (let i = 0; i < 50 && existsSync(dir); i++) await new Promise((r) => setTimeout(r, 20));
  expect(existsSync(dir)).toBe(false);
});
