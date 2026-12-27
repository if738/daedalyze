# 2026-12-27. Applying fixes, a harness of one's own, overlapping text on Context

## Found

- Every row of the Fix queue ends in a recommendation, but only some have a fix. The others looked like dead ends, and the button of the dialog said
  "Write".
- A repository with only `.ai/` was "No agent setup here yet": the finding `sources/undeclared-directory` was a folded note without a fix. With the
  directory in the config, Context still said "No agent found". The IDE shells neither started for such files nor watched them.
- In the IDE themes the kind on Context had a column of 58 px (50 px in a narrow panel), and "Instruction" needs about 80.

## What changed

- Patch operation `describe` (`adapter-kit`), carried out by `adapter-custom/src/describe.ts`: it derives the entry of `sources` from the names of
  directories and inserts it as text. The result is parsed again and must differ by this entry alone. Vendor adapters refuse the operation.
- `sources/undeclared-directory` has a fix, a statement on Context (`not-read`) and a card on the start screen. It also notices `ai/`, `agentic/`,
  `harness/`, and skills and agents at the root.
- `DescribeBody.tsx`: **New**, **Own directory**.
- `initialize` returns `sourceRoots`; both IDE shells watch them.
- Fix queue: **Fix…** as the main button and **Apply** in the dialog; **Open file** and **Copy for agent** (`promptOf`) without a fix.
- `calm.css`: the column of the kind is as wide as its longest word; under 480 px the kind stands above the name.

## How checked

- `pnpm check`; new tests in `adapter-custom`, `server`, `ui` and `shells/vscode`.
- Headless Chrome with a real server: `.ai/` added from the start screen, `tools/bot` through the form. A script looked for overlapping text on nine
  views at six widths from 320 to 1400 px in two themes: it found the kind over the name before the change and nothing after it.

## Decisions

- The entry is written only after a preview, as every change. Nothing is described by itself: the names of directories are a guess.
- The description covers Markdown files. References, hooks and other formats stay manual, see `docs/custom-harness.md`.

## Left

- Not seen in a running VS Code or JetBrains IDE. The Kotlin code was not compiled on this machine; CI does that.
