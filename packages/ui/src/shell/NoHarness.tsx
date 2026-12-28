/**
 * Nothing to analyse: no adapter recognised the repository. Says what was
 * looked for and gives the smallest file to start with.
 */
import { starterText } from "@daedalyze/server/starter";
import { useReload, useRpc } from "../api.ts";
import { copyLabel, useClipboard } from "../copy.ts";
import { Button, EmptyState, PageHeader } from "../ui/index.ts";
import { useQueueRows } from "./data.ts";
import { fixesOf, useFix } from "./fixState.ts";
import { useNew } from "./newState.ts";
import { UsedVendors } from "./UsedVendors.tsx";

const FIRST = { kind: "instruction", name: "CLAUDE.md" } as const;
const STARTER = starterText(FIRST);
const UNDECLARED = "sources/undeclared-directory";
const PLUGINS = "sources/unread-plugins";
/** Directories listed; the others are counted. */
const SHOWN = 10;

/** No adapter found a harness; false until the server has answered. */
export function useNoHarness(): boolean {
  const init = useRpc("initialize");
  return init.data !== undefined && init.data.vendors.length === 0;
}

/** Directories that look like a harness of the user's own: one press away from being read. */
function Found() {
  const { all } = useQueueRows();
  const found = all.filter((r) => r.findings.some((f) => f.code === UNDECLARED));
  return found.map((row) => (
    <EmptyState
      key={row.id}
      icon="document"
      title="There is a harness of your own here"
      hint={`${row.detail}. One entry in the config changes that; you see it before it is written.`}
      actions={
        fixesOf(row).length > 0 && (
          <Button onClick={() => useFix.getState().open(row)}>Add it…</Button>
        )
      }
    />
  ));
}

/** What is in the repository all the same: setups for other launch directories, and plugins for others. */
function Elsewhere() {
  const nested = useRpc("initialize").data?.nested ?? [];
  const { all } = useQueueRows();
  const plugins = all.flatMap((row) => row.findings.filter((f) => f.code === PLUGINS));
  const [first] = nested;
  return (
    <>
      {first && (
        <EmptyState
          icon="document"
          title="There is a setup in another directory"
          hint={
            <>
              Open one of these directories, or start with{" "}
              <code>dz ui --launch {/\s/.test(first.dir) ? `"${first.dir}"` : first.dir}</code>.
              What a tool loads depends on the directory it is started in.
              <ul>
                {nested.slice(0, SHOWN).map(({ dir }) => (
                  <li key={dir}>
                    <code>{dir}</code>
                  </li>
                ))}
                {nested.length > SHOWN && <li>and {nested.length - SHOWN} more</li>}
              </ul>
            </>
          }
        />
      )}
      {plugins.map((f) => (
        <EmptyState
          key={f.message}
          icon="document"
          title="There are plugins here"
          hint={`${f.message}. ${f.recommendation ?? ""}`}
        />
      ))}
    </>
  );
}

/** The form for a harness of the user's own, first of all where its parts are already in sight. */
function Custom({ dirs }: { dirs: readonly string[] }) {
  const named = dirs.slice(0, SHOWN).map((dir) => `${dir}/`);
  const more = dirs.length > SHOWN ? ` and ${dirs.length - SHOWN} more` : "";
  return (
    <EmptyState
      icon="document"
      title={
        dirs.length > 0
          ? "There is a harness of your own here"
          : "Do you have a harness in a layout of your own?"
      }
      hint={
        dirs.length > 0
          ? `By their names ${named.join(", ")}${more} may be parts of it. Daedalyze looks into them and writes the config; you see it before it is written.`
          : "Prompts, rules, skills, commands or MCP servers in directories that no tool knows, such as core/ and mcp/. Name them, and Daedalyze writes the config."
      }
      actions={
        <Button
          kind={dirs.length > 0 ? "primary" : "secondary"}
          onClick={() => useNew.getState().open({ kind: "source" })}
        >
          Configure custom harness…
        </Button>
      }
    />
  );
}

export function NoHarness() {
  const init = useRpc("initialize");
  const likely = useRpc("describe/directories").data?.likely ?? [];
  const reload = useReload();
  const { copied, copy } = useClipboard();
  return (
    <div className="dz-page">
      <div className="dz-stage dz-start">
        <PageHeader
          eyebrow={init.data?.root}
          title="No agent setup here yet"
          meta="Daedalyze shows what coding agents load in a repository. It found nothing to show in this one."
        />
        <UsedVendors />
        {likely.length > 0 ? <Custom dirs={likely.map(({ dir }) => dir)} /> : <Found />}
        <Elsewhere />
        <EmptyState
          icon="instruction"
          title="Start with one instruction file"
          hint={
            <>
              Create <code>CLAUDE.md</code> for Claude Code or <code>AGENTS.md</code> for Codex
              here, or save this under one of these names at the root of the repository and reload.
              <pre className="dz-start-code">{STARTER}</pre>
            </>
          }
          actions={
            <>
              <Button onClick={() => useNew.getState().open(FIRST)}>Create it here</Button>
              <Button kind="secondary" onClick={() => useNew.getState().open({ kind: "workflow" })}>
                Start with a workflow
              </Button>
              {copy && (
                <Button kind="secondary" onClick={() => copy(STARTER)}>
                  {copyLabel(copied, "Copy the example")}
                </Button>
              )}
              <Button
                kind="secondary"
                disabled={reload.isPending}
                onClick={() => reload.mutate(undefined)}
              >
                Reload
              </Button>
            </>
          }
        />
        {likely.length === 0 && <Custom dirs={[]} />}
        <h2 className="dz-start-h">Where it looked</h2>
        <ul className="dz-start-list">
          <li>
            Claude Code: <code>CLAUDE.md</code>, <code>.claude/</code>, <code>.mcp.json</code>
          </li>
          <li>
            Codex: <code>AGENTS.md</code>, <code>.codex/</code>, <code>.agents/skills</code>
          </li>
          <li>
            Copilot CLI and Cursor: their files in <code>.github/</code> and <code>.cursor/</code>
          </li>
          <li>
            OpenCode: <code>opencode.json</code>, <code>.opencode/</code>
          </li>
          <li>
            Any other layout: the sources in <code>.daedalyze/config.yaml</code>.{" "}
            <button
              type="button"
              className="dz-link dz-textbtn"
              onClick={() => useNew.getState().open({ kind: "source" })}
            >
              Configure custom harness
            </button>
          </li>
        </ul>
        <p className="dz-start-note">
          Is the setup in another directory? Open that one. To look around first, see the{" "}
          <a
            className="dz-link"
            href="https://naruhin.github.io/daedalyze/demo/"
            target="_blank"
            rel="noreferrer"
          >
            demo in the browser
          </a>
          .
        </p>
      </div>
    </div>
  );
}
