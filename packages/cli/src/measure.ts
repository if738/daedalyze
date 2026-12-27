/**
 * `dz budget --measure-mcp`: starts the MCP servers of the repository, or
 * connects to them, and asks for their list of tools, since no file tells how
 * much context the schemas take. Next to `dz launch` this is the only command
 * that runs something of a parsed repository, so it says first what will run
 * and asks. Servers from outside the repository are left out.
 */
import { accessSync, constants, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { isOutsideRepo, type NewServerSpec, redactServer } from "@daedalyze/adapter-kit";
import { insecureHost, localCounter, type TokenCounter, unpinnedPackages } from "@daedalyze/engine";
import type { McpServerNode } from "@daedalyze/ir";
import { listMcpTools, MCP_LIMITS, type McpTarget } from "@daedalyze/runner";
import {
  type BudgetSelection,
  budgetReports,
  type McpSizes,
  mcpSizesFile,
  saveMcpSizes,
  serverDigest,
  sharedServerOf,
  sizeOf,
} from "@daedalyze/server";
import type { IO } from "./common.ts";
import type { Machine } from "./doctor.ts";
import type { Harness } from "./harness.ts";
import { programOf } from "./launch.ts";
import { confirm } from "./model.ts";
import { count, plural, program, vendorName } from "./page.ts";
import { cut, plainText } from "./style.ts";

/** What is asked of the machine and the user; replaced in tests. */
export interface MeasureHooks extends Pick<Machine, "env" | "platform"> {
  confirm(question: string): Promise<boolean>;
  timeoutMs: number;
}

/** One server of the harness and what came of it, for `--format json`. */
export interface Measured {
  nodeId: string;
  vendor: string;
  name: string;
  status: "measured" | "failed" | "skipped" | "declined";
  tools?: number;
  /** In tokens of the counter of the report. */
  tokens?: { full: number; names: number };
  /** Why there is no size. */
  reason?: string;
}

interface Asked {
  digest: string;
  /** The same server in the config of several vendors. */
  nodes: McpServerNode[];
  /** For people: the command or the address, and what goes along. */
  what: string[];
  target: McpTarget;
  /** Values that no message may show. */
  secrets: string[];
}

interface Skipped {
  node: McpServerNode;
  reason: string;
}

// ---------- what a server is started with ----------

/** What programs need to run at all. Everything else a server gets only when its config names it. */
const NEEDED = {
  win32: [
    "APPDATA",
    "COMSPEC",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "PATH",
    "PATHEXT",
    "PROCESSOR_ARCHITECTURE",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
  ],
  other: ["HOME", "LANG", "LC_ALL", "LOGNAME", "PATH", "SHELL", "TERM", "TMPDIR", "USER"],
};

function neededOf({ env, platform }: Pick<Machine, "env" | "platform">): Record<string, string> {
  const windows = platform === "win32";
  const names = new Set(windows ? NEEDED.win32 : NEEDED.other);
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) =>
      value !== undefined && names.has(windows ? name.toUpperCase() : name) ? [[name, value]] : [],
    ),
  );
}

class Unable extends Error {}

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** Puts the values of variables into the config, and remembers which were taken. */
class Variables {
  readonly taken = new Map<string, string>();

  constructor(private readonly machine: Pick<Machine, "env" | "platform">) {}

  value(name: string): string | undefined {
    const { env, platform } = this.machine;
    const found =
      platform === "win32"
        ? Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1]
        : env[name];
    if (found) this.taken.set(name, found);
    return found || undefined;
  }

  need(name: string): string {
    const value = this.value(name);
    if (value === undefined) throw new Unable(`the variable ${name} it needs is not set`);
    return value;
  }

  fill(text: string): string {
    return text.replace(REFERENCE, (_, name: string, otherwise?: string) =>
      otherwise === undefined ? this.need(name) : (this.value(name) ?? otherwise),
    );
  }
}

