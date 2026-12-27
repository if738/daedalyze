import { join } from "node:path";
import {
  asObject,
  asString,
  type HarnessAdapter,
  type HeadlessCli,
  type HeadlessExit,
  type HeadlessInvocation,
  type Json,
  type RepoRef,
  type RunOutcome,
  type RunRequest,
  readConfig,
  type SandboxInfo,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { versionOf } from "./common.ts";
import { DATA_DIR } from "./database.ts";
import { importTrace, runDetails, traceSources } from "./trace.ts";

/**
 * `opencode run` in a sandbox (checked with 2.6.7 and a stand-in for the model).
 *
 * What the run needs comes in `OPENCODE_CONFIG_CONTENT`, which is stronger than
 * any file of the repository: mocks take the place of MCP servers of the same
 * name, every other server is off, and a list of tools becomes permission
 * rules. Rules of an agent come after those of the config and stay stronger.
 *
 * Plugins of the repository run, as they are its hooks; those from npm do not,
 * since no registry is open.
 */

/** Version the sandbox image installs; verified against this adapter. */
export const OPENCODE_VERSION = "2.6.7";

/** Providers a run can use: the variable with the key and the host. */
const PROVIDERS: Readonly<Record<string, { key: string; host: string }>> = {
  anthropic: { key: "ANTHROPIC_API_KEY", host: "api.anthropic.com" },
  openai: { key: "OPENAI_API_KEY", host: "api.openai.com" },
  google: {
    key: "GOOGLE_GENERATIVE_AI_API_KEY",
    host: "generativelanguage.googleapis.com",
  },
  openrouter: { key: "OPENROUTER_API_KEY", host: "openrouter.ai" },
  opencode: { key: "OPENCODE_API_KEY", host: "opencode.ai" },
};

/** What a run may do beside the tools of a list: it changes nothing. */
const HARMLESS = ["read", "glob", "grep", "skill", "todowrite", "subagent"];

/** `shell(npm test *)` as a rule; `Bash(npm test:*)` of Claude Code means the same. */
function ruleOf(entry: string, effect: "allow" | "deny"): Json[] {
  const [, name = entry, given] = /^([^(]+)\((.*)\)$/s.exec(entry.trim()) ?? [];
  const lower = name.trim().toLowerCase();
  const own: Record<string, string> = {
    bash: "shell",
    powershell: "shell",
    task: "subagent",
    agent: "subagent",
    write: "edit",
    patch: "edit",
    apply_patch: "edit",
    multiedit: "edit",
  };
  const [, server, tool] = /^mcp__(.+?)(?:__(.+))?$/.exec(name.trim()) ?? [];
  const action = server
    ? `${server.replace(/[^\w-]/g, "_")}_${tool?.replace(/[^\w*-]/g, "_") ?? "*"}`
    : (own[lower] ?? lower);
  const resource = given === undefined || given === "" ? "*" : given.replace(/:\*$/, " *");
  return [{ action, resource, effect }];
}

function permissionsOf({ allowedTools, disallowedTools }: RunRequest): Json[] {
  return [
    ...(allowedTools.length > 0
      ? [
          { action: "*", resource: "*", effect: "deny" },
          ...HARMLESS.map((action) => ({ action, resource: "*", effect: "allow" })),
          ...allowedTools.flatMap((entry) => ruleOf(entry, "allow")),
        ]
      : []),
    ...disallowedTools.flatMap((entry) => ruleOf(entry, "deny")),
  ];
}

/** Servers of the working copy, with how the model is given their tools. */
async function serversIn(
  parse: HarnessAdapter["parse"],
  root: string,
): Promise<Map<string, unknown>> {
  const { nodes } = await parse({ root });
  return new Map(
    nodes.flatMap((n) => (n.kind === "mcpServer" ? [[n.name, asObject(n.raw)?.codemode]] : [])),
  );
}

export interface RunSettings {
  /** The model of the config files, `provider/model`. */
  model?: string;
}

async function invocation(
  request: RunRequest,
  sandbox: SandboxInfo,
  parse: HarnessAdapter["parse"],
  settings: (repo: RepoRef) => Promise<RunSettings>,
): Promise<HeadlessInvocation> {
  const repo = { root: request.workdir };
  if (versionOf(await readConfig(request.workdir)) === 1)
    throw new Error(
      `runs use OpenCode ${OPENCODE_VERSION}, and .daedalyze/config.yaml says versions: { opencode: 1 }: the result would be that of another harness`,
    );
  const known = await serversIn(parse, request.workdir);
  const mocked = new Set(sandbox.mcp.map(({ name }) => name));
  const servers = {
    // Each entry is whole: OpenCode 2 takes one server from one file.
    ...Object.fromEntries(
      [...known.keys()]
        .filter((name) => !mocked.has(name))
        .map((name) => [name, { type: "local", command: ["false"], disabled: true }]),
    ),
    ...Object.fromEntries(
      sandbox.mcp.map(({ name, command, args }) => {
        const codemode = known.get(name);
        return [
          name,
          {
            type: "local",
            command: [command, ...args],
            ...(typeof codemode === "boolean" ? { codemode } : {}),
          },
        ];
      }),
    ),
  };
  const model = request.model ?? (await settings(repo)).model;
  const provider = model?.split("/")[0] ?? "";
  if (model && !PROVIDERS[provider])
    throw new Error(
      `the sandbox has no way to the provider of ${model}: runs work with ${Object.keys(PROVIDERS).join(", ")}`,
    );
  // The other keys stay out when it is known which one counts.
  const used = Object.entries(PROVIDERS).filter(([id]) => !model || id === provider);
  const permissions = permissionsOf(request);
  return {
    argv: [
      "opencode",
      "run",
      "--standalone",
      "--format=json",
      // Without a list the container is the boundary; with one, what would ask is refused.
      ...(request.allowedTools.length > 0 ? [] : ["--auto"]),
      ...(request.model ? [`--model=${request.model}`] : []),
      "--",
      request.prompt,
    ],
    env: {
      ...request.env,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        share: "disabled",
        mcp: { servers },
        ...(permissions.length > 0 ? { permissions } : {}),
      }),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      // The list of models it came with has the prices.
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      // Else a prompt may go to a free model nobody chose.
      OPENCODE_DISABLE_FREE_MODELS: "1",
    },
    secrets: Object.fromEntries(used.map(([, { key }]) => [key, [key]])),
    homeFiles: {},
    egress: used.map(([, { host }]) => host),
  };
}

