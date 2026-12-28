import {
  type Base,
  type Detection,
  type HarnessAdapter,
  homePlace,
  isOutsideRepo,
  join,
  type LayerSet,
  launchDirOf,
  launchPathOf,
  managedPlace,
  type OnUnread,
  type RepoRef,
  readConfig,
  repoPlace,
  type SourceDiagnostic,
  sortIR,
  unreadLink,
} from "@daedalyze/adapter-kit";
import { type Edge, type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { agentsOf, BUILT_IN, handsOn, noteDenied } from "./agents.ts";
import { commandsOf } from "./commands.ts";
import { VENDOR, type Version, versionOf } from "./common.ts";
import { configOf, DIR, dirsOf, FILES, GLOBAL_DIR, upwards } from "./config.ts";
import { resolveContext } from "./context.ts";
import { DATA_DIR } from "./database.ts";
import { forbiddenGrants, sessionDefaults } from "./grants.ts";
import { headlessOf } from "./headless.ts";
import { instructionsOf } from "./instructions.ts";
import { followTrace, liveSessions } from "./live.ts";
import { otherRuns } from "./other-runs.ts";
import { ownParts } from "./own-parts.ts";
import { pluginsOf } from "./plugins.ts";
import { asRun, runs } from "./runs.ts";
import { serversOf } from "./servers.ts";
import { SHARED_DIRS, skillBases, skillsOf } from "./skills.ts";
import { importTrace, minePrompts, traceSources } from "./trace.ts";
import { instructionFile, write } from "./write.ts";

export { resolveContext } from "./context.ts";

const DEFAULT_LAYERS: LayerSet = ["project", "local"];

/**
 * OpenCode adapter, for both versions in use: `opencode-ai` (1) and
 * `@opencode/cli` (2). They read the same files and load them in different ways;
 * which one counts is said by `versions.opencode` of `.daedalyze/config.yaml`,
 * without it the second.
 *
 * How they load files follows the code of 1.19.6 and 2.6.7, and was compared with
 * requests recorded from both, see `test/reality`.
 */
export const adapter: HarnessAdapter = {
  id: VENDOR,
  upstream: ">=1.19.6",
  kinds: ["instruction", "rule", "skill", "agent", "command", "hook", "mcpServer", "plugin"],
  notInFiles:
    "Settings your organization keeps with your OpenCode account, instructions and skills given by an address, and what plugins add from code or a package are not in these files, so they are not counted here.",
  capabilities: {
    instructionLoad: "computed",
    hooks: "code",
    traceImport: true,
    headlessRun: true,
    mcpMock: true,
    write: true,
  },
  detect,
  parse,
  diagnose,
  harnessFiles: {
    upward: [...FILES, `${DIR}/**`, ...SHARED_DIRS.map((dir) => `${dir}/**`)],
    anywhere: ["**/AGENTS.md", "**/CLAUDE.md", "**/CONTEXT.md"],
  },
  homeVariable: [
    { name: "OPENCODE_CONFIG_DIR", directory: ".config/opencode" },
    { name: "XDG_CONFIG_HOME", below: "opencode", directory: ".config/opencode" },
    { name: "XDG_DATA_HOME", below: "opencode", directory: DATA_DIR },
  ],
  managedDir,
  resolveContext,
  forbiddenGrants: async (ir, repo, layers, denied) =>
    forbiddenGrants(ir, (await settingsOf(repo, layers)).docs, denied),
  sessionDefaults: async (repo, layers) => sessionDefaults((await settingsOf(repo, layers)).docs),
  otherRuns: async (ir, repo) => {
    const config = await settingsOf(repo, DEFAULT_LAYERS);
    return otherRuns(ir, config.docs, dirsOf(config));
  },
  traceSources: async (repo, options) => traceSources(repo, await serverNames(repo), options),
  traceVersion: 1,
  traceGaps: { hooks: [{ missing: "all" }], waits: true },
  importTrace,
  minePrompts,
  liveSessions: (repo) => liveSessions(repo, () => serverNames(repo)),
  followTrace,
  headless: headlessOf(parse, async (repo) => {
    const { settings } = sessionDefaults((await settingsOf(repo, DEFAULT_LAYERS)).docs);
    const model = settings.find(({ name }) => name === "model")?.value;
    return model ? { model } : {};
  }),
  cli: { command: "opencode" },
  handsOn,
  ownParts,
  write,
  instructionFile,
  runs,
  asRun,
  readTools: ["read", "glob", "grep"],
  builtins: {
    // Version 1 says bash, task, write and apply_patch where version 2 says
    // shell, subagent, write and patch.
    tools: [
      { name: "shell", shell: true, about: "runs a shell command" },
      { name: "bash", shell: true, about: "runs a shell command (version 1)" },
      { name: "read", about: "reads a file or a directory" },
      { name: "write", about: "creates or overwrites a file" },
      { name: "edit", about: "replaces text in a file" },
      { name: "patch", about: "changes several files at once" },
      { name: "apply_patch", about: "changes several files at once (version 1)" },
      { name: "glob", about: "finds files by a pattern" },
      { name: "grep", about: "searches file contents" },
      { name: "skill", about: "loads a skill" },
      { name: "subagent", about: "starts a subagent" },
      { name: "task", about: "starts a subagent (version 1)" },
      { name: "todowrite", about: "keeps the list of tasks" },
      { name: "webfetch", about: "reads a web page" },
      { name: "websearch", about: "searches the web" },
      { name: "question", about: "asks the user" },
      { name: "execute", about: "calls tools of MCP servers from a script" },
    ],
    toolUse: {
      edits: ["write", "edit", "patch", "apply_patch"],
      commands: ["shell", "bash"],
    },
    agents: Object.keys(BUILT_IN),
    skills: ["opencode", "report", "customize-opencode", "init", "review"],
  },
};

function managedDir(platform: NodeJS.Platform): string {
  if (platform === "win32") return "C:\\ProgramData\\opencode";
  return platform === "darwin" ? "/Library/Application Support/opencode" : "/etc/opencode";
}

const OWN_DIRS = [
  "agent",
  "agents",
  "command",
  "commands",
  "mode",
  "modes",
  "skill",
  "skills",
  "plugin",
  "plugins",
  // Tools of one's own, which version 1 runs.
  "tool",
  "tools",
];
const OWN_FILES = [...FILES, ...FILES.map((name) => `${DIR}/${name}`)];

/** What a person has set up for all repositories: it loads in this one too. */
async function globalFiles(repo: RepoRef): Promise<string[]> {
  const place = homePlace(repo);
  const found: string[] = [];
  const files = [
    ...["config.json", "AGENTS.md", ...FILES].map((name) => `${GLOBAL_DIR}/${name}`),
    ...FILES.map((name) => `${DIR}/${name}`),
  ];
  for (const file of files) if ((await place.read(file)) !== null) found.push(place.show(file));
  for (const dir of [GLOBAL_DIR, DIR].flatMap((at) => OWN_DIRS.map((name) => `${at}/${name}`)))
    if ((await place.list(dir)).length > 0) found.push(place.show(dir));
  return found;
}

async function detect(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<Detection | null> {
  const place = repoPlace(repo);
  const present = async (files: readonly string[], dirs: readonly string[]) => {
    const found: string[] = [];
    for (const at of launchPathOf(launchDirOf(repo))) {
      for (const file of files)
        if ((await place.read(join(at, file))) !== null) found.push(join(at, file));
      for (const dir of dirs)
        if ((await place.list(join(at, dir))).length > 0) found.push(join(at, dir));
    }
    return found;
  };
  const own = await present(
    OWN_FILES,
    OWN_DIRS.map((name) => `${DIR}/${name}`),
  );
  if (own.length > 0) return { vendor: VENDOR, files: own };
  const others = await present(["AGENTS.md", "CLAUDE.md"], SHARED_DIRS);
  const global = layers.includes("user") ? await globalFiles(repo) : [];
  // Its user has it, but the repository is not set up for it.
  if (global.length > 0) return { vendor: VENDOR, files: [...global, ...others], borrowed: true };
  return others.length > 0 ? { vendor: VENDOR, files: others, borrowed: true, apart: true } : null;
}

interface Found {
  version: Version;
  nodes: IRNode[];
  edges: Edge[];
  diagnostics: SourceDiagnostic[];
}

const placesOf = (repo: RepoRef, layers: LayerSet) => ({
  repo: layers.includes("project") ? repoPlace(repo) : null,
  home: layers.includes("user") ? homePlace(repo) : null,
  managed: layers.includes("managed") ? managedPlace(repo, VENDOR) : null,
});

const settingsOf = async (repo: RepoRef, layers: LayerSet) =>
  configOf(
    placesOf(repo, layers),
    repo.root,
    launchDirOf(repo),
    versionOf(await readConfig(repo.root)),
  );

/** Names of the servers a session may have had: its log has only those of their tools. */
async function serverNames(repo: RepoRef): Promise<string[]> {
  const { docs } = await settingsOf(repo, ["managed", "user", "project", "local"]);
  const { nodes } = await serversOf(docs, versionOf(await readConfig(repo.root)));
  return [...new Set(nodes.map(({ name }) => name))];
}

async function collect(repo: RepoRef, layers: LayerSet): Promise<Found> {
  const settings = await readConfig(repo.root);
  const version = versionOf(settings);
  const launch = launchDirOf(repo);
  const own = repoPlace(repo);
  const places = placesOf(repo, layers);
  const { home } = places;
  const diagnostics: SourceDiagnostic[] = [];
  const lost: OnUnread = (path, target) => diagnostics.push(unreadLink(VENDOR, path, target));

  const config = await configOf(places, repo.root, launch, version);
  for (const { file } of config.broken)
    if (!isOutsideRepo(file))
      diagnostics.push({
        code: "invalid-metadata",
        level: "error",
        vendor: VENDOR,
        message: `${file} is not valid JSON: ${version === 1 ? "OpenCode 1 does not start with it" : "OpenCode 2 leaves the whole file out"}`,
        recommendation: "Fix the file; comments and trailing commas are allowed.",
        source: { file, range: [1, 1] },
      });

  const up: Base[] = upwards(places, repo.root, launch, version);
  const { bases, diagnostics: ofBases } = skillBases(
    places,
    up,
    dirsOf(config),
    config.docs,
    launch,
    version,
  );
  const everywhere = { repo: own, home };
  const agents = await agentsOf(config, version, everywhere, lost);
  const parts: { nodes: IRNode[]; edges: Edge[]; diagnostics?: SourceDiagnostic[] }[] = [
    await instructionsOf(places, up, config.docs, launch, { version, rules: settings.rules }),
    await skillsOf(bases, version, lost),
    agents,
    await commandsOf(config, version, lost),
    await serversOf(config.docs, version),
    await pluginsOf(config, version, everywhere),
  ];
  const nodes = parts.flatMap((part) => part.nodes);
  noteDenied(nodes, agents.rules);
  diagnostics.push(...ofBases, ...parts.flatMap((part) => part.diagnostics ?? []));
  if (version === 1) diagnostics.push(...newPermissions(config.docs));
  return { version, nodes, edges: parts.flatMap((part) => part.edges), diagnostics };
}

/** `permissions` is of version 2; version 1 refuses to start with it. */
const newPermissions = (docs: Awaited<ReturnType<typeof configOf>>["docs"]): SourceDiagnostic[] =>
  docs.flatMap(({ data, source }): SourceDiagnostic[] =>
    data.permissions === undefined || isOutsideRepo(source.file)
      ? []
      : [
          {
            code: "invalid-metadata",
            level: "error",
            vendor: VENDOR,
            message: `${source.file} has permissions in the form of OpenCode 2, and OpenCode 1 does not start with it`,
            recommendation: "Write the rules as permission, or use OpenCode 2.",
            source: { file: source.file, range: [1, 1] },
          },
        ],
  );

async function parse(repo: RepoRef, layers: LayerSet = DEFAULT_LAYERS): Promise<HarnessIR> {
  const { nodes, edges } = await collect(repo, layers);
  return sortIR({ schemaVersion: IR_SCHEMA_VERSION, vendors: [VENDOR], nodes, edges });
}

/** Why OpenCode leaves out a component, or treats it as its author may not expect, and what helps. */
function noteOn(
  node: IRNode,
  version: Version,
): Pick<SourceDiagnostic, "level" | "message" | "recommendation"> | null {
  const what = `${node.kind} ${node.name}`;
  if (node.ext?.notLoaded === "no-metadata") {
    const stops = version === 1 && node.kind !== "skill";
    return {
      ...(stops ? { level: "error" as const } : {}),
      message: stops
        ? `OpenCode 1 does not start because of ${what}: a value in its header has the wrong type, or the header is not valid YAML`
        : `OpenCode does not load ${what}: its header is not valid YAML or a value in it has the wrong type`,
      recommendation:
        node.kind === "agent"
          ? "Fix the header. tools takes a map such as { bash: false }, not a list of names."
          : version === 1 && node.kind === "skill"
            ? "Give it a header with name and description, both plain text."
            : "Fix the header; put a text with a colon in quotes.",
    };
  }
  if (node.ext?.notLoaded === "other-version")
    return {
      level: "info",
      message: `${what} is written for OpenCode ${version === 1 ? 2 : 1} and does nothing in version ${version}`,
      recommendation: `Set versions: { opencode: ${version === 1 ? 2 : 1} } in .daedalyze/config.yaml if that is the version in use here.`,
    };
  if (node.kind === "agent" && version === 2 && node.ext?.modeByDefault && !node.ext.main)
    return {
      level: "info",
      message: `${what} has no mode, so in OpenCode 2 only a person can choose it; the model is not offered it as a subagent`,
      recommendation: "Add mode: subagent, or mode: all, if the model is to start it.",
    };
  return null;
}

async function diagnose(
  repo: RepoRef,
  layers: LayerSet = DEFAULT_LAYERS,
): Promise<SourceDiagnostic[]> {
  const { nodes, diagnostics, version } = await collect(repo, layers);
  for (const node of nodes) {
    const note = isOutsideRepo(node.source.file) ? null : noteOn(node, version);
    if (note)
      diagnostics.push({
        code: "invalid-metadata",
        vendor: VENDOR,
        nodeId: node.id,
        source: node.source,
        ...note,
      });
  }
  return diagnostics;
}

export default adapter;
