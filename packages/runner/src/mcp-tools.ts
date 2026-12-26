/**
 * Asks an MCP server for its list of tools, and nothing else: `initialize` and
 * `tools/list`, never a call of a tool. The server is code of somebody else,
 * so what it sends is limited in size, pages and time, and its program is
 * stopped afterwards with everything it started. Only `dz budget --measure-mcp`
 * uses this, after the user agreed.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";

export type McpTarget =
  | { file: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }
  | { url: string; token?: string };

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpAnswer {
  tools: McpTool[];
  /** What the server tells a model about itself. */
  instructions?: string;
}

export interface McpLimits {
  /** For everything, the first download of a package included. */
  timeoutMs: number;
  /** For all that the server sends. */
  bytes: number;
  pages: number;
}

export const MCP_LIMITS: McpLimits = { timeoutMs: 60_000, bytes: 16 * 1024 * 1024, pages: 100 };

/** Why there is no list; the message is a sentence without a period. */
export class McpError extends Error {}

/** The last version with a handshake, and the one that has none. */
const HANDSHAKE = "2025-11-25";
const STATELESS = "2026-07-28";
const CLIENT = { name: "daedalyze", version: "1" };
/** How long a program may take to end by itself. */
const GRACE_MS = 1_000;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An answer of the server that says no, unlike a server that is not there. */
class Refused extends McpError {
  constructor(
    readonly code: unknown,
    text: unknown,
    readonly data?: unknown,
  ) {
    super(`the server answered with an error: ${typeof text === "string" ? text : code}`);
  }
}

interface Connection {
  /** `version`: of a request without a handshake. */
  request(method: string, params: Json, version?: string): Promise<Json>;
  notify(method: string): Promise<void>;
  /** The version that the handshake gave. */
  agreed(version: string): void;
  close(): Promise<void>;
}

/** The result in a message, or the error it carries. */
function resultOf(message: Json): Json {
  if (isRecord(message.error))
    throw new Refused(message.error.code, message.error.message, message.error.data);
  if (!isRecord(message.result)) throw new McpError("the server sent an answer without a result");
  return message.result;
}

// ---------- the conversation ----------

const stateless = (version: string): Json => ({
  _meta: {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": CLIENT,
  },
});

/** A server without a handshake says so with an error; then each request carries what it needs. */
async function open(connection: Connection): Promise<{ hello: Json; version?: string }> {
  let refusal: Refused;
  try {
    const hello = await connection.request("initialize", {
      protocolVersion: HANDSHAKE,
      capabilities: {},
      clientInfo: CLIENT,
    });
    if (typeof hello.protocolVersion === "string") connection.agreed(hello.protocolVersion);
    await connection.notify("notifications/initialized");
    return { hello };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    refusal = error;
  }
  const discover = async (version: string) => ({
    hello: await connection.request("server/discover", stateless(version), version),
    version,
  });
  try {
    return await discover(STATELESS);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // It may speak a newer version without a handshake: it names those it knows.
    const supported = isRecord(error.data) ? error.data.supported : undefined;
    const other = Array.isArray(supported)
      ? supported.find((v): v is string => typeof v === "string" && v > STATELESS)
      : undefined;
    if (!other) throw refusal;
    return discover(other);
  }
}

function toolOf(value: unknown): McpTool {
  if (!isRecord(value) || typeof value.name !== "string")
    throw new McpError("the server sent a tool without a name");
  return {
    name: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(value.inputSchema === undefined ? {} : { inputSchema: value.inputSchema }),
  };
}

async function ask(connection: Connection, limits: McpLimits): Promise<McpAnswer> {
  const { hello, version } = await open(connection);
  const said = typeof hello.instructions === "string" ? hello.instructions : "";
  const instructions = said === "" ? {} : { instructions: said };
  // A server may have prompts or resources only.
  if (isRecord(hello.capabilities) && !hello.capabilities.tools)
    return { tools: [], ...instructions };
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 1; ; page++) {
    const result = await connection.request(
      "tools/list",
      { ...(cursor === undefined ? {} : { cursor }), ...(version ? stateless(version) : {}) },
      version,
    );
    if (!Array.isArray(result.tools)) throw new McpError("the server sent no list of tools");
    tools.push(...result.tools.map(toolOf));
    if (typeof result.nextCursor !== "string") return { tools, ...instructions };
    if (page >= limits.pages) throw new McpError(`the list has more than ${limits.pages} pages`);
    cursor = result.nextCursor;
  }
}

