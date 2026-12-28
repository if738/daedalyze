# 2026-12-28. Live: even frames, and looks that open faster

The user saw some looks lag. All 15 were measured in headless Chrome with a GPU, 2560x1440 at 165 Hz.

## What was wrong

- While one call ran or the agent thought, the next frame waited for a timer and then for the display. At 165 Hz the gaps came in turns after one
  and three frames of the display, and Classic drew 22 frames a second.
- Space computed its clouds, and OIIA its cats, on every choice of the look; OIIA also once for every colour of the rim.

## What changed

- `LiveCanvas.tsx` asks for every frame of the display and leaves out a fixed number of them (`paceOf` in `stage.ts`): none at 60 Hz, every second
  one at 120 to 200 Hz. On a slow computer drawing still takes half of the time at most. What happens is drawn with the next frame.
- The pixels of the clouds and of the cats are computed once per page (`space.ts`, `oiia.ts`). They are kept as numbers, so a lost graphics card does
  not take them. The noise of the clouds remembers the last cell; the picture is the same, byte by byte.

## How checked

- One call that runs for long, every look: the gaps are two frames of the display each, 82 frames a second. Before, Blocks and Bunker had one and
  three in turns, and Classic seven or eight. The load of Classic went from 2% to 6% of a core; that of the others is about the same.
- The longest frame while a look opens: Space 455 to about 70 ms, OIIA 544 to about 47 ms.
- `packages/ui/test/live-pace.test.tsx`: even gaps at 60, 120, 144, 165 and 240 Hz and on a slow computer; a cat is computed once.

## Left

- Bunker and Isles draw every room and island anew in every frame: 3.3 and 2.7 ms with 60 more tools. Pictures of what stands still, as Frogs has them,
  would help slow computers.
- Not measured: Opera GX, VS Code, JetBrains.
