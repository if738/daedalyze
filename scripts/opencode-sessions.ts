/**
 * Records the sessions of `fixtures/traces/opencode` with a real OpenCode: what
 * its database holds after two prompts that use a skill, a subagent, MCP servers
 * and tools that fail, are refused or bring instructions with them.
 *
 * As in `opencode-context.ts` no account, key or network is needed, a stand-in
 * answers for the model, and the home is in the temporary directory. `<binary>`
 * is that of version 1 or 2. Version 1 loads ripgrep from the network, so have
 * `rg` on the PATH:
 *
 *   node scripts/opencode-sessions.ts <binary>
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../fixtures/traces/opencode/project/", import.meta.url));
const NOWHERE = "http://127.0.0.1:9";
const [given] = process.argv.slice(2);
if (!given) throw new Error("usage: node scripts/opencode-sessions.ts <binary>");
const bin = resolve(given);
const base = mkdtempSync(join(tmpdir(), "dz-opencode-sessions-"));
const home = join(base, "home");
const root = join(home, "code", "shop");

function put(at: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), text);
  }
}

const { PATH, SystemRoot } = process.env;
const env: NodeJS.ProcessEnv = {
  PATH,
  ...(SystemRoot ? { SystemRoot } : {}),
  HOME: home,
  USERPROFILE: home,
  OPENCODE_TEST_HOME: home,
  APPDATA: join(base, "appdata"),
  LOCALAPPDATA: join(base, "local"),
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(base, "data"),
  XDG_STATE_HOME: join(base, "state"),
  XDG_CACHE_HOME: join(base, "cache"),
  TEMP: join(base, "tmp"),
  TMP: join(base, "tmp"),
  TMPDIR: join(base, "tmp"),
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  npm_config_registry: NOWHERE,
  HTTP_PROXY: NOWHERE,
  HTTPS_PROXY: NOWHERE,
  NO_PROXY: "127.0.0.1,localhost",
};
mkdirSync(join(base, "tmp"), { recursive: true });
const version = /(?:^|\D)1\.\d+\.\d+/.test(execFileSync(bin, ["--version"], { env }).toString())
  ? 1
  : 2;

// ---------- the model ----------

interface Tool {
  function: { name: string; parameters?: { properties?: object } };
}
type Call = [names: string[], args: [like: RegExp, value: unknown][], inputTokens?: number];

const file = (path: string) => join(root, path);
/** The first turn, then the second; its call reports a full context, so a summary follows. */
const TURNS: Call[][] = [
  [
    [["read"], [[/path/i, file("src/a.ts")]]],
    [["skill"], [[/^(?:id|name)$/, "ship"]]],
    [
      ["subagent", "task"],
      [
        [/agent/, "reviewer"],
        [/description/, "private title"],
        [/prompt/, "SUBTASK private"],
      ],
    ],
    [["beta_toolb"], []],
    [["execute"], [[/code/, "return await tools.alpha.toola({})"]]],
    [
      ["shell", "bash"],
      [
        [/command/, "exit 3"],
        [/description/, "private words"],
      ],
    ],
    [
      ["shell", "bash"],
      [
        [/command/, "curl https://private.example"],
        [/description/, "private words"],
      ],
    ],
    [
      ["write"],
      [
        [/path/i, file("new.txt")],
        [/content/, "private text\n"],
      ],
    ],
    [["read"], [[/path/i, file("missing.txt")]]],
  ],
  [[["read"], [[/path/i, file("new.txt")]], 196_000]],
];
/** Version 2 takes a summary only in its own form. */
const SUMMARY = "## Objective\n- private answer\n\n## Next Move\n1. private answer";
const OF_SUBAGENT: Call[] = [[["read"], [[/path/i, file("src/a.ts")]]]];

