import { createContext, type ReactNode, useContext, useId, useState } from "react";

/**
 * The fields of the forms that write files: what is missing is said at the field, once it was asked
 * for, and what was typed stays when one form takes the place of another.
 */

/** What is wrong, by the name of the field; empty until the form was sent without it. */
export const FieldProblems = createContext<Readonly<Record<string, string | undefined>>>({});

/** What a control of a field carries: its name for the focus, and what describes it. */
export interface FieldProps {
  "data-field": string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

function useField(name: string, hint: boolean) {
  const id = useId();
  const problem = useContext(FieldProblems)[name];
  const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(" ");
  const props: FieldProps = {
    "data-field": name,
    ...(problem ? { "aria-invalid": true } : {}),
    ...(described ? { "aria-describedby": described } : {}),
  };
  return { id, problem, props };
}

function FieldProblem({ id, children }: { id: string; children: ReactNode }) {
  return (
    <small id={`${id}-problem`} className="dz-fieldproblem">
      <span className="dz-glyph" data-level="error" aria-hidden="true" /> {children}
    </small>
  );
}

/** A labelled control with its hint, and under it what is wrong with it. */
export function Field({
  name,
  label,
  hint,
  wide = true,
  children,
}: {
  name: string;
  label: ReactNode;
  hint?: ReactNode;
  wide?: boolean;
  children: (props: FieldProps) => ReactNode;
}) {
  const { id, problem, props } = useField(name, hint !== undefined);
  return (
    <>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the control is what `children` returns. */}
      <label data-wide={wide ? "" : undefined}>
        {label}
        {children(props)}
      </label>
      {problem && <FieldProblem id={id}>{problem}</FieldProblem>}
      {hint !== undefined && <small id={`${id}-hint`}>{hint}</small>}
    </>
  );
}

/** A group of choices, with what is wrong with it. */
export function FieldGroup({
  name,
  legend,
  children,
}: {
  name: string;
  legend: ReactNode;
  children: ReactNode;
}) {
  const { id, problem, props } = useField(name, false);
  return (
    <fieldset data-field={name} aria-describedby={props["aria-describedby"]}>
      <legend>{legend}</legend>
      {children}
      {problem && <FieldProblem id={id}>{problem}</FieldProblem>}
    </fieldset>
  );
}

/** Puts the focus into the first of these fields of the form. */
export function focusField(form: Element | null, names: readonly string[]): void {
  const field = names
    .map((name) => form?.querySelector<HTMLElement>(`[data-field="${name}"]`))
    .find((el) => el);
  const control = field?.matches("fieldset") ? field.querySelector<HTMLElement>("input") : field;
  control?.focus();
}

/** What was typed into the forms of one dialog, by field. */
export const Drafts = createContext(new Map<string, unknown>());

/** As `useState`, for a field that another form of the same dialog may have too. */
export function useDraft<T>(field: string, initial: T): [T, (value: T) => void] {
  const drafts = useContext(Drafts);
  const [value, set] = useState<T>(() => (drafts.has(field) ? (drafts.get(field) as T) : initial));
  return [
    value,
    (next) => {
      drafts.set(field, next);
      set(next);
    },
  ];
}
