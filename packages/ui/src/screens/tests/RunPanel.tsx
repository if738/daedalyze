import {
  type RunBatch,
  type RunCheckNote,
  type RunScenario,
  spentShort,
  spentText,
  usd,
} from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { keyOf, refreshRuns, useTransport } from "../../api.ts";
import { Button } from "../../components.tsx";
import { plural } from "../../format.ts";
import { vendorLabel } from "../../labels.ts";
import { inEditor } from "../../transport.ts";
import { LevelTag, Panel, SectionHeader } from "../../ui/index.ts";
import { isActive, useRunBatch, useRuns } from "./runState.ts";

const TITLE: Record<RunBatch["phase"], string> = {
  building: "Building the sandbox",
  checking: "Trying the checks",
  running: "Running",
  stopping: "Stopping",
  ended: "Last run",
};

/** The batch that runs, scenario by scenario, or the result of the one that ended here. */
export function RunPanel() {
  const { data, isError } = useRunBatch();
  const hidden = useRuns((s) => s.hidden);
  const hide = useRuns((s) => s.hide);
  const transport = useTransport();
  const client = useQueryClient();
  const cancel = useMutation({
    mutationFn: (batchId: string) => transport.request("runs/cancel", { batchId }),
    onSuccess: (batch) => client.setQueryData(keyOf("runs/state"), { batch }),
  });
  const [asking, setAsking] = useState(false);
  const question = useId();
  const panel = useRef<HTMLDivElement>(null);
  /** The question takes the focus and gives it back to the button. */
  const ask = (on: boolean) => {
    flushSync(() => setAsking(on));
    panel.current
      ?.querySelector<HTMLElement>(on ? ".tx-ask button:last-child" : ".dz-h button")
      ?.focus();
  };
  const batch = data?.batch;
  const active = isActive(batch);
  const was = useRef(active);
  useEffect(() => {
    // The note of the server about the end may have been lost with the connection.
    if (was.current && !active) void refreshRuns(client);
    was.current = active;
  }, [active, client]);
  if (!batch || batch.batchId === hidden) return null;
  const ran = batch.scenarios.reduce((n, s) => n + s.ended, 0);
  const summary =
    batch.phase === "building"
      ? "The first time it takes a few minutes. No run has started yet."
      : batch.phase === "checking"
        ? `${batch.checks?.tried ?? 0} of ${plural(batch.checks?.total ?? 0, "check")} tried without the agent, which costs nothing. No run has started yet.`
        : active
          ? `${batch.ended} of ${plural(batch.runs, "run")} over`
          : ran === batch.runs
            ? `All ${plural(ran, "run")} ended`
            : `${ran} of ${plural(batch.runs, "run")} ran`;
  return (
    <div ref={panel}>
      <Panel className="tx-batch">
        <SectionHeader
          title={TITLE[batch.phase]}
          aside={`${spentText(batch)}, of at most ${usd(batch.maxCostUsd)}`}
          actions={
            active ? (
              <Button
                kind="secondary"
                size="sm"
                disabled={batch.phase === "stopping" || cancel.isPending || asking}
                onClick={() => ask(true)}
              >
                {batch.phase === "stopping" ? "Stopping…" : "Stop…"}
              </Button>
            ) : (
              <Button kind="secondary" size="sm" onClick={() => hide(batch.batchId)}>
                Hide
              </Button>
            )
          }
        />
        {active && asking && batch.phase !== "stopping" && (
          <div className="tx-ask" role="alertdialog" aria-labelledby={question}>
            <span id={question}>
              Stop the batch? What ended is kept. The runs that are under way are lost, and what
              they have used so far is paid for.
            </span>
            <Button
              size="sm"
              className="dz-danger"
              onClick={() => {
                setAsking(false);
                cancel.mutate(batch.batchId);
              }}
            >
              Stop the runs
            </Button>
            <Button kind="secondary" size="sm" onClick={() => ask(false)}>
              Go on
            </Button>
          </div>
        )}
        <progress
          className="tx-progress"
          aria-label="Runs that are over"
          max={batch.runs}
          value={batch.phase === "building" || batch.phase === "checking" ? undefined : batch.ended}
        />
        <p className="tx-note" role="status">
          {!active && batch.stopped && <LevelTag level="warn" word="partial" />} {summary}
          {!active && batch.stopped && `: ${visible(batch.stopped)}`}
        </p>
        {cancel.error && (
          <p className="tx-note">
            <LevelTag level="error" /> {cancel.error.message}
          </p>
        )}
        {active && isError && (
          <p className="tx-note">
            <LevelTag level="warn" /> The server does not answer just now. The runs go on there;
            this page asks again.
          </p>
        )}
        {batch.checks && batch.checks.notes.length > 0 && (
          <ul className="tx-runs" aria-label="Checks tried without the agent">
            {batch.checks.notes.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows, and two checks can have one label
              <CheckNote key={i} check={c} />
            ))}
          </ul>
        )}
        <ul className="tx-runs" aria-label="Runs by scenario">
          {batch.scenarios.map((s) => (
            <Row key={`${s.dataset}/${s.scenario} ${s.vendor}`} run={s} over={!active} />
          ))}
        </ul>
        {active && (
          <p className="tx-note">
            You can close this page: the runs go on. They stop when{" "}
            {inEditor(transport.host) ? "this window of the IDE closes" : "the server stops"}, and
            what has ended is kept.
          </p>
        )}
      </Panel>
    </div>
  );
}

/** A check that is broken, or that says less than it seems to. */
function CheckNote({ check }: { check: RunCheckNote }) {
  return (
    <li>
      <LevelTag level={check.level} /> <span className="tx-name">{visible(check.label)}</span>{" "}
      <span className="tx-muted">
        {check.dataset === "default" ? check.scenario : `${check.dataset}/${check.scenario}`}
      </span>
      {check.notes.map((note) => (
        <div key={note} className="tx-sub">
          {visible(note)}
        </div>
      ))}
      {check.output.length > 0 && (
        <pre className="tx-output">{check.output.map(visible).join("\n")}</pre>
      )}
    </li>
  );
}

function Row({ run, over }: { run: RunScenario; over: boolean }) {
  const { score } = run;
  const state = run.running
    ? "running"
    : run.ended === 0
      ? over || run.skipped > 0
        ? "not started"
        : "waiting"
      : "";
  return (
    <li>
      <div className="tx-runline">
        <span className="tx-name">
          {run.dataset === "default" ? run.scenario : `${run.dataset}/${run.scenario}`}
        </span>
        <span className="tx-muted">
          {vendorLabel(run.vendor)}
          {run.model && ` · ${run.model}`} · {run.ended} of {plural(run.runs, "run")}
          {state && ` · ${state}`}
        </span>
        <span className="tx-runnums">
          <span
            className="tx-sc"
            data-tone={score === null ? "none" : score + 1e-9 >= 1 ? "ok" : "bad"}
            title="Mean score of the runs so far"
          >
            {score === null ? "–" : score.toFixed(2)}
          </span>
          <span className="tx-muted">{spentShort(run)}</span>
        </span>
      </div>
      {run.failed.map((g) => (
        <div key={g.label} className="tx-sub">
          <LevelTag level="warn" word="failed" /> {visible(g.label)}: in {g.fail} of{" "}
          {plural(g.runs, "run")}
        </div>
      ))}
      {run.notes.map((note) => (
        <div key={note} className="tx-sub">
          {visible(note)}
        </div>
      ))}
    </li>
  );
}
