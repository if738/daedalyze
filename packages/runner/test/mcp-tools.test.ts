import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { listMcpTools, type McpTarget } from "../src/index.ts";

const dir = mkdtempSync(join(tmpdir(), "dz-mcp-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));

const SERVER = join(import.meta.dirname, "mcp-server.mjs");
let n = 0;
function program(mode: string): { target: McpTarget; log(): string[] } {
  const file = join(dir, `${n++}.log`);
  return {
    target: { file: process.execPath, args: [SERVER, mode, file], cwd: dir, env: process.env },
    log: () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []),
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // In a container whose first process collects no children, one that ended stays as a zombie.
  if (process.platform !== "linux") return true;
  try {
    return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};
const pidIn = (log: string[], what: string) =>
  Number(log.find((line) => line.startsWith(what))?.split(" ")[1]);
const names = async (target: McpTarget) => (await listMcpTools(target)).tools.map((t) => t.name);

describe("a server that is a program", { timeout: 20_000 }, () => {
  it("tells its tools and instructions, and no tool is called", async () => {
    const { target, log } = program("plain");
    const answer = await listMcpTools(target);
    expect(answer.instructions).toBe("Ask for one before two.");
    expect(answer.tools[0]).toEqual({
      name: "one",
      description: "Does one",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
    });
    expect(log().slice(1)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(alive(pidIn(log(), "start"))).toBe(false);
  });

  it("gives its list in pages", async () => {
    expect(await names(program("paged").target)).toEqual(["one", "two", "three"]);
  });

  it("is given up when the pages do not end", async () => {
    await expect(listMcpTools(program("endless").target, { pages: 5 })).rejects.toThrow(
      "the list has more than 5 pages",
    );
  });

  it("may print other lines and ask something itself", async () => {
    const { target, log } = program("chatty");
    expect(await names(target)).toEqual(["one", "two"]);
    expect(log().filter((line) => line === "answer")).toHaveLength(2);
  });

  it("may have no tools", async () => {
    const { target, log } = program("prompts");
    expect(await listMcpTools(target)).toEqual({ tools: [] });
    expect(log()).not.toContain("tools/list");
  });

  it("may know no handshake", async () => {
    const { target, log } = program("stateless");
    expect(await listMcpTools(target)).toMatchObject({
      tools: [{ name: "one" }],
      instructions: "Ask for one before two.",
    });
    expect(log().slice(1)).toEqual(["initialize", "server/discover", "tools/list"]);
    expect(await names(program("newer").target)).toEqual(["one"]);
  });

  it("says why it refuses", async () => {
    await expect(listMcpTools(program("refuses").target)).rejects.toThrow(
      "the server answered with an error: log in first",
    );
  });

  it("is stopped when it does not answer", async () => {
    const { target, log } = program("silent");
    await expect(listMcpTools(target, { timeoutMs: 1_500 })).rejects.toThrow(
      "no list of tools after 1.5 s",
    );
    await expect.poll(() => alive(pidIn(log(), "start"))).toBe(false);
  });

  it("is stopped with what it started", async () => {
    const { target, log } = program("stubborn");
    expect(await names(target)).toEqual(["one", "two"]);
    await expect.poll(() => alive(pidIn(log(), "start"))).toBe(false);
    await expect.poll(() => alive(pidIn(log(), "child"))).toBe(false);
  });

  it("is stopped when the user interrupts", async () => {
    const stop = new AbortController();
    const listed = listMcpTools(program("silent").target, { signal: stop.signal });
    stop.abort();
    await expect(listed).rejects.toThrow("interrupted");
  });

  it("may crash", async () => {
    await expect(listMcpTools(program("crash").target)).rejects.toThrow(
      "the program ended with exit code 3 before it answered: no token given",
    );
  });

  it("may not send without end", async () => {
    await expect(listMcpTools(program("flood").target, { bytes: 1_000_000 })).rejects.toThrow(
      "it sent more than 1000000 bytes",
    );
  });

  it("may not be there", async () => {
    const target = { file: join(dir, "nothing"), args: [], cwd: dir, env: {} };
    await expect(listMcpTools(target)).rejects.toThrow("it could not be started");
  });
});

// ---------- an address ----------

interface Got {
  verb: string;
  headers: IncomingMessage["headers"];
  message: { id?: number; method?: string; params?: { cursor?: string } };
}
const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function address(
  answer: (got: Got, res: ServerResponse) => void,
): Promise<{ url: string; got: Got[] }> {
  const got: Got[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const one = {
      verb: req.method ?? "",
      headers: req.headers,
      message: body ? JSON.parse(body) : {},
    };
    got.push(one);
    answer(one, res);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, got };
}
const reply = (res: ServerResponse, status: number, body?: unknown, headers = {}) =>
  res
    .writeHead(status, { "Content-Type": "application/json", ...headers })
    .end(body === undefined ? undefined : JSON.stringify(body));

describe("a server at an address", () => {
  it("answers with JSON or with events, in a session that is ended", async () => {
    const { url, got } = await address(({ verb, message: { id, method } }, res) => {
      if (verb === "DELETE" || id === undefined) return reply(res, 202);
      if (method === "initialize")
        return reply(
          res,
          200,
          { id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } },
          { "Mcp-Session-Id": "s1" },
        );
      const result = JSON.stringify({ id, result: { tools: [{ name: "far" }] } });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // The stream stays open; an answer may be split between two chunks.
      res.write(
        `: hello\n\ndata: {"method":"notifications/message"}\n\ndata: ${result.slice(0, 9)}`,
      );
      setTimeout(() => res.write(`${result.slice(9)}\r\n\r\n`), 20);
    });
    expect(await listMcpTools({ url, token: "abc" })).toEqual({ tools: [{ name: "far" }] });
    expect(got.map(({ verb, message }) => message.method ?? verb)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "DELETE",
    ]);
    expect(got[2]?.headers).toMatchObject({
      authorization: "Bearer abc",
      "mcp-session-id": "s1",
      "mcp-protocol-version": "2025-06-18",
    });
  });

  it("may know no handshake", async () => {
    const { url, got } = await address(({ headers, message: { id, method } }, res) => {
      if (headers["mcp-protocol-version"] !== "2026-07-28") return reply(res, 400);
      if (method === "server/discover")
        return reply(res, 200, { id, result: { capabilities: { tools: {} } } });
      reply(res, 200, { id, result: { tools: [{ name: "far" }] } });
    });
    expect(await names({ url })).toEqual(["far"]);
    expect(got.at(-1)?.headers["mcp-method"]).toBe("tools/list");
  });

  it("asks for a login, sends elsewhere, or is not there", async () => {
    const login = await address((_, res) => reply(res, 401));
    await expect(listMcpTools({ url: login.url })).rejects.toThrow(
      "it asks for a login (HTTP 401)",
    );
    const moved = await address((_, res) => reply(res, 307, undefined, { Location: login.url }));
    await expect(listMcpTools({ url: moved.url, token: "abc" })).rejects.toThrow(
      "it redirects to another address (HTTP 307)",
    );
    expect(login.got).toHaveLength(1);
    const gone = await address(() => {});
    servers.pop()?.close();
    await expect(listMcpTools({ url: gone.url })).rejects.toThrow("it cannot be reached");
  });

  it("is given up when it does not answer", async () => {
    const { url } = await address(() => {});
    await expect(listMcpTools({ url }, { timeoutMs: 300 })).rejects.toThrow(
      "no list of tools after 0.3 s",
    );
  });
});
