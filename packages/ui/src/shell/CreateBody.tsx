import type { NewComponent } from "@daedalyze/server/protocol";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useRpc, useTransport } from "../api.ts";
import { vendorLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { FieldProblems, focusField, useDraft } from "./fields.tsx";
import { madeInText } from "./kinds.ts";
import { useNew } from "./newState.ts";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteFoot, WriteSteps } from "./writing.tsx";

/** For whom: those the user picked, or else those the repository has files for, as the server finds them. */
export function useVendors() {
  const creates = useRpc("initialize").data?.creates ?? [];
  const [picked, onPick] = useDraft("vendors", useNew.getState().start?.vendors);
  const vendors = picked ?? creates.filter((c) => c.here).map((c) => c.vendor);
  /** For the component: absent unless the user picked. */
  const named = picked ? { vendors: [...picked] } : {};
  return { creates, vendors, onPick, named };
}

/**
 * The part every form for a new component shares: it asks for whom the component
 * is, shows what it does and what files it needs, and writes them. The fields
 * are the caller's.
 */
export function CreateBody({
  component,
  missing,
  onWritten,
  children,
}: {
  component: NewComponent;
  /** What is needed and not there yet, by field in the order of the form: what to do about it. */
  missing: Readonly<Record<string, string>>;
  onWritten: (status: string) => void;
  children: ReactNode;
}) {
  const transport = useTransport();
  const close = useNew((s) => s.close);
  const onMade = useNew((s) => s.start?.onMade) ?? useUi.getState().showNode;
  const { kind } = component;
  const title = `New ${madeInText(kind)}`;
  const form = useId();
  // Asked for by the user, not a query: after writing, the same question has another answer.
  const plan = useMutation({
    mutationFn: (asked: NewComponent) => transport.request("create/plan", asked),
  });
  const dirty =
    plan.variables === undefined || JSON.stringify(plan.variables) !== JSON.stringify(component);
  const planned = plan.data && "patch" in plan.data ? plan.data : undefined;
  const refused = plan.data && "refused" in plan.data ? plan.data : undefined;
  const change = useChange({
    change: { ops: planned?.patch.ops ?? [] },
    ready: planned !== undefined,
    onWritten: (files, shown) => {
      onWritten(`Written: ${files.join(", ")}`);
      const made = shown?.components.added.find((c) => c.kind === kind);
      close();
      if (made) onMade(made.id);
    },
  });
  const { shown, write, writable } = change;
  const lacking = Object.keys(missing);
  const [asked, setAsked] = useState(false);
  const show = () => {
    if (lacking.length > 0) {
      setAsked(true);
      focusField(document.getElementById(form), lacking);
      return;
    }
    write.reset();
    plan.mutate(component);
  };
  // The files are below the form, often out of sight.
  const answer = useRef<HTMLDivElement>(null);
  const settled = change.shown?.id ?? plan.error ?? refused;
  useEffect(() => {
    if (settled) answer.current?.scrollIntoView?.({ block: "start" });
  }, [settled]);
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>{title}</Dialog.Title>
        <WriteSteps checking={!dirty && planned !== undefined} />
        <p>Nothing is written before you have seen the files.</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label={title} tabIndex={0}>
        <form
          id={form}
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) show();
          }}
        >
          <FieldProblems value={asked ? missing : {}}>{children}</FieldProblems>
        </form>
        <div aria-live="polite" ref={answer}>
          {plan.isPending && <p className="dz-fixnote">Working out the files…</p>}
          {plan.error && <Problem>{plan.error.message}</Problem>}
          {refused?.refused.map(({ vendor, reason }) => (
            <Problem key={`${vendor}${reason}`}>
              {vendor && `${vendorLabel(vendor)}: `}
              {reason}
            </Problem>
          ))}
          {refused && refused.accepted.length > 0 && kind !== "instruction" && (
            <p className="dz-fixnote">
              Possible for {refused.accepted.map(vendorLabel).join(" or ")} alone: choose it under
              “For”.
            </p>
          )}
          {planned?.notes.map((n) => (
            <p key={n.vendor} className="dz-fixnote">
              {vendorLabel(n.vendor)} {n.text}.
            </p>
          ))}
          {planned?.starter && (
            <p className="dz-fixnote">The text is a start: fill in its TODO lines after writing.</p>
          )}
        </div>
        <ChangeView change={change} />
      </section>
      <WriteFoot
        change={change}
        dirty={dirty}
        close={close}
        show={{ form, text: "Show the files", disabled: !dirty || plan.isPending }}
      />
    </div>
  );
}