/** The last answer and the last error of the output. */
function resultOf(stdout: string): { reply?: string; error?: string } {
  let reply: string | undefined;
  let error: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const entry = asObject(JSON.parse(line));
      if (entry?.type === "text") reply = asString(asObject(entry.part)?.text) ?? reply;
      if (entry?.type === "error")
        error = asString(asObject(entry.error)?.message) ?? asString(entry.message) ?? "failed";
    } catch {
      // A partial line at a kill.
    }
  }
  return {
    ...(reply === undefined ? {} : { reply }),
    ...(error === undefined ? {} : { error }),
  };
}

async function collect(exit: HeadlessExit, request: RunRequest): Promise<RunOutcome> {
  const { reply, error: said } = resultOf(exit.stdout);
  const from = join(exit.home, DATA_DIR);
  // The home was empty: its only session is that of the run.
  const [source] = await traceSources(
    { root: exit.workdir, homeDir: exit.home },
    Object.keys(request.mcpMocks ?? {}),
    { from },
  );
  const events: TraceEvent[] = [];
  if (source)
    for await (const e of importTrace(source))
      events.push(e.type === "session.start" ? { ...e, from: "run" } : e);
  const details = source && (await runDetails(source));
  const status: RunOutcome["status"] = exit.timedOut
    ? "timeout"
    : exit.exitCode === 0 && said === undefined
      ? "completed"
      : "error";
  const error =
    status === "error"
      ? (said ?? (exit.stderr.trim().split("\n").at(-1) || `exit code ${exit.exitCode}`))
      : undefined;
  return {
    status,
    events,
    transcript: exit.stdout,
    workdir: exit.sandboxWorkdir,
    ...(details ? { toolInputs: details.toolInputs } : {}),
    // Nothing means that OpenCode knows no price of the model.
    ...(details && details.costUsd > 0 ? { costUsd: details.costUsd } : {}),
    ...(reply !== undefined && status !== "error" ? { lastMessage: reply } : {}),
    ...(error ? { error: error.slice(0, 500) } : {}),
  };
}

export const headlessOf = (
  parse: HarnessAdapter["parse"],
  settings: (repo: RepoRef) => Promise<RunSettings>,
): HeadlessCli => ({
  install: { npm: "@opencode/cli", version: OPENCODE_VERSION },
  credentials: Object.values(PROVIDERS).map(({ key }) => key),
  credentialsHelp:
    "Set the API key of the provider your model is from, such as ANTHROPIC_API_KEY for anthropic/claude-sonnet-5-6. A login of OpenCode is not used.",
  supports: { maxTurns: false, maxCost: false, toolLists: true, reportsCost: true },
  invocation: (request, sandbox) => invocation(request, sandbox, parse, settings),
  collect,
});
