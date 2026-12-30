# Live has a look for the holidays

- New look Santa (`packages/ui/src/screens/live/looks/santa.ts`): the main agent is Santa in a wreath of fir, a subagent an elf, and every
  kind of component a thing of the holidays: a present, a snow globe, a bauble, a bell, a drum, a list, a letter. What nobody
  called yet is frozen and under snow. Reindeer pull sleighs along a string of lights while a call runs.
- It snows while the session works. Above the graph are northern lights, a village and the big tree, in the room that `head` leaves.
- A compaction is a blizzard: it takes the pages out of the list of Santa, rolls them into a snowball, and that bursts.
- Tools do not have the colour of their kind, but paper and ribbon by their key: they are many, and grey presents looked dull.
  The icon and the shape still say what they are, and their links keep the colour.
- Sound: song `santa` in `sound/score.ts` with four new voices (sleigh bells, a block of wood, wind, a laugh). A music box plays a tune of
  eight bars, written for this look and not a known carol, because the repository takes only own work. A click on the main agent plays
  a part of its own (`MAIN`), in which Santa laughs; in the other songs it sounds as every agent, as before.
- Checked: the rules for all looks in `live-looks.test.ts`, pictures of the sheet, of the compaction and of the demo session.
- The songs were rendered in headless Chrome, and their levels compared with Concert and Bunker; nobody has listened to it yet.
- Left: an ear for the sound, and a look at it in VS Code, in JetBrains and on a real session with a compaction.
