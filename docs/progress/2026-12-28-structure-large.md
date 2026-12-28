# 2026-12-28. Structure stays readable with hundreds of nodes

## What changed

- **Layout** (`packages/ui/src/screens/graph/sim.ts`): the forces act within a group, and to the outside a group is one body. Before, every
  node pushed every other one, and a file with links to a hundred open documents was pulled by a hundred springs at once: groups that nobody
  touched grew without end.
- **View** (`GraphCanvas.tsx`): opening a group no longer fits the whole graph. The view keeps the zoom and the place, and moves only as far as
  the opened group needs. The same for a node picked in the outline. Opening the details or a refresh does not move it either.
- **Links** (`hierarchy.ts`, `bundled`): five or more links of one kind into an open group with more than 12 nodes are one line to its rim.
  They are drawn one by one when the node at their end is hovered or selected.
- **Names** that do not fit are left out, single nodes first.
- A group that opens gathers around a node that somebody put somewhere. A group that was there stays where it was.

After a UX audit of the screen (26 of 40 by Nielsen's heuristics, 34 findings), five of the findings:

- **Names in big groups**: more than 12 components side by side stand in a list, in columns, with the name beside the circle. From afar a name
  is cut in the middle, then stands at every second line, every third. A name can be clicked like its circle; dragging it moves the view.
- **Dragging** a node no longer wakes the whole layout: only what the node lies on moves off it, and comes back when the node has passed. In a
  list the row below a dropped one takes the cell that was left.
- **The way back**: open groups, the selection, the positions and the view are kept in `layoutState.ts` while the page lives.
- **Escape** lets go of the selection wherever the focus is, and the focus goes to the row in the outline, also after **Close**.
- **The outline** scrolls to what is picked on the graph.

## How checked

- On a generated repository with 460 components in headless Chrome. Radius of the untouched group "Claude Code" while others open, before and
  after: 16 nodes 107 / 140, 165 nodes 3378 / 161, 224 nodes 5940 / 162.
- In Chrome, 159 nodes: after **Fit** every second line of the list has its name (before: none of 137 files). Back from a component page and
  from the table the picture is the same to the pixel. Opening a list of 131 files: 17 ms a frame, 19 at most. On 9 nodes, dragging one moves
  no other (before: all of them, by 75-229 px).
- `packages/ui/test/graph.test.tsx`: a big group beside others, a group with a placed node, folded links, the end of a line at a rim, the list,
  dragging, Escape, the focus, the way back, the scroll of the outline.
- Live uses the same layout without groups: its positions are the same to the last digit.

## Decisions

- Groups are not closed on their own when others open. What is open is the choice of the user.
- **Collapse all** and **Reset** fit the view, since they change everything.

## Left

- Not tried in the IDE shells.
- A reload still starts anew.
- Pinch with two fingers is covered by a test with made up pointers, not tried on a touch screen.
- The search of the header still opens the page of a component; from there **Show in Structure** leads to the graph.
- See `2026-12-28-structure-find-and-zoom.md` for the next findings of the audit.
