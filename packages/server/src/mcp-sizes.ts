/**
 * Sizes of the tools of MCP servers, as the servers told them. Only
 * `dz budget --measure-mcp` asks a server; everything else reads what is kept
 * in the cache directory. Kept are numbers, never a name or a text of a tool.
 */
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  HarnessAdapter,
  LeftOut,
  LoadedItem,
  NewServerSpec,
  SharedRun,
} from "@daedalyze/adapter-kit";
import type { TokenCounter } from "@daedalyze/engine";
import type { McpServerNode } from "@daedalyze/ir";
import type { McpAnswer } from "@daedalyze/runner";
import { cacheDir } from "@daedalyze/store";
import { z } from "zod";

const Counted = z.object({
  /** Names, descriptions and schemas of all tools, and the instructions of the server. */
  full: z.number(),
  /** The names and the instructions: what is in context where the schemas are loaded on demand. */
  names: z.number(),
});

const McpSize = z.object({
  /** ISO time. */
  at: z.string(),
  tools: z.number(),
  /** By the id of the counter. */
  tokens: z.record(z.string(), Counted),
});
export type McpSize = z.infer<typeof McpSize>;

/** By `serverDigest`. */
export type McpSizes = Record<string, McpSize>;

const SizesFile = z.object({ version: z.literal(1), servers: z.record(z.string(), McpSize) });

export const mcpSizesFile = (): string => join(cacheDir(), "mcp-sizes.json");

/** A file that is missing, broken or of another version holds nothing. */
export async function readMcpSizes(file = mcpSizesFile()): Promise<McpSizes> {
  try {
    return SizesFile.parse(JSON.parse(await readFile(file, "utf8"))).servers;
  } catch {
    return {};
  }
}

/** Changes when something was measured. */
export function mcpSizesStamp(file = mcpSizesFile()): number {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

export async function saveMcpSizes(added: McpSizes, file = mcpSizesFile()): Promise<void> {
  const servers = { ...(await readMcpSizes(file)), ...added };
  const sorted = Object.fromEntries(Object.entries(servers).sort(([a], [b]) => (a < b ? -1 : 1)));
  await mkdir(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}`;
  await writeFile(next, `${JSON.stringify({ version: 1, servers: sorted }, null, 1)}\n`);
  await rename(next, file);
}

/** A configured server as a program or an address, whatever the vendor calls its fields. */
export function sharedServerOf(
  adapter: HarnessAdapter,
  node: McpServerNode,
): { server: NewServerSpec; left: LeftOut[] } | { cannot: string } {
  const shared: SharedRun = adapter.asRun?.(node) ?? {
    cannot: "its format is not read here",
  };
  if ("cannot" in shared) return shared;
  return shared.run.kind === "mcpServer"
    ? { server: shared.run.server, left: shared.left }
    : { cannot: "it is no server" };
}

const sorted = (values: Readonly<Record<string, string>> = {}) =>
  Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1));

/** `C:` and `c:`, or a link to the repository, are one repository. */
function realRoot(root: string): string {
  try {
    return realpathSync.native(root);
  } catch {
    return root;
  }
}

/** One server in one repository; a program may be a script of it, an address is the same everywhere. */
export function serverDigest(root: string, server: NewServerSpec): string {
  const identity =
    "url" in server
      ? [server.url, server.bearerVar ?? null]
      : [
          realRoot(root),
          server.command,
          server.args ?? [],
          sorted(server.env),
          [...(server.envVars ?? [])].sort(),
        ];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export function knownSize(
  sizes: McpSizes,
  digest: string,
  counter: string,
  part: LoadedItem["part"],
): { tokens: number; at: string } | undefined {
  const size = sizes[digest];
  const counted = size?.tokens[counter];
  if (!size || !counted) return undefined;
  return { tokens: part === "full" ? counted.full : counted.names, at: size.at };
}

/** The definitions as a model gets them, one tool in a line. */
function textsOf({ tools, instructions = "" }: McpAnswer): { full: string; names: string } {
  const full = tools.map(({ name, description, inputSchema }) =>
    JSON.stringify({ name, description, input_schema: inputSchema }),
  );
  const names = tools.map(({ name }) => name);
  const joined = (lines: string[]) =>
    [...(instructions ? [instructions] : []), ...lines].join("\n");
  return { full: joined(full), names: joined(names) };
}

export async function sizeOf(
  answer: McpAnswer,
  counters: readonly TokenCounter[],
  at = new Date(),
): Promise<McpSize> {
  const { full, names } = textsOf(answer);
  const tokens: McpSize["tokens"] = {};
  for (const counter of counters) {
    const [all = 0, few = 0] = await counter.count([full, names]);
    tokens[counter.id] = { full: all, names: few };
  }
  return { at: at.toISOString(), tools: answer.tools.length, tokens };
}
