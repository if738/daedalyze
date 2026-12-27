/**
 * Records what a real OpenCode puts into its context for the example repositories
 * of `packages/adapter-opencode/test/reality/cases.ts`.
 *
 * No account, key or network is needed: the model is a stand-in in this process,
 * and every other address goes to a port where nothing listens. Each run has a
 * home of its own in the temporary directory. OpenCode starts the MCP servers of
 * the repository it runs in, so this is for our own examples only. `<binary>` is
 * the one of `opencode-<system>` (version 1) or `@opencode/cli-<system>`
 * (version 2) from npm:
 *
 *   node scripts/opencode-context.ts <binary> [part of a case name]
 *
 * With a part of a name it prints those cases and writes nothing.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CASES,
  type Case,
  filled,
  instructionMarks,
  isFor,
} from "../packages/adapter-opencode/test/reality/cases.ts";

const RECORD = fileURLToPath(
  new URL("../packages/adapter-opencode/test/reality/recorded.json", import.meta.url),
);
const TASK = "SUBTASK";
const AT_ONCE = 4;
const NOWHERE = "http://127.0.0.1:9";

const [given, only] = process.argv.slice(2);
if (!given) throw new Error("usage: node scripts/opencode-context.ts <binary> [case]");
const bin = resolve(given);
const base = mkdtempSync(join(tmpdir(), "dz-opencode-context-"));

/** Offers one tool, named by its argument. */
const FAKE_MCP = `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : method === "tools/list"
      ? { tools: [{ name: process.argv[2], description: "fake", inputSchema: { type: "object", properties: {} } }] }
      : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`;

interface Message {
  role: string;
  content?: string | { text?: string }[] | null;
}
interface Tool {
  function: { name: string; description?: string; parameters?: { properties?: object } };
}
interface Body {
  messages: Message[];
  tools?: Tool[];
}

const textOf = ({ content }: Message): string =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
const isSubagent = (body: Body): boolean =>
  body.messages.some((m) => m.role === "user" && textOf(m).trimEnd().endsWith(TASK));

