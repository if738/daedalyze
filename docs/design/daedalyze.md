# Daedalyze: the brand theme of the UI

Graphite, a single red, condensed headings and the slant from the logo. The default theme
of the web interface (`daedalyze ui`), `data-theme="daedalyze"`. In the IDE extension the
default is `ide`, the editor's colors (`docs/design/calm.md`); there Daedalyze is optional.

The theme used to be called Redline: a black background, glow, hatching, cut corners, letterspaced
all caps. The old description is in the git history (`docs/design/redline.md`). A saved value
`redline` (browser, `?theme=`, the `daedalyze.theme` setting) opens Daedalyze.

## What makes the theme recognizable

1. **Red means "here" or "dead weight".** The current screen, selection, focus, the one primary
   action. A finding level is never red: an error is orange, with an icon and a word.
2. **The slant.** From the two bars of the logo: the line under the current screen, the section mark,
   the segments of the context bar, the color swatches. A block with text is never slanted or cut.
3. **Barlow Condensed is for names and numbers**, in sentence case. Everything that reads as a phrase
   uses the interface font.
4. **Component cards on Context.** The only layout difference from the other themes: a stripe in the
   kind's color on the left, a large name and the token count.
5. **Depth by a step of graphite and a soft shadow, light only where it says something.** A panel
   has `--dz-shadow-box`; a tile or card under the pointer `--dz-shadow-lift`. Light is for the line
   under the current screen (`--dz-glow-mark`), the main button (`--dz-glow-button`), what is live,
   the place a drop would go to, and the nodes of the graph (`--dz-node-glow`). Never for text, rows
   of a list or several things side by side. No textures and no cut corners.

## Palette

| Role                          | Value                                   |
| ----------------------------- | --------------------------------------- |
| page `--dz-bg`                | `#141315`                               |
| rails and header `--dz-panel` | `#1b1a1d`                               |
| card `--dz-card`              | `#242327`                               |
| menu `--dz-raised`            | `#2f2d32`                               |
| hover `--dz-hover`            | `#2b292e`                               |
| selection `--dz-selected`     | `#43191f`, white text                   |
| line, border                  | `#38353b`, `#4d4951`                    |
| text, secondary, captions     | `#f4f1ef`, `#cfc9c8`, `#aaa3a4`         |
| red: mark `--dz-accent`       | `#e8344a`                               |
| red text `--dz-accent-text`   | `#ff7480`                               |
| button `--dz-button`          | `#cc2338`, white text                   |
| link                          | `#f2c6c3`                               |
| error / warning / info / ok   | `#ff9559` `#f5c75c` `#7cc0f0` `#5fcf98` |

Contrast: captions are at least 5.5:1 and red text at least 5.2:1 on any surface, white on the
button 5.4:1, the red mark on the page 4.4:1 and on a menu 3.3:1 (the threshold for non-text elements is 3:1).

The steps between the surfaces are wide enough to see on an ordinary screen: page, rail, card, menu.
Charts start with a pale steel (`--dz-chart-1`), never with the red: a line of data is not "here" and not
"dead weight".

## Sizes

- One scale for every theme, `--dz-text-2xs` … `--dz-text-4xl`: 11, 12, 13, 14, 16, 20, 26, 36 and 46 px.
  No screen sets a size of its own; only a look of Live may.
- Page title 36 px / 700, large number 46 px, metrics 26 px, section 20 px, tabs 16 px, card name 20
  and 26 px. Tracking is close to zero.
- Corner radius 4 px on controls and 6 px on areas; buttons, chips and menus are as in Calm.

## CSS structure

- `packages/ui/src/brand.css` is the whole theme: tokens and differences. It is imported last.
- `theme.css`, `calm.css` and the screens' CSS are shared by all themes; they have no rules with a
  theme name, except the Context component rows in `calm.css` (`:not([data-theme="daedalyze"])`).
- `--dz-slant`: 1 in this theme, 0 in the others; every `skewX` is multiplied by it.
- A new component is written without regard to the theme. It goes into `brand.css` only if it is a name
  or a number (the `:is(…)` list with Barlow Condensed).
