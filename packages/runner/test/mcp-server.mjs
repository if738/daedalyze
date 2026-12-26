// An MCP server for tests. The first argument says how it behaves, the second names a file
// that it adds a line to for each message it gets.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [, , mode = "plain", log] = process.argv;
const note = (text) => log && appendFileSync(log, `${text}\n`);
note(`start ${process.pid}`);

const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const tool = (name) => ({
  name,
  description: `Does ${name}`,
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
});

if (mode === "env") note(`env ${Object.keys(process.env).join(" ")}`);
if (mode === "crash") {
  console.error(`first line\nno token ${process.env.TEST_TOKEN ?? "given"}`);
  process.exit(3);
}
if (mode === "stubborn") {
  // Neither it nor what it started ends when its input does.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  note(`child ${child.pid}`);
  setInterval(() => {}, 1000);
}
if (mode === "flood") {
  const line = "x".repeat(1 << 16);
  setInterval(() => process.stdout.write(line), 1);
}

const PAGES = { undefined: ["one", "2"], 2: ["two", "3"], 3: ["three", undefined] };
const instructions = "Ask for one before two.";

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line);
  note(method ?? "answer");
  if (id === undefined || method === undefined) return;
  const result = (value) => send({ id, result: value });
  const error = (code, message, data) => send({ id, error: { code, message, data } });
  if (mode === "silent") return;

  if (mode === "stateless" || mode === "newer") {
    const own = mode === "newer" ? "2027-02-02" : "2026-07-28";
    const version = params._meta?.["io.modelcontextprotocol/protocolVersion"];
    if (method === "initialize" || version === undefined)
      return error(-32600, "every request needs its _meta");
    if (version !== own) return error(-32022, "Unsupported version", { supported: [own] });
    if (method === "server/discover")
      return result({ capabilities: { tools: {} }, instructions, resultType: "complete" });
    return result({ tools: [tool("one")], resultType: "complete" });
  }
  if (method === "initialize") {
    if (mode === "refuses") return error(-32000, "log in first");
    if (mode === "chatty") {
      console.log("Welcome to the server");
      send({ id: 7, method: "roots/list" });
      send({ id: 8, method: "ping" });
      send({ method: "notifications/message", params: {} });
    }
    return result({
      protocolVersion: params.protocolVersion,
      capabilities: mode === "prompts" ? { prompts: {} } : { tools: {} },
      serverInfo: { name: "test", version: "1" },
      ...(mode === "plain" ? { instructions } : {}),
    });
  }
  if (method === "tools/list") {
    if (mode === "endless") return result({ tools: [tool("again")], nextCursor: "more" });
    if (mode !== "paged") return result({ tools: [tool("one"), tool("two")] });
    const [name, nextCursor] = PAGES[params.cursor];
    return result({ tools: [tool(name)], nextCursor });
  }
  error(-32601, "Method not found");
});