function put(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

/** The name an argument has in this version. */
const argument = (tool: Tool | undefined, like: RegExp): string =>
  Object.keys(tool?.function.parameters?.properties ?? {}).find((key) => like.test(key)) ?? "";

/** A model that reads the file, starts the agent and then says it is done. */
async function standIn({ view, agent }: Case, root: string) {
  const requests: Body[] = [];
  const left: ((tools: Tool[]) => [string, object])[] = [];
  const named = (tools: Tool[], ...names: string[]) =>
    tools.find((tool) => names.includes(tool.function.name));
  if (view)
    left.push((tools) => ["read", { [argument(named(tools, "read"), /path/i)]: join(root, view) }]);
  if (agent)
    left.push((tools) => {
      const tool = named(tools, "subagent", "task");
      return [
        tool?.function.name ?? "task",
        { [argument(tool, /agent/)]: agent, description: "a task", prompt: TASK },
      ];
    });
  let count = 0;
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (part) => {
      raw += part;
    });
    request.on("end", () => {
      if (!request.url?.includes("chat/completions")) {
        response.setHeader("content-type", "application/json");
        response.end('{"data":[]}');
        return;
      }
      const body = JSON.parse(raw) as Body;
      // Without tools: the title of the session.
      if (body.tools) requests.push(body);
      const call = body.tools && !isSubagent(body) ? left.shift()?.(body.tools) : undefined;
      const id = `c${++count}`;
      const send = (delta: object, finish_reason: string | null = null) =>
        response.write(
          `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
        );
      response.setHeader("content-type", "text/event-stream");
      if (call) {
        const [name, args] = call;
        const tool = { index: 0, id, type: "function" };
        send({
          role: "assistant",
          tool_calls: [{ ...tool, function: { name, arguments: JSON.stringify(args) } }],
        });
        send({}, "tool_calls");
      } else {
        send({ role: "assistant", content: "done" });
        send({}, "stop");
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { requests, port: (server.address() as AddressInfo).port, close: () => server.close() };
}

function environment(at: string): NodeJS.ProcessEnv {
  const home = join(at, "home");
  const { PATH, SystemRoot } = process.env;
  mkdirSync(join(at, "tmp"), { recursive: true });
  return {
    PATH,
    ...(SystemRoot ? { SystemRoot } : {}),
    HOME: home,
    USERPROFILE: home,
    OPENCODE_TEST_HOME: home,
    OPENCODE_TEST_MANAGED_CONFIG_DIR: join(at, "managed"),
    APPDATA: join(at, "appdata"),
    LOCALAPPDATA: join(at, "local"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(at, "data"),
    XDG_STATE_HOME: join(at, "state"),
    XDG_CACHE_HOME: join(at, "cache"),
    TEMP: join(at, "tmp"),
    TMP: join(at, "tmp"),
    TMPDIR: join(at, "tmp"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    npm_config_registry: NOWHERE,
    HTTP_PROXY: NOWHERE,
    HTTPS_PROXY: NOWHERE,
    NO_PROXY: "127.0.0.1,localhost",
  };
}

const release =
  execFileSync(bin, ["--version"], { env: environment(join(base, "version")) })
    .toString()
    .match(/\d+\.\d+\.\d+/)?.[0] ?? "unknown";
const version = release.startsWith("1.") ? 1 : 2;

async function record(example: Case, index: number): Promise<string[]> {
  const at = join(base, `${index}`);
  const [home, mcp] = [join(at, "home"), join(at, "fake-mcp.mjs")];
  const root = join(home, "code/repo");
  const cwd = join(root, example.launch ?? "");
  mkdirSync(cwd, { recursive: true });
  put(at, { "fake-mcp.mjs": FAKE_MCP });
  const places = { node: process.execPath, mcp };
  put(root, filled(example.files, places));
  put(home, filled(example.home ?? {}, places));
  put(join(at, "managed"), filled(example.managed ?? {}, places));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-qm", "x", "--allow-empty");
  const model = await standIn(example, root);
  // Where no example puts a file: it is read before all others.
  put(home, {
    ".config/opencode/opencode.json": JSON.stringify({
      model: "fake/m",
      provider: {
        fake: {
          npm: "@ai-sdk/openai-compatible",
          name: "Fake",
          options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "x" },
          models: {
            m: { name: "m", tool_call: true, limit: { context: 200_000, output: 8000 } },
          },
        },
      },
    }),
  });
  const { code, stderr } = await run(cwd, environment(at));
  model.close();
  const main = model.requests.filter((r) => !isSubagent(r));
  const [first] = main;
  if (code !== 0 || !first) throw new Error(`${example.name}: exit ${code}\n${stderr}`);

  const start = marksOf(first);
  const later = main
    .slice(1)
    .flatMap((body) => body.messages.filter((m) => m.role !== "system"))
    .flatMap((message) => instructionMarks(textOf(message)))
    .filter((mark) => !start.includes(mark));
  const sub = model.requests.find(isSubagent);
  if (example.agent && !sub) throw new Error(`${example.name}: the subagent did not start`);
  return [
    ...start,
    ...[...new Set(later)].map((m) => `on view: ${m}`),
    ...(sub ? marksOf(sub).map((m) => `subagent: ${m}`) : []),
  ].sort();
}

function run(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stderr: string }> {
  const flags = ["run", ...(version === 2 ? ["--standalone"] : []), "--format", "json", "Go"];
  const child = spawn(bin, flags, {
    cwd,
    env,
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 60_000,
  });
  let stderr = "";
  child.stderr.on("data", (part) => {
    stderr += part;
  });
  return new Promise((done) => child.on("close", (code) => done({ code, stderr })));
}

/** What a request to the model tells about the harness. */
function marksOf(body: Body): string[] {
  const text = body.messages.map(textOf).join("\n");
  const task = body.tools?.find((t) => /^(?:subagent|task)$/.test(t.function.name));
  const [, agents = ""] = (task?.function.description ?? "").split(/^Available .*agent.*:$/m);
  const [, spaces = ""] = text.split("## Namespaces");
  return [
    ...instructionMarks(text),
    ...[...text.matchAll(/<skill>([\s\S]*?)<\/skill>/g)].flatMap(([, item = ""]) => {
      const name = /<(?:id|name)>(.*?)<\//.exec(item)?.[1];
      const about = /<description>([\s\S]*?)<\/description>/.exec(item)?.[1] ?? "";
      return about.startsWith("D-") ? [`skill ${name}: ${about}`] : [];
    }),
    ...[...agents.matchAll(/^- (\S+): (.*)$/gm)].flatMap(([, name, about = ""]) =>
      about.startsWith("D-")
        ? [`agent ${name}: ${about}`]
        : about.startsWith("This subagent should only")
          ? [`agent ${name}`]
          : [],
    ),
    ...(body.tools ?? [])
      .filter((t) => t.function.description === "fake")
      .map((t) => `tool ${t.function.name}`),
    // The names of the other namespaces are followed by what they are for.
    ...[...spaces.matchAll(/^- (\S+)$/gm)].map(([, name]) => `server ${name}`),
  ];
}

try {
  const chosen = CASES.filter((c) => isFor(c, version) && (!only || c.name.includes(only)));
  const found: Record<string, string[]> = {};
  const queue = [...chosen.entries()];
  const failed: unknown[] = [];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, example] = next;
      try {
        found[example.name] = await record(example, index);
      } catch (error) {
        failed.push(error);
        console.error(error);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  const ordered = Object.fromEntries(chosen.map((c) => [c.name, found[c.name] ?? []]));
  if (only) console.log(JSON.stringify(ordered, null, 2));
  else if (failed.length > 0) process.exitCode = 1;
  else {
    const old = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : {};
    const all = Object.entries({ ...old, [release]: ordered }).sort(([a], [b]) => (a < b ? -1 : 1));
    writeFileSync(RECORD, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`);
  }
} finally {
  // A server of OpenCode may still hold a file for a moment on Windows.
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
