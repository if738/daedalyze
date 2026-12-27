import type { NewHook, NewServer } from "@daedalyze/server/protocol";
import type { ReactNode } from "react";
import { CreateBody, useVendors } from "./CreateBody.tsx";
import { Field, useDraft } from "./fields.tsx";
import { VendorPicker } from "./VendorPicker.tsx";

/** The forms for what runs code: a hook and an MCP server. What will run is shown before the files. */

interface Props {
  kindPicker: ReactNode;
  onWritten: (status: string) => void;
}

/** The events every vendor has, by their common names; `tool`: a matcher can name tools. */
const EVENTS: { event: string; label: string; tool?: true }[] = [
  { event: "pre-tool-use", label: "Before a tool call; it can stop the call", tool: true },
  { event: "post-tool-use", label: "After a tool call", tool: true },
  { event: "prompt-submit", label: "When you send a prompt" },
  { event: "stop", label: "When the agent has finished its answer" },
  { event: "session-start", label: "When a session starts" },
  { event: "session-end", label: "When a session ends" },
  { event: "subagent-start", label: "When a subagent starts" },
  { event: "subagent-stop", label: "When a subagent has finished" },
  { event: "pre-compact", label: "Before the context is compacted" },
];

export function HookBody({ kindPicker, onWritten }: Props) {
  const { creates, vendors, onPick, named } = useVendors();
  const [event, setEvent] = useDraft("event", "pre-tool-use");
  const [matcher, setMatcher] = useDraft("matcher", "");
  const [command, setCommand] = useDraft("command", "");
  const tool = EVENTS.some((e) => e.event === event && e.tool);
  const component: NewHook = {
    kind: "hook",
    event,
    ...(tool && matcher.trim() ? { matcher: matcher.trim() } : {}),
    command: command.trim(),
    ...named,
  };
  return (
    <CreateBody
      component={component}
      missing={{
        ...(component.command === "" ? { command: "Type the command to run." } : {}),
        ...(vendors.length === 0 ? { vendors: "Choose at least one." } : {}),
      }}
      onWritten={onWritten}
    >
      {kindPicker}
      <label data-wide="">
        When
        <select value={event} onChange={(e) => setEvent(e.target.value)}>
          {EVENTS.map((e) => (
            <option key={e.event} value={e.event}>
              {e.label}
            </option>
          ))}
        </select>
      </label>
      {tool && (
        <Field
          name="matcher"
          label="Only for these tools (all when empty)"
          hint="The matcher: names as the vendor writes them, such as Bash or Edit|Write."
        >
          {(field) => (
            <input
              {...field}
              value={matcher}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setMatcher(e.target.value)}
            />
          )}
        </Field>
      )}
      <Field
        name="command"
        label="Command"
        hint="One line for the shell, such as node scripts/check.mjs. It gets the event as JSON on its standard input."
      >
        {(field) => (
          <input
            {...field}
            data-autofocus=""
            value={command}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setCommand(e.target.value)}
          />
        )}
      </Field>
      <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />
    </CreateBody>
  );
}

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function ServerBody({ kindPicker, onWritten }: Props) {
  const { creates, vendors, onPick, named } = useVendors();
  const [name, setName] = useDraft("name", "");
  const [remote, setRemote] = useDraft("remote", false);
  const [command, setCommand] = useDraft("command", "");
  const [variables, setVariables] = useDraft("variables", "");
  const [url, setUrl] = useDraft("url", "");
  const [bearer, setBearer] = useDraft("bearer", "");
  const given = lines(variables);
  const component: NewServer = {
    kind: "mcpServer",
    name: name.trim(),
    server: remote
      ? { url: url.trim(), ...(bearer.trim() ? { bearer: bearer.trim() } : {}) }
      : { command: command.trim(), ...(given.length > 0 ? { variables: given } : {}) },
    ...named,
  };
  return (
    <CreateBody
      component={component}
      missing={{
        ...(component.name === "" ? { name: "Give the server a name." } : {}),
        ...(remote && url.trim() === "" ? { url: "Type the address of the server." } : {}),
        ...(!remote && command.trim() === ""
          ? { command: "Type the command that starts the server." }
          : {}),
        ...(vendors.length === 0 ? { vendors: "Choose at least one." } : {}),
      }}
      onWritten={onWritten}
    >
      {kindPicker}
      <Field name="name" label="Name">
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
      <fieldset>
        <legend>Server</legend>
        <label>
          <input
            type="radio"
            name="dz-new-server"
            checked={!remote}
            onChange={() => setRemote(false)}
          />
          Started on this machine
        </label>
        <label>
          <input
            type="radio"
            name="dz-new-server"
            checked={remote}
            onChange={() => setRemote(true)}
          />
          At an address
        </label>
      </fieldset>
      {remote ? (
        <>
          <Field name="url" label="Address">
            {(field) => (
              <input
                {...field}
                value={url}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://"
                onChange={(e) => setUrl(e.target.value)}
              />
            )}
          </Field>
          <Field
            name="bearer"
            label="Variable with its token (optional)"
            hint="The name of an environment variable, such as DOCS_TOKEN, never the token itself."
          >
            {(field) => (
              <input
                {...field}
                value={bearer}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setBearer(e.target.value)}
              />
            )}
          </Field>
        </>
      ) : (
        <>
          <Field
            name="command"
            label="Command"
            hint="With an exact version, such as npx -y docs-mcp@1.2.3: another release is code you have not checked."
          >
            {(field) => (
              <input
                {...field}
                value={command}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setCommand(e.target.value)}
              />
            )}
          </Field>
          <Field
            name="variables"
            label="Variables, one per line (optional)"
            hint="NAME hands on a variable of your environment, NAME=value sets one. Secrets go by name only."
          >
            {(field) => (
              <textarea
                {...field}
                value={variables}
                rows={2}
                spellCheck={false}
                onChange={(e) => setVariables(e.target.value)}
              />
            )}
          </Field>
        </>
      )}
      <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />
    </CreateBody>
  );
}
