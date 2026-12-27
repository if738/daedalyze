import type { LimitParams } from "@daedalyze/server/protocol";
import { Dialog } from "radix-ui";
import { useId, useState } from "react";
import { formatNumber } from "../format.ts";
import { agentLabel } from "../labels.ts";
import { suggestedThreshold } from "../screens/context/model.ts";
import { Field, FieldProblems, focusField } from "./fields.tsx";
import { type LimitStart, useLimit } from "./limitState.ts";
import {
  ChangeView,
  onCtrlEnter,
  useChange,
  WriteDialog,
  WriteFoot,
  WriteSteps,
} from "./writing.tsx";

/**
 * Sets the token limit of an agent in the config: two numbers, then the change
 * of the file like any other. Mounted once by the App; open it with
 * `useLimit.getState().open()`.
 */
export function LimitDialog() {
  const start = useLimit((s) => s.start);
  const close = useLimit((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && <LimitBody start={start} onWritten={setStatus} />}
    </WriteDialog>
  );
}

/** `12 500` and `12,500` are typed too; empty: no limit of this kind. */
const numberOf = (text: string): number | undefined => {
  const digits = text.replace(/[\s,]/g, "");
  return digits === "" ? undefined : /^\d+$/.test(digits) ? Number(digits) : Number.NaN;
};

function LimitBody({
  start,
  onWritten,
}: {
  start: LimitStart;
  onWritten: (status: string) => void;
}) {
  const close = useLimit((s) => s.close);
  const form = useId();
  const first = start.threshold ?? suggestedThreshold(start.total);
  const [warn, setWarn] = useState(String(first.warn ?? ""));
  const [fail, setFail] = useState(String(first.fail ?? ""));
  const [sent, setSent] = useState(false);
  /** The numbers the preview was made of. */
  const [asked, setAsked] = useState<LimitParams>();
  const [w, f] = [numberOf(warn), numberOf(fail)];
  const wrong = (n: number | undefined) => n !== undefined && !(n >= 1 && n <= 100_000_000);
  const problems: Record<string, string> = {
    ...(wrong(w) ? { warn: "A whole number of tokens, or nothing." } : {}),
    ...(wrong(f) ? { fail: "A whole number of tokens, or nothing." } : {}),
    ...(w === undefined && f === undefined ? { warn: "Type one of the two at least." } : {}),
    ...(w !== undefined && f !== undefined && f <= w ? { fail: "It has to be above Warn." } : {}),
  };
  const params: LimitParams = {
    agent: start.agent,
    ...(w === undefined ? {} : { warn: w }),
    ...(f === undefined ? {} : { fail: f }),
  };
  const change = useChange({
    change: asked ? { limit: asked } : { ops: [] },
    ready: asked !== undefined,
    onWritten: (files) => {
      onWritten(`Written: ${files.join(", ")}`);
      close();
    },
  });
  const { shown, write, writable } = change;
  const dirty = asked === undefined || JSON.stringify(asked) !== JSON.stringify(params);
  const show = () => {
    const names = Object.keys(problems);
    if (names.length > 0) {
      setSent(true);
      focusField(document.getElementById(form), names);
      return;
    }
    write.reset();
    setAsked(params);
  };
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };
  const who = start.agent === null ? "the main agent" : agentLabel(start.agent);
  const field = (name: "warn" | "fail", label: string, hint: string) => (
    <Field name={name} label={label} hint={hint}>
      {(props) => (
        <input
          {...props}
          data-autofocus={name === "warn" ? "" : undefined}
          inputMode="numeric"
          autoComplete="off"
          value={name === "warn" ? warn : fail}
          onChange={(e) => (name === "warn" ? setWarn : setFail)(e.target.value)}
        />
      )}
    </Field>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>Token limit of {who}</Dialog.Title>
        <WriteSteps checking={!dirty && shown !== undefined} />
        <p>
          It loads {formatNumber(start.total)} tokens at session start now.{" "}
          {start.agent === null && "The limit holds for the main agent of every vendor. "}
          Nothing is written before you have seen the change.
        </p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="The limit" tabIndex={0}>
        <form
          id={form}
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) show();
          }}
        >
          <FieldProblems value={sent ? problems : {}}>
            {field("warn", "Warn above", "Tokens. Above it the fix queue shows a warning.")}
            {field("fail", "Fail above", "Tokens. Above it the check in CI fails too.")}
          </FieldProblems>
        </form>
        <ChangeView change={change} />
      </section>
      <WriteFoot
        change={change}
        dirty={dirty}
        close={close}
        show={{ form, text: "Show the change", disabled: !dirty }}
      />
    </div>
  );
}
