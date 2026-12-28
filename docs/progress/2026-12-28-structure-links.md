# 2026-12-28. Structure: how the links look

The third part of the UX audit of the screen; the second is in `2026-12-28-structure-find-and-zoom.md`.

## What changed

- **Loads at start** and **References** no longer look the same. What the config loads is a stronger blue line with a filled arrow; what a file
  names, contains, matches, overrides or covers is the new relation `names`: thinner, gray-blue, an open arrow (`--dz-link-names`).
- **Contrast**: the colours of the links are mixed with the text colour and drawn less transparent. Orange, green and yellow of the light palette
  are darker (`theme.css`), which also shows in the icons and charts of the other screens.
- **Link filters** look like buttons: filled when on, an empty outline when off.
- **Cables**: three or more links between two open groups leave the one area and enter the other at one place, side by side by relation.
- **Tags at the edge** name the ends of the links of the node in focus that are off the screen, where the line crosses the edge. A click goes
  there. What finds no room is counted.
- The areas of open groups have a clearer edge. Small circles are easier to hit, and of two the nearer one counts. The number in a circle is
  11 px or more. The arrow under a name keeps its distance at every zoom. **Close group** is no longer a red button.

## How checked

- Contrast against the ground of the graph in the four themes, light and dark, for a line at its usual strength: 3.8 or more, for a dotted one
  3.2 or more (before: 2.4 and 1.7). In a crowd of links the lines are fainter on purpose.
- In headless Chrome on repositories with 9, 460 and 1,148 components, at 1440 and 1024 px, dark and light. With 159 nodes a frame takes about
  17 ms while zooming.
- `packages/ui/test/graph.test.tsx`.

## Left

- The outline as a tree with arrow keys (15), the table with a thousand rows (25), the smaller findings 16, 22, 27, 28, 32.
- Not seen: the panel inside a real IDE, a touch screen, links that sessions used.
