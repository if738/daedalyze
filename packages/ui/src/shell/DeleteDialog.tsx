import type { StructureEnd, StructureResult } from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { useRpc } from "../api.ts";
import { plural } from "../format.ts";
import { agentLabel, nodeDisplayName, vendorLabel } from "../labels.ts";
import { LevelTag } from "../ui/primitives.tsx";
import { type DeleteStart, keepReason, kindInText, useDelete } from "./deleteState.ts";
import {
  ChangeView,
  leaveGone,
  onCtrlEnter,
  useChange,
  WriteDialog,
  WriteFoot,
} from "./writing.tsx";

/**
 * Deletes a component, the same as `dz edit --remove`: what follows, then the
 * files, and only then the button. Mounted once by the App; open it with
 * `useDelete.getState().open()`.
 */
export function DeleteDialog() {
  const start = useDelete((s) => s.start);
  const close = useDelete((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && <DeleteBody key={start.id} start={start} onWritten={setStatus} />}
    </WriteDialog>
  );
}

function DeleteBody({
  start,
  onWritten,
}: {
  start: DeleteStart;
  onWritten: (status: string) => void;
}) {
  const close = useDelete((s) => s.close);
  const structure = useRpc("structure/get").data;
  const creates = useRpc("initialize").data?.creates ?? [];
  const [also, setAlso] = useState<readonly string[]>([]);
  const what = `${kindInText(start.kind)} ${visible(start.name)}`;
  const change = useChange({
    change: { ops: [start.id, ...also].map((id) => ({ op: "remove", id })) },
    ready: true,
    onWritten: (_, shown) => {
      onWritten(`Deleted: ${what}`);
      close();
      start.onDeleted?.(shown?.components.removed.map((c) => c.id) ?? [start.id]);
      leaveGone(shown);
    },
  });
  const { shown, write, writable } = change;
  const { file, uses, others, named } = aboutOf(structure, start, also);
  const twins = others.filter((o) => keepReason(o, creates) === undefined);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div
      className="dz-fixin"
      onKeyDown={onCtrlEnter(() => {
        if (writable && shown) write.mutate(shown.id);
      })}
    >
      <header className="dz-fixhead">
        <Dialog.Title>Delete {what}?</Dialog.Title>
        <p>
          {vendorLabel(start.vendor)}
          {file && ` · ${visible(file)}`}. Nothing is deleted before you press Delete.
        </p>
      </header>
      <section
        className="dz-fixscroll"
        aria-label="What is deleted"
        data-autofocus=""
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard
        tabIndex={0}
      >
        {twins.length > 0 && (
          <fieldset className="dz-fixpick">
            <legend>There is one of this name for other vendors too</legend>
            {twins.map(({ id, vendor, file }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={also.includes(id)}
                  disabled={write.isPending}
                  onChange={(e) => {
                    write.reset();
                    setAlso(e.target.checked ? [...also, id] : also.filter((a) => a !== id));
                  }}
                />
                <span>
                  Delete it for {vendorLabel(vendor)} too{" "}
                  <span className="text-muted">{visible(file ?? "")}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {(uses || named.length > 0) && (
          <ul className="dz-fixfacts" aria-label="Who needs it">
            {uses && (
              <li>
                <LevelTag level="warn" /> Used {uses.partial ? "at least " : ""}
                {plural(uses.uses, "time")} in {plural(uses.sessions, "imported session")}.
              </li>
            )}
            {named.map(({ who, place, quote }) => (
              <li key={`${who}${place}`}>
                <LevelTag level="warn" /> {visible(who)} still points to it
                {quote && (
                  <>
                    : <q>{visible(quote)}</q>
                  </>
                )}{" "}
                ({visible(place)}). That text stays as it is.
              </li>
            ))}
          </ul>
        )}
        <ChangeView change={change} deletes />
      </section>
      <WriteFoot change={change} dirty={false} close={close} deletes />
    </div>
  );
}

interface One {
  id: string;
  kind: string;
  name: string;
  vendor: string;
  file: string | undefined;
}

/** What the structure knows of a component: its use, those of the same name, and who names it. */
function aboutOf(s: StructureResult | undefined, { id }: DeleteStart, also: readonly string[]) {
  const all: One[] = [
    ...(s?.items ?? []).map((i) => ({ ...i, id: i.nodeId })),
    ...(s?.agents ?? []).flatMap(({ nodeId, agent, vendor, file, ghost }) =>
      nodeId && agent && !ghost ? [{ id: nodeId, kind: "agent", name: agent, vendor, file }] : [],
    ),
  ];
  const self = all.find((one) => one.id === id);
  const usage = s?.items.find((i) => i.nodeId === id)?.usage;
  const agents = new Map(s?.agents.map((a) => [a.key, a]));
  const idOf = (end: StructureEnd) => ("node" in end ? end.node : agents.get(end.agent)?.nodeId);
  const nameOf = (end: StructureEnd) => {
    if ("agent" in end) return agentLabel(agents.get(end.agent)?.agent ?? null);
    const item = s?.items.find((i) => i.nodeId === end.node);
    return item ? `${kindInText(item.kind)} ${nodeDisplayName(item)}` : end.node;
  };
  const going = new Set([id, ...also]);
  return {
    file: self?.file,
    uses: usage?.uses ? { ...usage, uses: usage.uses } : undefined,
    // Hooks and instructions are told apart by their place, not by a name they share.
    others:
      self && ["skill", "agent", "command", "mcpServer"].includes(self.kind)
        ? all.filter(
            (one) =>
              one.id !== id &&
              one.kind === self.kind &&
              one.name === self.name &&
              one.vendor !== self.vendor &&
              // One file read by several goes for all of them.
              one.file !== self.file,
          )
        : [],
    named: (s?.links ?? []).flatMap((l) => {
      const from = idOf(l.from);
      if (l.type !== "asks" && l.type !== "references") return [];
      if (!going.has(idOf(l.to) ?? "") || (from !== undefined && going.has(from))) return [];
      const at = l.asked;
      const place = at ? `${at.file}:${at.line}` : all.find((one) => one.id === from)?.file;
      return place ? [{ who: nameOf(l.from), place, quote: at?.quote }] : [];
    }),
  };
}
