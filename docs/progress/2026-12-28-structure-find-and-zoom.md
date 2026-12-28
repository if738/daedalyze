# 2026-12-28. Structure: filter, zoom and a middle width

The second part of the UX audit of the screen; the first is in `2026-12-28-structure-large.md`.

## What changed

- **Filter** above the outline, by words of the name or the path, also for what is in closed groups. The graph lights the found nodes and the
  closed groups that hold some. Enter goes to the next one and opens its groups, Shift+Enter to the one before, Escape clears the field.
- **Show in Structure** on the page of a component (`wanted` in `layoutState.ts`).
- **Zoom**: buttons on the graph, where **Fit** is now too, the keys `+`, `−`, `0` (off with the other single keys), two fingers on a touch
  screen, and a livelier step for two fingers on a touchpad.
- **1150 px and less**: the details lie over the right side of the graph, the outline keeps its size, and what is picked comes out from under
  them. At 900 px and less they follow under the graph, on a phone before the outline.
- **Add** folds to its heading; the browser remembers it.
- **Names**: long ones lose their middle and not their end; the outline tells the file on hover. A name of a group goes above it when it would
  lie on another node.
- A selection dims the rest less than the pointer does, since it stays for long.
- Escape also lets go of a node or a link that is being dragged. **Undo the reset** works when only groups were closed. Contents of a group are
  listed to the end on demand. The note about a refused link goes with the next try. "Open component page" is a link.

## How checked

- In headless Chrome at 1440, 1024, 820 and 420 px on a repository with 460 components. At 1024 px the outline stays 250 px wide and 230 px high
  with something picked (before: 220 and 110).
- `packages/ui/test/graph.test.tsx`, `packages/ui/test/refresh.test.tsx`.

## Left

- Colours and strokes of the links: done in `2026-12-28-structure-links.md`. The outline as a tree with arrow keys (15), the table with a thousand rows (25).
