import { Dialog } from "radix-ui";
import { type ReactNode, useId, useState } from "react";
import { useUi } from "../store.ts";
import { useNew } from "./newState.ts";
import { ChangeView, onCtrlEnter, useChange, WriteFoot, WriteSteps } from "./writing.tsx";

/**
 * The form for a harness of the user's own in any directory: the server looks
 * into the directory and works out the entry of the config that describes it.
 * The files themselves stay as they are.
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
  const [text, setText] = useState(useNew.getState().start?.name ?? "");
  /** The directory the preview was made of. */
  const [dir, setDir] = useState("");
  const change = useChange({
    change: { ops: [{ op: "describe", dir }] },
    ready: dir !== "",
    onWritten: (files) => {
      onWritten(`Written: ${files.join(", ")}`);
      close();
      useUi.getState().showScreen("structure");
    },
  });
  const { shown, write, writable } = change;
  const typed = text.trim();
  const dirty = typed !== dir || dir === "";
  const show = () => {
    write.reset();
    setDir(typed);
  };
  const submit = () => {
    if (dirty) {
      if (typed !== "") show();
    } else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>Add your own directory</Dialog.Title>
        <WriteSteps checking={!dirty && shown !== undefined} />
        <p>Nothing is written before you have seen it, and your files stay as they are.</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="Add your own directory" tabIndex={0}>
        <form
          id={form}
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && typed !== "") show();
          }}
        >
          {kindPicker}
          <label data-wide="">
            Directory
            <input
              data-autofocus=""
              value={text}
              autoComplete="off"
              spellCheck={false}
              placeholder=".ai"
              aria-describedby={`${form}-dir`}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <small id={`${form}-dir`}>
            From the root of the repository. Directories in it named agents, skills, commands,
            prompts, rules, policies or instructions say what their files are; other Markdown files
            become documents.
          </small>
        </form>
        <ChangeView change={change} />
      </section>
      <WriteFoot
        change={change}
        dirty={dirty}
        close={close}
        show={{ form, text: "Show the change", disabled: !dirty || typed === "" }}
      />
    </div>
  );
}
