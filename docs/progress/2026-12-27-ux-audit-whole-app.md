# 2026-12-27. UX audit of the whole app: 41 findings fixed, colours, type and depth

An audit of every screen (heuristics, axe, keyboard, 420 to 1440 px, a synthetic harness of 120 skills and 25 agents). All 41 findings are dealt
with in this change.

## What changed

- **Losing work.** Escape or a click beside a dialog asks before it drops what was typed. A deletion is called **Remove…** and says so on its button;
  the warning about a file without a commit stands first. **Stop** of a paid run asks, **Reset** of the layout can be undone, "Restore all" too.
- **Fix queue.** An error stands above the warnings, with a button. "Never used" offers two ways out: make the skill load on request, or remove it.
  A row has **Dismiss**, a group **Dismiss all**.
- **Big harnesses.** The context bar folds small items into one part per kind (`ui/capacityFold.ts`). The Usage map draws the twelve agents that carry
  most, with **Draw all**. Vendors folds long runs of components that one vendor lacks.
- **Finding the way.** One name per screen in the menu, the heading and the window title; `Alt+1`…`Alt+9` in the order of the menu; links instead of
  buttons between screens; filters and views in the address (`view.ts`, `location.ts`); "Skip to content".
- **Context.** The name of the agent and its number first, then "What matters now" with three statements. The token limit is set in a dialog
  (`edit/preview` with `limit`) instead of a YAML snippet.
- **Live.** The fifteen looks are one menu. In a narrow window the graph and the feed take turns. A session that waits for you comes first in the list
  and has its own mark in the menu. The wheel over a graph no longer scrolls the page.
- **Reading.** Text over a coloured part and kind labels have enough contrast in every theme; commands and skills differ in colour; names are cut in
  the middle; old dates carry the year; hooks have names in Tests; live regions say less, and "needs you" is said at once.
- **Look.** Wider steps between the surfaces of the brand theme, one type scale for all themes (`--dz-text-*`), the first chart series is steel instead
  of the red. The Usage map keeps its colours, blue to red.

## How checked

- `pnpm check`, with new tests for dialogs, the queue, folding, copying, views in the address and the limit.
- The demo in four themes at 420, 760, 1040 and 1440 px: nothing past the edge, no console errors. axe reports no contrast or target size
  problem on it; what is left are its hints about accessible names that say more than the visible text.
- A real server on the big synthetic harness, in headless Chrome.

## Decisions

- Changing the limit needs no confirmation of its own: it goes through the same preview as every other change of a file.
- `Alt+1`…`Alt+9` moved on purpose: a number that does not match the menu cannot be learnt.

## Left

- Not seen in a running VS Code or JetBrains IDE.
- The Fix queue of a big harness is still one long list (424 rows in the synthetic one).
