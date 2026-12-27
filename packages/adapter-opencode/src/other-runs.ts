import {
  type Base,
  isOutsideRepo,
  isRecord,
  join,
  type OtherRun,
  rangeOfJson,
} from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import type { Doc } from "./config.ts";

const TOOL_DIRS = ["tool", "tools"] as const;

/**
 * What OpenCode runs by the files of a repository besides MCP servers and the
 * hooks of plugins (code of 2.6.7 and 1.19.6): formatters and language servers of the
 * config, the shell it names, plugins from a package, files of plugins it only
 * loads, and in version 1 tools of one's own in `.opencode/tools`. All start without a question.
 */
export async function otherRuns(
  ir: HarnessIR,
  docs: readonly Doc[],
  dirs: readonly Base[],
): Promise<OtherRun[]> {
  const found: OtherRun[] = [];
  for (const { data, source } of docs) {
    if (isOutsideRepo(source.file)) continue;
    const add = (name: string, value: unknown, path: string[]) =>
      found.push({
        name,
        value,
        source: { file: source.file, range: rangeOfJson(source.text, path) },
      });
    if (typeof data.shell === "string") add("shell", data.shell, ["shell"]);
    for (const kind of ["formatter", "lsp"] as const) {
      const table = data[kind];
      if (!isRecord(table)) continue;
      for (const [name, entry] of Object.entries(table))
        if (isRecord(entry) && entry.command !== undefined && entry.disabled !== true)
          add(`${kind} ${name}`, entry, [kind, name]);
    }
  }
  const hasHook = new Set(ir.edges.flatMap((e) => (e.type === "contains" ? [e.from] : [])));
  for (const node of ir.nodes) {
    if (node.kind !== "plugin" || node.ext?.notLoaded === "disabled") continue;
    if (isOutsideRepo(node.source.file) || hasHook.has(node.id)) continue;
    const { file } = node.source;
    found.push({
      name: `plugin ${node.name}`,
      value: node.ext?.fromPackage ? node.raw : [file, node.raw],
      source: node.source,
    });
  }
  for (const { place, dir } of dirs) {
    if (place.layer !== "project") continue;
    for (const kind of TOOL_DIRS)
      for (const { name, isDirectory } of await place.list(join(dir, kind))) {
        const file = join(join(dir, kind), name);
        if (!isDirectory && /\.[jt]s$/.test(name))
          found.push({ name: `tool ${name}`, value: file, source: { file, range: [1, 1] } });
      }
  }
  return found;
}
