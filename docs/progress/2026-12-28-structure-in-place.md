# 2026-12-28. Structure: groups open in their place, and the rest of the audit

The last part of the UX audit of the screen; the one before is in `2026-12-28-structure-links.md`.

## What changed

- **Opening a group** (`sim.ts`, `reheat` with `loose`): it gathers where its circle was. The other nodes feel no forces: they move off what grows
  over them, no farther than they have to. A link filter moves nothing.
- **Closing it** brings back the nodes and the view as they were before (`goBack`), also when groups inside it were opened since. The view stays
  when the user moved it in between, and the nodes stay when one was dragged or the data changed.
- **Lines go around the lists** (`around` in `GraphCanvas.tsx`): a line that would cross the names of an open list passes its corners, on the
  shortest way that runs into few nodes. Only a link of a row itself goes in.
- **The outline is a tree** (`role="tree"`): one stop of the Tab key, arrows, Home, End, Enter; arrow down in the filter goes into it. Before, a
  tree of 228 rows took 257 stops.
- **The table** has the filter of the outline, sorts by its columns, and shows 100 rows at a time.
- **Handing work on**: the arrow at a node is bigger and says what it is for. The details say why the main agent, or a component from outside the
  repository, has none.
- **Words**: "Group of Claude Code" instead of "Kind"; "460 items as 16 nodes" instead of "16 nodes of 460 items".
- The dots along the used links stop after 5 s. No red line under the header after a click on the graph.

## How checked

- In headless Chrome on repositories with 460 and 1,148 components, positions before and after. Opening Skills moves 10 of 15 other nodes, 59 at
  most (before: all 15, up to 159). After closing, every node and the zoom are where they were (before: up to 217 off, zoom 0.74 to 0.50).
- With 159 nodes and a list of 137 rows drawing a frame takes about 4 ms.
- `packages/ui/test/graph.test.tsx`.

## Left

- A list of 137 rows needs room: its neighbours still move by its size.
- Not seen: the panel inside a real IDE, a touch screen, a screen reader, links that sessions used.