let left: Call[] = [];
let ofSubagent: Call[] = [...OF_SUBAGENT];
let count = 0;
const model = createServer((request, response) => {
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
    const body = JSON.parse(raw) as { messages: { role: string }[]; tools?: Tool[] };
    const text = JSON.stringify(body.messages);
    const isSub = text.includes("SUBTASK") && !text.includes("private prompt");
    const queue = isSub ? ofSubagent : left;
    let call: [string, object] | undefined;
    let input = 100;
    while (body.tools?.length && !call && queue.length > 0) {
      const [names, args, tokens] = queue.shift() as Call;
      const tool = body.tools.find((t) => names.includes(t.function.name));
      if (!tool) continue;
      const known = Object.keys(tool.function.parameters?.properties ?? {});
      const values = args.flatMap(([like, value]) => {
        const name = known.find((key) => like.test(key));
        return name ? [[name, value]] : [];
      });
      call = [tool.function.name, Object.fromEntries(values)];
      input = tokens ?? input;
    }
    const id = `call_${++count}`;
    const send = (delta: object, finish_reason: string | null = null, more = {}) =>
      response.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }], ...more })}\n\n`,
      );
    const usage = {
      usage: {
        prompt_tokens: input,
        completion_tokens: 10,
        total_tokens: input + 10,
        prompt_tokens_details: { cached_tokens: 40 },
        completion_tokens_details: { reasoning_tokens: 3 },
      },
    };
    response.setHeader("content-type", "text/event-stream");
    if (call) {
      const [name, args] = call;
      const tool = { index: 0, id, type: "function" };
      send({
        role: "assistant",
        tool_calls: [{ ...tool, function: { name, arguments: JSON.stringify(args) } }],
      });
      send({}, "tool_calls", usage);
    } else {
      send({
        role: "assistant",
        content: text.includes("## Objective") ? SUMMARY : "private answer",
      });
      send({}, "stop", usage);
    }
    response.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));

// ---------- the repository ----------

const MCP = `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : method === "tools/list"
      ? { tools: [{ name: process.argv[2], description: "fake", inputSchema: { type: "object", properties: {} } }] }
      : method === "tools/call" ? { content: [{ type: "text", text: "private result" }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`;
const mcp = (tool: string, more = {}) => ({
  type: "local",
  command: [process.execPath, join(base, "mcp.mjs"), tool],
  ...more,
});
put(base, { "mcp.mjs": MCP });
put(root, {
  "AGENTS.md": "- Be brief.\n",
  "src/AGENTS.md": "- Types first.\n",
  "src/a.ts": "export {}; // private code\n",
  ".opencode/skills/ship/SKILL.md": "---\nname: ship\ndescription: Ships it\n---\nPush the tag.\n",
  ".opencode/agents/reviewer.md": "---\ndescription: Reviews\nmode: subagent\n---\nLook.\n",
  "opencode.json": JSON.stringify({
    permission: { bash: { "curl *": "deny" } },
    mcp: { alpha: mcp("toola"), beta: mcp("toolb", { codemode: false }) },
  }),
});
const { port } = model.address() as AddressInfo;
put(home, {
  ".config/opencode/opencode.json": JSON.stringify({
    model: "fake/m",
    provider: {
      fake: {
        npm: "@ai-sdk/openai-compatible",
        name: "Fake",
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "x" },
        models: { m: { name: "m", tool_call: true, limit: { context: 200_000, output: 8000 } } },
      },
    },
  }),
});
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
git("init", "-q");
git("add", ".");
git("-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-qm", "x");

function run(prompt: string, more: string[]): Promise<void> {
  const flags = ["run", ...(version === 2 ? ["--standalone"] : []), "--format", "json", ...more];
  const child = spawn(bin, [...flags, prompt], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part) => {
      said += part;
    });
  return new Promise((done, fail) =>
    child.on("close", (code) =>
      code === 0 ? done() : fail(new Error(`exit ${code}\n${said.slice(-2000)}`)),
    ),
  );
}

// ---------- the database ----------

const TABLES = {
  1: ["session", "message", "part"],
  2: ["session_v2", "session_message", "session_part"],
};
/** Of a session only what the importer may look at: others may hold what is nobody's business. */
const COLUMNS =
  /^(?:id|parent_id|session_id|message_id|directory|title|version|agent|type|seq|ordinal|call_id|data|time_(?:created|updated|busy|idle|archived))$/;

const slash = (text: string) => text.replaceAll("\\", "/");
/** The same places on every machine. */
function moved(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(moved);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, moved(item)]));
  if (typeof value !== "string") return value;
  const text = slash(value);
  return text.includes(slash(root)) ? text.replaceAll(slash(root), "/home/u/code/shop") : value;
}

try {
  for (const [i, turn] of TURNS.entries()) {
    left = [...turn];
    ofSubagent = [...OF_SUBAGENT];
    await run(`private prompt ${i + 1}`, i === 0 ? [] : ["--continue"]);
  }
  const db = new DatabaseSync(join(base, "data", "opencode", "opencode.db"), { readOnly: true });
  const tables = Object.fromEntries(
    TABLES[version].map((table) => {
      const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
      return [
        table,
        rows.map((row) =>
          Object.fromEntries(
            Object.entries(row)
              .filter(([key]) => COLUMNS.test(key))
              .map(([key, value]) => [key, moved(key === "data" ? JSON.parse(`${value}`) : value)]),
          ),
        ),
      ];
    }),
  );
  db.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `v${version}.json`), `${JSON.stringify(tables, null, 1)}\n`);
} finally {
  model.close();
  // A server of OpenCode may still hold a file for a moment on Windows.
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