/** Lists the tools of a server. Throws `McpError`; the program is gone either way. */
export async function listMcpTools(
  target: McpTarget,
  { signal, ...given }: Partial<McpLimits> & { signal?: AbortSignal } = {},
): Promise<McpAnswer> {
  const limits = { ...MCP_LIMITS, ...given };
  const stop = new AbortController();
  const seconds = Math.round(limits.timeoutMs / 100) / 10;
  const timer = setTimeout(
    () => stop.abort(new McpError(`no list of tools after ${seconds} s`)),
    limits.timeoutMs,
  );
  const interrupted = () => stop.abort(new McpError("interrupted"));
  if (signal?.aborted) interrupted();
  signal?.addEventListener("abort", interrupted, { once: true });
  let connection: Connection | undefined;
  try {
    stop.signal.throwIfAborted();
    connection =
      "url" in target
        ? overHttp(target, limits, stop.signal)
        : overStdio(target, limits, stop.signal);
    return await ask(connection, limits);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", interrupted);
    await connection?.close();
  }
}

// ---------- a program, one message in a line ----------

/** Ends a program and all it started. */
function killTree(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return Promise.resolve();
  if (process.platform !== "win32") {
    try {
      // It leads a group of its own.
      process.kill(-pid, "SIGKILL");
    } catch {
      // Nobody is left in it.
    }
    return Promise.resolve();
  }
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((done) => {
    const kill = spawn(taskkill, ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    kill.once("error", () => {
      child.kill();
      done();
    });
    kill.once("exit", () => done());
  });
}

const STDERR_KEPT = 2_000;

function overStdio(
  target: Extract<McpTarget, { file: string }>,
  limits: McpLimits,
  signal: AbortSignal,
): Connection {
  const child = spawn(target.file, target.args, {
    cwd: target.cwd,
    env: target.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  const waiting = new Map<number, { done(message: Json): void; fail(error: Error): void }>();
  let over: Error | undefined;
  const fail = (error: Error) => {
    over ??= error;
    for (const { fail } of waiting.values()) fail(over);
    waiting.clear();
  };
  const ended = new Promise<void>((done) => {
    child.once("exit", () => done());
    child.once("error", () => done());
  });
  const send = (message: Json) =>
    void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    stderr = (stderr + text).slice(-STDERR_KEPT);
  });
  child.stdin.on("error", () => {
    // It ended before it read all; `close` says how.
  });
  child.once("error", (error) => fail(new McpError(`it could not be started: ${error.message}`)));
  child.once("close", (code, by) => {
    const lines = stderr.trim().split(/\r?\n/);
    // The last line of a stack trace says nothing; the one with the error does.
    const last = (lines.findLast((text) => /\berror\b|Error:/i.test(text)) ?? lines.at(-1))?.trim();
    fail(
      new McpError(
        `the program ended ${by ? `by ${by}` : `with exit code ${code}`} before it answered${last ? `: ${last}` : ""}`,
      ),
    );
  });

  let read = 0;
  let line: Buffer[] = [];
  const take = (text: string) => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return; // Some print a greeting on stdout.
    }
    if (!isRecord(message)) return;
    const { id, method } = message;
    if (typeof method === "string") {
      // It asks us: we offer nothing.
      if (id !== undefined && id !== null)
        send(
          method === "ping"
            ? { id, result: {} }
            : { id, error: { code: -32601, message: "Method not found" } },
        );
      return;
    }
    const waiter = waiting.get(id as number);
    waiting.delete(id as number);
    waiter?.done(message);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    read += chunk.length;
    if (read > limits.bytes) {
      child.stdout.destroy();
      return fail(new McpError(`it sent more than ${limits.bytes} bytes`));
    }
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      line.push(chunk.subarray(from, at));
      take(Buffer.concat(line).toString("utf8"));
      line = [];
      from = at + 1;
    }
    if (from < chunk.length) line.push(chunk.subarray(from));
  });
  const aborted = () => fail(signal.reason as Error);
  signal.addEventListener("abort", aborted, { once: true });

  let next = 1;
  return {
    request: (method, params) =>
      new Promise<Json>((done, fail) => {
        if (over) return fail(over);
        const id = next++;
        waiting.set(id, { done, fail });
        send({ id, method, params });
      }).then(resultOf),
    notify: async (method) => send({ method }),
    agreed: () => {},
    close: async () => {
      signal.removeEventListener("abort", aborted);
      child.stdin.end();
      if (!signal.aborted) {
        const grace = new AbortController();
        await Promise.race([
          ended,
          new Promise<void>((done) => {
            const timer = setTimeout(done, GRACE_MS);
            grace.signal.addEventListener("abort", () => clearTimeout(timer));
          }),
        ]);
        grace.abort();
      }
      // On Windows the number of an ended program may be somebody else's already.
      if (process.platform !== "win32" || (child.exitCode === null && child.signalCode === null))
        await killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    },
  };
}

