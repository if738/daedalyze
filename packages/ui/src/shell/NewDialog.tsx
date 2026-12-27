import type { NewFile, NewFileKind } from "@daedalyze/server/protocol";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { KindIcon } from "../ui/primitives.tsx";
import { CreateBody, useVendors } from "./CreateBody.tsx";
import { DescribeBody } from "./DescribeBody.tsx";
import { Drafts, Field, useDraft } from "./fields.tsx";
import { KIND_HINT, MADE_KINDS, madeIcon, madeLabel } from "./kinds.ts";
import { type NewStart, useNew } from "./newState.ts";
import { HookBody, ServerBody } from "./RunBody.tsx";
import { VendorPicker } from "./VendorPicker.tsx";
import { WorkflowBody } from "./WorkflowBody.tsx";
import { WriteDialog } from "./writing.tsx";

/**
 * The form for a new component, the same as `dz new`, or for a workflow of several
 * agents (`WorkflowBody.tsx`): the server works out for whom it is
 * (`create/plan`, in `CreateBody.tsx`), then the files are shown and written like
 * any other change (`writing.tsx`). Mounted once by the App; open it with
 * `useNew.getState().open()`.
 *
 * Keys: Ctrl+Enter shows the change, and then writes it; Esc closes.
 */
export function NewDialog() {
  const start = useNew((s) => s.start);
  const close = useNew((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && (
        <WithDrafts>
          <NewForm start={start} onWritten={setStatus} />
        </WithDrafts>
      )}
    </WriteDialog>
  );
}

/** Another kind has another form: what both ask for is typed once. */
function WithDrafts({ children }: { children: ReactNode }) {
  const [drafts] = useState(() => new Map<string, unknown>());
  return <Drafts value={drafts}>{children}</Drafts>;
}

interface BodyProps {
  start: NewStart;
  onWritten: (status: string) => void;
}

/** A file, a hook, a server, a workflow of several agents, or a directory that is there already. */
function NewForm({ start, onWritten }: BodyProps) {
  const [kind, setKind] = useState(start.kind);
  // The choice is in every form: when one takes the place of another, it keeps the focus.
  const swapped = useRef(false);
  const kindPicker = (
    <KindPicker
      kind={kind}
      focus={swapped}
      onPick={(next) => {
        swapped.current = formOf(kind) !== formOf(next);
        setKind(next);
      }}
    />
  );
  if (kind === "workflow") return <WorkflowBody kindPicker={kindPicker} onWritten={onWritten} />;
  if (kind === "source") return <DescribeBody kindPicker={kindPicker} onWritten={onWritten} />;
  if (kind === "hook") return <HookBody kindPicker={kindPicker} onWritten={onWritten} />;
  if (kind === "mcpServer") return <ServerBody kindPicker={kindPicker} onWritten={onWritten} />;
  return <FileBody kind={kind} kindPicker={kindPicker} start={start} onWritten={onWritten} />;
}

/** Kinds with one form between them. */
const formOf = (kind: NewStart["kind"]): string =>
  kind === "workflow" || kind === "source" || kind === "hook" || kind === "mcpServer"
    ? kind
    : "file";

function KindPicker({
  kind,
  focus,
  onPick,
}: {
  kind: NewStart["kind"];
  focus: RefObject<boolean>;
  onPick: (kind: NewStart["kind"]) => void;
}) {
  const chosen = useRef<HTMLInputElement>(null);
  const name = useId();
  useEffect(() => {
    if (focus.current) chosen.current?.focus();
    focus.current = false;
  }, [focus]);
  return (
    <>
      <fieldset className="dz-kinds" aria-describedby={`${name}-hint`}>
        <legend>What to create</legend>
        {MADE_KINDS.map((k) => (
          <label key={k} className="dz-kindtile">
            <input
              ref={k === kind ? chosen : undefined}
              type="radio"
              name={name}
              value={k}
              checked={k === kind}
              onChange={() => onPick(k)}
            />
            <KindIcon kind={madeIcon(k)} size={20} />
            {madeLabel(k)}
          </label>
        ))}
      </fieldset>
      <small id={`${name}-hint`}>{KIND_HINT[kind]}</small>
    </>
  );
}

const NAME_HINT: Record<NewFileKind, string> = {
  skill: "Lower-case words joined by hyphens, such as release-notes.",
  agent: "Letters, digits and hyphens, such as code-reviewer.",
  command: "Letters, digits and hyphens. It is called as /name.",
  instruction:
    "Its path, which says for whom it is: CLAUDE.md, AGENTS.md, .claude/rules/api.md, .cursor/rules/api.mdc, .github/copilot-instructions.md.",
};

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function FileBody({
  kind,
  kindPicker,
  start,
  onWritten,
}: BodyProps & { kind: NewFileKind; kindPicker: ReactNode }) {
  const { creates, vendors, onPick, named } = useVendors();
  const [name, setName] = useDraft("name", start.name);
  const [description, setDescription] = useDraft("description", "");
  const [text, setText] = useDraft("text", "");
  const [tools, setTools] = useDraft("tools", "");
  const [model, setModel] = useDraft("model", "");

  const instruction = kind === "instruction";
  const chosenByModel = kind === "skill" || kind === "agent";
  const fields: NonNullable<NewFile["fields"]> = {
    ...(!instruction && description.trim() ? { description: description.trim() } : {}),
    ...(kind === "agent" && lines(tools).length > 0 ? { tools: lines(tools) } : {}),
    ...(kind === "agent" && model.trim() ? { model: model.trim() } : {}),
  };
  const component: NewFile = {
    kind,
    name: name.trim(),
    fields,
    ...(text.trim() ? { text } : {}),
    ...(instruction ? {} : named),
  };
  const missing = {
    ...(component.name === ""
      ? { name: instruction ? "Type the path of the file." : `Give the ${kind} a name.` }
      : {}),
    ...(chosenByModel && fields.description === undefined
      ? { description: `Say when to use it: without that the model never picks the ${kind}.` }
      : {}),
    ...(!instruction && vendors.length === 0 ? { vendors: "Choose at least one." } : {}),
  };

  return (
    <CreateBody component={component} missing={missing} onWritten={onWritten}>
      {kindPicker}
      <Field name="name" label={instruction ? "Path" : "Name"} hint={NAME_HINT[kind]}>
        {(field) => (
          <input
            {...field}
            data-autofocus=""
            value={name}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      {!instruction && (
        <Field
          name="description"
          label={chosenByModel ? "When to use it" : "What it does (optional)"}
          {...(chosenByModel
            ? {
                hint: `The description. The model decides by it alone whether to use the ${kind}, and it is loaded in every session.`,
              }
            : {})}
        >
          {(field) => (
            <input
              {...field}
              value={description}
              autoComplete="off"
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
      )}
      {!instruction && <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />}
      <details>
        <summary>Text (optional: without it the file gets a start to fill in)</summary>
        <textarea
          aria-label="Text"
          value={text}
          rows={6}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
        />
      </details>
      {kind === "agent" && (
        <details>
          <summary>Tools and model (optional)</summary>
          <label>
            Tools, one per line (all when empty)
            <textarea
              value={tools}
              rows={3}
              spellCheck={false}
              onChange={(e) => setTools(e.target.value)}
            />
          </label>
          <label>
            Model (for one vendor only)
            <input
              value={model}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
        </details>
      )}
    </CreateBody>
  );
}
