import type { Finding } from "@daedalyze/server/protocol";
import { Dialog } from "radix-ui";
import { useId, useState } from "react";
import { Field, FieldProblems, focusField } from "./fields.tsx";
import { deletes, fixesOf, useFix } from "./fixState.ts";
import type { QueueRow } from "./queueModel.ts";
import {
  ChangeView,
  leaveGone,
  onCtrlEnter,
  useChange,
  WriteDialog,
  WriteFoot,
} from "./writing.tsx";

type Fix = NonNullable<Finding["fixes"]>[number];

/** The operations of a fix, with what the user typed in their place. */
/** What the field of a fix starts with: the value there is now, if any. */
const valueNow = (fix: Fix | undefined): string => {
  const op = fix?.input && fix.patch.ops[fix.input.op];
  return op?.op === "setField" && typeof op.value === "string" ? op.value : "";
};

const opsOf = (fix: Fix, typed: string): Fix["patch"]["ops"] =>
  fix.patch.ops.map((op, i) =>
    i === fix.input?.op && op.op === "setField" ? { ...op, value: typed } : op,
  );

/**
 * The preview of a fix: what changes in the files and what follows from it
 * (`writing.tsx`). Mounted once by the App; open it with
 * `useFix.getState().open(row)`.
 *
 * A fix that takes a component away looks like the dialog that deletes one: what git cannot bring
 * back comes first, and the button says Delete.
 *
 * Keys: Ctrl+Enter applies it (or shows the change of what was typed), Esc
 * closes. The focus starts away from Apply, so that a stray Enter writes nothing.
 */
export function FixDialog() {
  const row = useFix((s) => s.row);
  const close = useFix((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={row !== undefined} close={close} status={status}>
      {row && <FixBody key={row.id} row={row} onWritten={setStatus} />}
    </WriteDialog>
  );
}

function FixBody({ row, onWritten }: { row: QueueRow; onWritten: (status: string) => void }) {
  const close = useFix((s) => s.close);
  const fixes = fixesOf(row);
  const [chosen, setChosen] = useState(0);
  const [text, setText] = useState(() => valueNow(fixes[0]));
  const [sent, setSent] = useState(false);
  const form = useId();
  /** The text the preview was made of. */
  const [typed, setTyped] = useState("");
  const group = useId();
  const fix = fixes[chosen];
  const change = useChange({
    change: { ops: fix ? opsOf(fix, typed) : [] },
    ready: fix !== undefined && (!fix.input || typed !== ""),
    onWritten: (files, shown) => {
      onWritten(`Written: ${files.join(", ")}`);
      close(true);
      leaveGone(shown);
    },
  });
  const { shown, write, writable } = change;
  const removes = deletes(fix);

  const dirty = fix?.input !== undefined && (typed === "" || text.trim() !== typed);
  const show = () => {
    if (text.trim() === "") {
      setSent(true);
      focusField(document.getElementById(form), ["value"]);
      return;
    }
    write.reset();
    setTyped(text.trim());
  };
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title tabIndex={-1} data-autofocus={fix?.input ? undefined : ""}>
          {row.title}
        </Dialog.Title>
        {row.detail !== row.title && <p>{row.detail}</p>}
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="What changes" tabIndex={0}>
        {fixes.length > 1 ? (
          <fieldset className="dz-fixpick">
            <legend>Fix</legend>
            {fixes.map((f, i) => (
              <label key={f.title}>
                <input
                  type="radio"
                  name={group}
                  checked={i === chosen}
                  onChange={() => {
                    write.reset();
                    setChosen(i);
                    setText(valueNow(f));
                    setTyped("");
                    setSent(false);
                  }}
                />
                {f.title}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="dz-fixtitle">{fix?.title}</p>
        )}
        {fix?.input && (
          <form
            id={form}
            className="dz-fixform"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) show();
            }}
          >
            <FieldProblems
              value={sent && text.trim() === "" ? { value: "Type it first: it is needed." } : {}}
            >
              <Field name="value" label={fix.input.label} wide={false}>
                {(field) => (
                  <input
                    {...field}
                    data-autofocus=""
                    value={text}
                    autoComplete="off"
                    onChange={(e) => setText(e.target.value)}
                  />
                )}
              </Field>
            </FieldProblems>
            <button type="submit" className="dz-btn dz-motion dz-secondary" disabled={!dirty}>
              Show the change
            </button>
          </form>
        )}
        <ChangeView change={change} deletes={removes} />
      </section>
      <WriteFoot
        change={change}
        dirty={dirty}
        close={() => close()}
        deletes={removes}
        applies={!removes}
      />
    </div>
  );
}
