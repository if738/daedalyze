/**
 * "What matters now" at the top of Context: one to five statements about the
 * whole harness (`highlights` of the server package), each with one place to
 * go. Findings the user dismissed from the Fix queue are left out.
 */
import { type Highlight, type HighlightTarget, highlights } from "@daedalyze/server/highlights";
import type { Finding } from "@daedalyze/server/protocol";
import { useEffect, useId, useMemo, useState } from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { agentLabel, vendorLabel } from "../../labels.ts";
import { sameAgent, useQueueRows } from "../../shell/data.ts";
import { openQueueAt } from "../../shell/Frame.tsx";
import { useFix } from "../../shell/fixState.ts";
import { rescueFocus } from "../../shell/focus.ts";
import type { QueueRow } from "../../shell/queueModel.ts";
import { CountUserLayer } from "../../shell/UserLayer.tsx";
import type { ContextRef, Place } from "../../store.ts";
import { Button, ErrorView, LevelTag, LinkButton, SectionHeader, Term } from "../../ui/index.ts";

/** Statements shown at first: the queue beside them lists everything they are made of. */
const FIRST = 3;

/** The statements, once everything they are made of has been read. */
function useHighlights(findings: readonly Finding[], ready: boolean): Highlight[] | undefined {
  const init = useRpc("initialize");
  const ir = useRpc("workspace/ir");
  const sessions = useRpc("sessions/list", { limit: 1 });
  const rules = useRpc("rules/get");
  const pending = !ready || init.isPending || ir.isPending || sessions.isPending || rules.isPending;
  return useMemo(() => {
    if (pending) return undefined;
    return highlights({
      findings,
      sessions: { total: sessions.data?.total ?? 0, last: sessions.data?.sessions[0] },
      // A list that could not be read is not an empty one.
      canImport: !!sessions.data && (init.data?.vendors ?? []).some((v) => v.traces),
      components: ir.data?.nodes.length ?? 0,
      rules: rules.data?.rules,
    });
  }, [pending, findings, sessions.data, init.data, ir.data, rules.data]);
}

/** On the page of the agent itself its budget is explained by the queue, not by another move. */
function targetHere(
  target: HighlightTarget,
  agent: ContextRef | undefined,
  findings: readonly Finding[],
): HighlightTarget {
  if (target.to !== "context" || !sameAgent(target, agent)) return target;
  const own = findings.filter(
    (f) =>
      f.source === "budget" && f.vendor === target.vendor && (f.agent ?? null) === target.agent,
  );
  return { to: "queue", codes: [...new Set(own.map((f) => f.code))] };
}

function labelOf(target: HighlightTarget): string {
  switch (target.to) {
    case "import":
      return "Import sessions";
    case "user-layer":
      return "Count personal settings";
    case "queue":
      return "Show in the fix queue";
    case "fix":
      return "Add it…";
    case "component":
      return "Open the component";
    case "context":
      return `Open ${agentLabel(target.agent)} (${vendorLabel(target.vendor)})`;
    case "session":
      return "Open the session";
    case "rules":
      return "Open the rules";
    case "vendors":
      return "Compare the vendors";
  }
}

/** The place a target leads to; nothing for one that does something here. */
function placeOf(target: HighlightTarget): Place | undefined {
  switch (target.to) {
    case "component":
      return { route: "item", nodeId: target.nodeId };
    case "context":
      return { route: "context", context: { vendor: target.vendor, agent: target.agent } };
    case "session":
      return { route: "session", session: target.session };
    case "rules":
    case "vendors":
      return { route: target.to };
    default:
      return undefined;
  }
}

function follow(
  target: HighlightTarget,
  level: Highlight["level"],
  rows: readonly QueueRow[],
): void {
  if (target.to === "fix") {
    const row = rows.find((r) => r.findings.some((f) => f.code === target.code));
    if (row) useFix.getState().open(row);
  } else if (target.to === "queue") openQueueAt(target.codes, level);
}

function ImportButton({ describedBy }: { describedBy: string }) {
  const importing = useImport();
  const busy = useImporting();
  // The statement goes once sessions are there.
  useEffect(() => rescueFocus, []);
  return (
    <Button
      size="sm"
      aria-describedby={describedBy}
      disabled={busy}
      onClick={() => importing.mutate(undefined)}
    >
      {busy ? "Importing…" : labelOf({ to: "import" })}
    </Button>
  );
}

function Statement({
  item,
  target,
  rows,
  main = false,
}: {
  item: Highlight;
  rows: readonly QueueRow[];
  target?: HighlightTarget;
  /** Its button is the main thing to do on the screen. */
  main?: boolean;
}) {
  const textId = useId();
  const place = target && placeOf(target);
  return (
    <li className="ld-hl">
      <LevelTag level={item.level} />
      <span className="ld-hl-text" id={textId}>
        {item.text}
      </span>
      {target?.to === "import" ? (
        <ImportButton describedBy={textId} />
      ) : target?.to === "user-layer" ? (
        <CountUserLayer describedBy={textId} />
      ) : target && place ? (
        <LinkButton
          kind={main ? "primary" : "secondary"}
          size="sm"
          aria-describedby={textId}
          place={place}
        >
          {labelOf(target)}
        </LinkButton>
      ) : (
        target && (
          <Button
            kind={main ? "primary" : "secondary"}
            size="sm"
            aria-describedby={textId}
            onClick={() => follow(target, item.level, rows)}
          >
            {labelOf(target)}
          </Button>
        )
      )}
    </li>
  );
}

/** The first statement alone, for the end of the first run. */
export function TopHighlight() {
  const { rows, isPending, error, refetch } = useQueueRows();
  const findings = useMemo(() => rows.flatMap((r) => r.findings), [rows]);
  // Until the sessions just imported have been read, the statement would still be about the import.
  const top = useHighlights(findings, !isPending && !error)?.find((h) => h.code !== "no-sessions");
  if (error) return <ErrorView error={error} retry={refetch} />;
  if (!top) return <p className="ld-note">Reading the findings and sessions…</p>;
  return (
    <ol className="ld-hl-list">
      <Statement item={top} target={top.target} rows={rows} main />
    </ol>
  );
}

export function Highlights({ agent }: { agent?: ContextRef }) {
  const { rows, isPending, error, refetch } = useQueueRows();
  const findings = useMemo(() => rows.flatMap((r) => r.findings), [rows]);
  const items = useHighlights(findings, !isPending && !error);
  const titleId = useId();
  const [all, setAll] = useState(false);
  const shown = all ? items : items?.slice(0, FIRST);
  const more = (items?.length ?? 0) - (shown?.length ?? 0);
  return (
    <section aria-labelledby={titleId} className="ld-hls">
      <SectionHeader
        id={titleId}
        title="What matters now"
        aside={
          <>
            the whole <Term id="harness">harness</Term>
          </>
        }
      />
      {error ? (
        <ErrorView error={error} retry={refetch} />
      ) : shown ? (
        <ol className="ld-hl-list">
          {shown.map((item) => (
            <Statement
              key={item.code}
              item={item}
              rows={rows}
              // The note under the number of the agent has this button already.
              target={
                item.target && item.target.to !== "user-layer"
                  ? targetHere(item.target, agent, findings)
                  : undefined
              }
            />
          ))}
          {more > 0 && (
            <li className="ld-hl-more">
              <Button kind="text" size="sm" onClick={() => setAll(true)}>
                {more} more
              </Button>
            </li>
          )}
        </ol>
      ) : (
        <p className="ld-note">Reading the findings and sessions…</p>
      )}
    </section>
  );
}