/** A command with a path is looked up from the directory the server starts in, as the vendors do. */
function programAt(command: string, cwd: string, machine: Pick<Machine, "env" | "platform">) {
  const windows = machine.platform === "win32";
  if (!(windows ? /[\\/]/ : /\//).test(command))
    return programOf(windows ? command.replace(/\.(?:exe|com|cmd|bat)$/i, "") : command, machine);
  const path = resolve(cwd, command);
  for (const ending of windows && !extname(path) ? [".com", ".exe", ".cmd", ".bat"] : [""]) {
    const file = path + ending;
    try {
      if (!statSync(file).isFile()) continue;
      if (!windows) accessSync(file, constants.X_OK);
      const startable = !windows || /\.(?:exe|com)$/i.test(file);
      return programOf(command, machine, { file, startable });
    } catch {
      // Not here.
    }
  }
  return null;
}

const quoted = (word: string): string => (/^[^\s"']+$/.test(word) ? word : JSON.stringify(word));

function prepare(
  server: NewServerSpec,
  cwd: string,
  machine: Pick<Machine, "env" | "platform">,
): Pick<Asked, "what" | "target" | "secrets"> {
  const variables = new Variables(machine);
  const from = (names: Iterable<string>, verb: string): string[] => {
    const list = [...new Set(names)];
    return list.length > 0 ? [`${verb} ${list.join(", ")} from your environment`] : [];
  };
  if ("url" in server) {
    let url: URL;
    const address = variables.fill(server.url);
    try {
      url = new URL(address);
    } catch {
      throw new Unable("its address is no URL");
    }
    if (!/^https?:$/.test(url.protocol)) throw new Unable("its address is not one of HTTP");
    if (url.username || url.password) throw new Unable("its address holds a login");
    const token = server.bearerVar ? variables.need(server.bearerVar) : undefined;
    if (token && insecureHost(address))
      throw new Unable("its address is http, so the token could be read on the way");
    return {
      what: [
        `connects to ${String(redactServer({ url: server.url }).url)}${url.search ? " (with a query)" : ""}`,
        ...from(variables.taken.keys(), "sends"),
      ],
      target: { url: address, ...(token ? { token } : {}) },
      secrets: [...variables.taken.values()],
    };
  }
  const { args = [], env = {}, envVars = [] } = server;
  const command = variables.fill(server.command);
  const filled = args.map((arg) => variables.fill(arg));
  const own = Object.fromEntries([
    ...Object.entries(env).map(([name, value]) => [name, variables.fill(value)]),
    ...envVars.map((name) => [name, variables.need(name)]),
  ]) as Record<string, string>;
  const found = programAt(command, cwd, machine);
  if (!found) throw new Unable(`${command} is not on PATH`);
  if ("script" in found) throw new Unable(`${command} is a script that cannot be started safely`);
  const shown = (redactServer({ args }).args as string[]).map(quoted);
  const loose = unpinnedPackages(command, filled);
  const named = Object.keys(env);
  return {
    what: [
      `starts ${[quoted(server.command), ...shown].join(" ")}`,
      ...(named.length > 0 ? [`sets ${named.join(", ")}`] : []),
      ...from(variables.taken.keys(), "gets"),
      ...(loose.length > 0
        ? [`warning: ${loose.join(", ")} has no exact version, so the newest one is run`]
        : []),
    ],
    target: {
      file: found.file,
      args: [...found.args, ...filled],
      cwd,
      env: { ...neededOf(machine), ...own },
    },
    secrets: [...variables.taken.values(), ...Object.values(env)],
  };
}

// ---------- which servers ----------

/** A field that is not carried into the start, but without which it is another server. */
const missing = (what: string): string | undefined =>
  what === "cwd"
    ? "it starts in a directory of its own, which is not done here"
    : what === "envFile"
      ? "it takes variables from a file, which is not read here"
      : what === "auth"
        ? "it signs in with an account, which is not done here"
        : what.startsWith("header ")
          ? `its ${what} is not sent here`
          : undefined;

/** Those that a session of the chosen vendors and agents starts with. */
async function plan(
  harness: Harness,
  selection: BudgetSelection,
  machine: Pick<Machine, "env" | "platform">,
): Promise<{ asked: Asked[]; skipped: Skipped[] }> {
  // Only which lines there are matters, so nothing is counted.
  const nothing: TokenCounter = {
    method: "local",
    id: "none",
    count: async (texts) => texts.map(() => 0),
  };
  const lines = (await budgetReports(harness, selection, nothing)).flatMap(({ vendor, report }) =>
    report.lines.flatMap(({ kind, nodeId }) => (kind === "mcpServer" ? [{ vendor, nodeId }] : [])),
  );
  const { root, launchDir = "." } = harness.repo;
  const cwd = resolve(root, launchDir);
  const asked = new Map<string, Asked>();
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  for (const { vendor, nodeId } of lines) {
    const part = [...harness.parts, ...harness.apart].find((p) => p.adapter.id === vendor);
    const node = part?.ir.nodes.find((n) => n.id === nodeId);
    if (!part || node?.kind !== "mcpServer" || seen.has(nodeId)) continue;
    seen.add(nodeId);
    try {
      if (isOutsideRepo(node.source.file) || !["project", "local"].includes(node.layer))
        throw new Unable("it is not configured in the repository");
      const shared = sharedServerOf(part.adapter, node);
      if ("cannot" in shared) throw new Unable(shared.cannot);
      const lost = shared.left.flatMap(({ what }) => missing(what) ?? [])[0];
      if (lost) throw new Unable(lost);
      const digest = serverDigest(root, shared.server);
      const limited = shared.left.some(({ what }) => /tools$/.test(what))
        ? [`${vendorName(vendor)} takes only some of its tools; the size is that of all`]
        : [];
      const same = asked.get(digest);
      if (same) {
        same.nodes.push(node);
        same.what.push(...limited);
      } else {
        const ready = prepare(shared.server, cwd, machine);
        asked.set(digest, {
          digest,
          nodes: [node],
          ...ready,
          what: [...ready.what, ...limited],
        });
      }
    } catch (error) {
      if (!(error instanceof Unable)) throw error;
      skipped.push({ node, reason: error.message });
    }
  }
  return { asked: [...asked.values()], skipped };
}

// ---------- what is said ----------

const nameOf = ({ nodes }: Pick<Asked, "nodes">): string => {
  const names = [...new Set(nodes.map((n) => plainText(n.name)))].join(", ");
  return `${names} (${[...new Set(nodes.map((n) => vendorName(n.vendor)))].join(", ")})`;
};

function planText(asked: readonly Asked[], cwd: string, timeoutMs: number, sent: boolean): string {
  const programs = asked.some(({ target }) => "file" in target);
  return [
    "To learn the size of their tools, these MCP servers are asked for their list. No tool is called.",
    ...asked.flatMap((server) => [
      `  ${nameOf(server)}`,
      ...server.what.map((line) => `    ${plainText(line)}`),
    ]),
    ...(programs
      ? [
          `This is no sandbox: a program runs in ${plainText(cwd)} with your rights, as it does`,
          "when your agent starts it. It is stopped after the answer.",
        ]
      : []),
    `Each has ${plural(Math.round(timeoutMs / 1000), "second")}, one after the other.`,
    ...(sent ? ["The texts of the tools are sent to the token counter of Anthropic."] : []),
    "",
  ].join("\n");
}

/** What a server says of its failure may repeat what it was given. */
function safely(text: string, secrets: readonly string[]): string {
  let safe = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    if (secret.length >= 6) safe = safe.replaceAll(secret, "<redacted>");
  return cut(plainText(safe), 300);
}

// ---------- the command ----------

export async function measureServers(
  harness: Harness,
  selection: BudgetSelection,
  counter: TokenCounter,
  io: IO,
  yes: boolean,
  replaced: Partial<MeasureHooks> = {},
): Promise<Measured[]> {
  const hooks: MeasureHooks = {
    env: process.env,
    platform: process.platform,
    confirm,
    timeoutMs: MCP_LIMITS.timeoutMs,
    ...replaced,
  };
  const { asked, skipped } = await plan(harness, selection, hooks);
  const of = (node: McpServerNode) => ({
    nodeId: node.id,
    vendor: node.vendor,
    name: node.name,
  });
  const results: Measured[] = skipped.map(({ node, reason }) => ({
    ...of(node),
    status: "skipped",
    reason: plainText(reason),
  }));
  for (const { node, reason } of skipped)
    io.stderr(`not asked: ${nameOf({ nodes: [node] })}: ${plainText(reason)}\n`);
  if (asked.length === 0) {
    io.stderr("there is no MCP server to ask\n");
    return results;
  }

  const { root, launchDir = "." } = harness.repo;
  io.stderr(planText(asked, resolve(root, launchDir), hooks.timeoutMs, counter.method === "api"));
  if (!yes && !(await hooks.confirm("ask them? [y/N] "))) {
    io.stderr(`nothing was started; ${program()} budget --measure-mcp --yes does not ask\n`);
    for (const { nodes } of asked)
      results.push(...nodes.map((node) => ({ ...of(node), status: "declined" as const })));
    return results;
  }

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  const sizes: McpSizes = {};
  // The screens count with the local counter, whatever this report counts with.
  const local = localCounter();
  const counters = counter.id === local.id ? [counter] : [counter, local];
  try {
    for (const server of asked) {
      const { nodes, target, secrets, digest } = server;
      let result: Pick<Measured, "status" | "tools" | "tokens" | "reason">;
      try {
        const { timeoutMs } = hooks;
        const answer = await listMcpTools(target, { timeoutMs, signal: stop.signal });
        const size = await sizeOf(answer, counters);
        sizes[digest] = size;
        const tokens = size.tokens[counter.id] as { full: number; names: number };
        result = { status: "measured", tools: size.tools, tokens };
        io.stderr(
          `${nameOf(server)}: ${plural(size.tools, "tool")}, ${count(tokens.full)} tokens; their names ${count(tokens.names)}\n`,
        );
      } catch (error) {
        const reason = safely((error as Error).message, secrets);
        result = { status: "failed", reason };
        io.stderr(`${nameOf(server)}: ${reason}\n`);
      }
      results.push(...nodes.map((node) => ({ ...of(node), ...result })));
    }
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  if (Object.keys(sizes).length > 0) {
    await saveMcpSizes(sizes);
    io.stderr(`the sizes are kept in ${mcpSizesFile()}\n`);
  }
  return results;
}