// ---------- an address ----------

function overHttp(
  target: Extract<McpTarget, { url: string }>,
  limits: McpLimits,
  signal: AbortSignal,
): Connection {
  let next = 1;
  let read = 0;
  let session: string | undefined;
  let agreed: string | undefined;

  const failure = (error: unknown): Error => {
    if (signal.aborted) return signal.reason as Error;
    if (error instanceof McpError) return error;
    const { cause, message } = error as Error;
    return new McpError(
      `it cannot be reached: ${cause instanceof Error && cause.message ? cause.message : message}`,
    );
  };

  const headers = (method?: string, version?: string): Record<string, string> => ({
    Accept: "application/json, text/event-stream",
    ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
    ...(session ? { "Mcp-Session-Id": session } : {}),
    ...((version ?? agreed) ? { "MCP-Protocol-Version": (version ?? agreed) as string } : {}),
    ...(version && method ? { "Mcp-Method": method } : {}),
  });

  /** A redirect could take the token to another address, so none is followed. */
  const post = (message: Json, method: string, version?: string) =>
    fetch(target.url, {
      method: "POST",
      redirect: "manual",
      signal,
      headers: { ...headers(method, version), "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });

  /** The text as it comes in; the reader decides when it has enough. */
  async function* textOf(response: Response): AsyncGenerator<string> {
    if (!response.body) return;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      read += chunk.byteLength;
      if (read > limits.bytes) throw new McpError(`it sent more than ${limits.bytes} bytes`);
      yield decoder.decode(chunk, { stream: true });
    }
  }

  const parsed = (text: string): Json | undefined => {
    try {
      const value: unknown = JSON.parse(text);
      return isRecord(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };

  /** The answer to a request in a stream of events, which may stay open after it. */
  async function fromEvents(response: Response, id: number): Promise<Json | undefined> {
    let rest = "";
    let data: string[] = [];
    for await (const text of textOf(response)) {
      rest += text;
      const lines = rest.split(/\r\n|\n|\r(?!$)/);
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line === "") {
          const message = parsed(data.join("\n"));
          data = [];
          if (message?.id === id && message.method === undefined) return message;
        }
      }
    }
    return parsed(data.join("\n"));
  }

  async function request(method: string, params: Json, version?: string): Promise<Json> {
    const id = next++;
    const response = await post({ id, method, params }, method, version);
    session = response.headers.get("mcp-session-id") ?? session;
    const { status } = response;
    const events = response.headers.get("content-type")?.includes("text/event-stream");
    let message: Json | undefined;
    if (events && response.ok) message = await fromEvents(response, id);
    else {
      let text = "";
      for await (const part of textOf(response)) text += part;
      message = parsed(text);
    }
    if (status === 401 || status === 403)
      throw new McpError(`it asks for a login (HTTP ${status})`);
    if (message && (isRecord(message.error) || response.ok)) return resultOf(message);
    if (status >= 300 && status < 400)
      throw new McpError(`it redirects to another address (HTTP ${status})`);
    // The answer of a server that knows no handshake may be a plain 400.
    if (status === 400) throw new Refused(status, "HTTP 400");
    throw new McpError(
      response.ok ? "it sent no answer of the protocol" : `it answered with HTTP ${status}`,
    );
  }

  return {
    request: (method, params, version) =>
      request(method, params, version).catch((error) => {
        throw failure(error);
      }),
    notify: async (method) => {
      try {
        await (await post({ method }, method)).body?.cancel();
      } catch (error) {
        throw failure(error);
      }
    },
    agreed: (version) => {
      agreed = version;
    },
    close: async () => {
      if (!session) return;
      // A courtesy: the server may forget the session now.
      await fetch(target.url, {
        method: "DELETE",
        redirect: "manual",
        headers: headers(),
        signal: AbortSignal.timeout(GRACE_MS),
      })
        .then((response) => response.body?.cancel())
        .catch(() => {});
    },
  };
}
