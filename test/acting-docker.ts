import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DockerExec } from "../packages/runner/src/index.ts";

/** Commands of the tests: `has <file> <text>` over the layers, `say <n>`, `missing`. */
function command(run: string, layers: string[], repo: string): { code: number; out: string } {
  const [name, file = "", text = ""] = run.split(" ");
  if (name === "missing") return { code: 127, out: "sh: 1: missing: not found" };
  if (name === "ok") return { code: 0, out: "all fine" };
  if (name === "bad")
    return {
      code: 1,
      out: `${[1, 2, 3, 4, 5, 6, 7].map((n) => `line ${n}`).join("\n")}\n\u001b[31mtoken=abcdef123456\u001b[0m in ${repo}`,
    };
  const at = layers.map((l) => join(l, file)).filter((p) => existsSync(p));
  const good = at.length > 0 && readFileSync(at.at(-1) as string, "utf8").includes(text);
  return { code: good ? 0 : 1, out: good ? "found" : `no ${text} in ${file}` };
}

/**
 * A docker that only acts: the commands "run" on the directories that they
 * were given. `repo` is the path that `bad` writes.
 */
export function actingDocker(repo: () => string, { up = true, images = true } = {}) {
  const calls: string[][] = [];
  const state = new Map<string, { code: number; out: string }>();
  let layers: string[] = [];
  const exec: DockerExec = async (args) => {
    calls.push(args);
    const name = args.at(-1) ?? "";
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (args[0] === "version") return up ? ok("29.0\n") : { code: 1, stdout: "", stderr: "" };
    if (args[0] === "image")
      return images || name.startsWith("daedalyze") ? ok("sha256:1") : { ...ok(), code: 1 };
    if (args[0] === "create") {
      const made = args[2] as string;
      if (made.startsWith("dz-lay")) {
        layers = args
          .map((a) => /^type=bind,source=(.*),target=\/opt\//.exec(a)?.[1])
          .filter((a) => a !== undefined);
        state.set(made, { code: 0, out: "" });
      } else state.set(made, command(name, layers, repo()));
      return ok();
    }
    if (args[0] === "start") return ok(state.get(name)?.out);
    if (args[0] === "inspect")
      return ok(
        JSON.stringify({
          Status: "exited",
          Error: "",
          ExitCode: state.get(name)?.code,
          StartedAt: "2026-01-01T00:00:00Z",
          FinishedAt: "2026-01-01T00:00:01Z",
        }),
      );
    return ok();
  };
  return { exec, calls };
}
