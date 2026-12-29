import type { DescribedRow, DescribeResult } from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { Dialog } from "radix-ui";
import { type ReactNode, useId, useState } from "react";
import { useRpc } from "../api.ts";
import { kindLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { Field, FieldGroup, FieldProblems, focusField } from "./fields.tsx";
import { useNew } from "./newState.ts";
import { ChangeView, onCtrlEnter, useChange, WriteFoot, WriteSteps } from "./writing.tsx";

const TITLE = "Configure custom harness";
const LEAVE_OUT = "none";

/** `core, ./mcp/` as the server names them. */
const typedDirs = (text: string): string[] =>
  text
    .split(",")
    .map((dir) => dir.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter(Boolean);

const sameDirs = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((dir) => b.includes(dir));

/**
 * The form for a harness of the user's own, in any directories: the server looks into them, says
 * what the files are, and works out the entry of the config that describes them. What it took for
 * something else is corrected here. The files themselves stay as they are.
 */
export function DescribeBody({
  kindPicker,
  onWritten,
}: {
  kindPicker: ReactNode;
  onWritten: (status: string) => void;
}) {
  const form = useId();
  const close = useNew((s) => s.close);
  const start = useNew.getState().start?.name ?? "";
  const directories = useRpc("describe/directories");
  const likely = directories.data?.likely ?? [];
  /** Set once the user has chosen; until then it is what looks like a harness. */
  const [picked, setPicked] = useState<string[]>();
  /** Directories that were typed: they stay in the list, also when they are not picked any more. */
  const [added, setAdded] = useState<string[]>([]);
  const [text, setText] = useState(start);
  /** The directories the preview was made of. */
  const [dirs, setDirs] = useState<string[]>([]);
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);

  const offered = [
    ...likely,
    ...added.filter((dir) => !likely.some((l) => l.dir === dir)).map((dir) => ({ dir, holds: [] })),
  ];
  const chosen = picked ?? (start === "" ? likely.map(({ dir }) => dir) : []);
  const wanted = [...new Set([...chosen, ...typedDirs(text)])];
  const dirty = dirs.length === 0 || !sameDirs(wanted, dirs);

  const plan = useRpc("describe/plan", { dirs }, { enabled: dirs.length > 0 });
  const change = useChange({
    change: {
      ops: [{ op: "describe", dirs, ...(Object.keys(kinds).length > 0 ? { kinds } : {}) }],
    },
    ready: dirs.length > 0,
    onWritten: (files) => {
      onWritten(`Written: ${files.join(", ")}`);
      close();
      useUi.getState().showScreen("structure");
    },
  });
  const { shown, write, writable } = change;

  const show = () => {
    if (wanted.length === 0) {
      setSent(true);
      focusField(document.getElementById(form), offered.length > 0 ? ["dirs"] : ["dir"]);
      return;
    }
    write.reset();
    setAdded([...new Set([...added, ...typedDirs(text)])]);
    setPicked(wanted);
    setText("");
    setKinds({});
    setDirs(wanted);
  };
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };
  const correct = ({ id, kind }: DescribedRow, next: string) => {
    const { [id]: _, ...rest } = kinds;
    setKinds(next === kind ? rest : { ...rest, [id]: next });
  };

  const missing = sent && wanted.length === 0;
  const problem = "Choose the directories with your files.";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>{TITLE}</Dialog.Title>
        <WriteSteps checking={!dirty && shown !== undefined} />
        <p>Nothing is written before you have seen it, and your files stay as they are.</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label={TITLE} tabIndex={0}>
        <form
          id={form}
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) show();
          }}
        >
          {kindPicker}
          <FieldProblems value={missing ? { [offered.length > 0 ? "dirs" : "dir"]: problem } : {}}>
            {offered.length > 0 && (
              <FieldGroup name="dirs" legend="Directories of the harness">
                {offered.map(({ dir, holds }) => (
                  <label key={dir}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(dir)}
                      onChange={(e) =>
                        setPicked(
                          e.target.checked ? [...chosen, dir] : chosen.filter((d) => d !== dir),
                        )
                      }
                    />
                    <span className="dz-partdir">
                      <code>{visible(dir)}/</code>
                      {holds.some((name) => name !== dir) && <small>{holds.join(", ")}</small>}
                    </span>
                  </label>
                ))}
              </FieldGroup>
            )}
            <Field
              name="dir"
              label={offered.length > 0 ? "Other directories (optional)" : "Directories"}
              hint="From the root of the repository, with commas between several, such as core, mcp/servers. The names of the directories and the fields of the files say what is in them."
            >
              {(field) => (
                <input
                  {...field}
                  data-autofocus=""
                  value={text}
                  list={`${form}-others`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
            </Field>
            <datalist id={`${form}-others`}>
              {(directories.data?.others ?? []).map((dir) => (
                <option key={dir} value={dir} />
              ))}
            </datalist>
          </FieldProblems>
        </form>
        {!dirty && plan.data && "rows" in plan.data && (
          <Parts plan={plan.data} kinds={kinds} onPick={correct} />
        )}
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

/** What was found, line by line, and what it is to be read as. */
function Parts({
  plan: { root, rows, leftOut },
  kinds,
  onPick,
}: {
  plan: Extract<DescribeResult, { rows: unknown }>;
  kinds: Readonly<Record<string, string>>;
  onPick: (row: DescribedRow, kind: string) => void;
}) {
  const id = useId();
  const at = (files: string) => visible(root === "." ? files : `${root}/${files}`);
  const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);
  return (
    <section className="dz-parts" aria-labelledby={id}>
      <h3 id={id}>What is in them</h3>
      <p className="dz-fixnote">Is something else than it says? Change it, or leave it out.</p>
      <ul>
        {rows.map((row) => {
          const kind = kinds[row.id] ?? row.kind;
          return (
            <li key={row.id} data-out={kind === LEAVE_OUT ? "" : undefined}>
              <code title={`Such as ${visible(row.example)}`}>{at(row.files)}</code>
              <span className="dz-num">{files(row.count)}</span>
              <select
                aria-label={`What ${at(row.files)} is`}
                value={kind}
                onChange={(e) => onPick(row, e.target.value)}
              >
                {row.choices.map((choice) => (
                  <option key={choice} value={choice}>
                    {kindLabel(choice)}
                  </option>
                ))}
                <option value={LEAVE_OUT}>Leave out</option>
              </select>
            </li>
          );
        })}
      </ul>
      {leftOut.length > 0 && (
        <details>
          <summary>Not read: {files(leftOut.reduce((sum, { count }) => sum + count, 0))}</summary>
          <ul>
            {leftOut.map(({ reason, count, example }) => (
              <li key={`${example}${reason}`}>
                {count === 1 ? "" : `${files(count)}, such as `}
                <code>{visible(example)}</code>: {reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
