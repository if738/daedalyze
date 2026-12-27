# 2026-12-27. Dragging on Structure (D4, last part)

## What changed

- The four Add buttons can be dragged onto the graph (`AddButton.tsx`). The form opens for the vendor under the pointer, and the new component stands
  where the button was dropped.
- A node whose text is in the repository has an arrow at its rim. Dragged to an agent it opens **Hand work to…** with that agent, or the step that
  is there already (`connect.ts`). Where it cannot go, the reason stands at the pointer and stays in the toolbar.

## How checked

- `packages/ui/test/graph.test.tsx`: who can take a link and why not, a drop on a vendor, beside the graph, Escape, a plain click.
- In headless Chrome against a real server and a temporary repository, with the mouse: a refused link, a link from a skill to an agent written
  into the skill, a hook dropped on Codex that is written for Codex alone and stands where it was dropped, and the saved layout.

## Decisions

- Pointer events instead of the drag and drop of the browser: a webview of an IDE keeps that for files. Not tried in the IDEs.
- A link has a handle of its own, since dragging a node already moves it.
- A finger does not drag the buttons, it scrolls the page. Tapping them works.
- Only hand-offs are drawn. No other link of the graph is a thing that one line between two nodes would set.

## Left

- Nothing of D4.
