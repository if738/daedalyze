# 2026-12-27. The layout of Structure is kept (D4, third part)

## What changed

- A node of the graph stays where it is dragged. Before, it floated back.
- **Save layout** writes `.daedalyze/layout.json` (`packages/server/src/layout.ts`, method `structure/layout`): a line for each node that was moved,
  sorted by key.
- With the keyboard: arrow buttons and **Let it float** in the details of a node. **Reset** lets all nodes go.
- Removed components leave the file at the next save.

## How checked

- `packages/server/test/layout.test.ts`: one changed line for a move, removed components, the home directory, a broken file, the harness
  stays the same. `packages/ui/test/graph.test.tsx`: moving, saving, letting go.
- In headless Chrome against a real server and a temporary repository: two groups moved with buttons, one dragged with the mouse, saved, kept after
  a reload, reset, and a file with marks of a merge.

## Decisions

- Writing needs a button. A file of the repository that changes when somebody looks around would be noise in every pull request.
- Only moved nodes are saved, not the whole picture: a new component finds its place by itself, and two people seldom touch the same line.
- Components of the home directory are not saved. Their names would tell others what is on one person's computer.
- An open group has no place, since it is drawn around its members. The browser check found this: the buttons moved nothing there.

## Left

- A palette, and links drawn with the mouse: the last part.
