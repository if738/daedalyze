# Checking the result with code, step 4: the Tests screen and the other places (I19)

- **The Tests screen runs scenarios with commands.** The dialog lists them. After the start comes the phase `checking`: each is tried without the
  agent, and a broken one ends the batch before anything is paid for. The files of the checks, the solutions and own images are part of the id of a plan,
  so an edit after the plan was shown makes it stale.
- **What a command wrote is shown there only for the trial**, five lines, cleaned as in the terminal, and only from the memory of the server.
- **Found by trying it in a browser:** `npx eslnt` ends with 1, not with 127, so a typo looks like work that is still to be done. The terminal shows the
  output of such a check; the screen said nothing. Now it lists every check that has not been shown to pass.
- **`dz runs compare` says when a check changed** between two batches: its command, its files or its image. The image of the sandbox counts too, so a
  new version of Daedalyze can bring this note. Batches stored before have no digests, and nothing is said about them.
- **`dz prove` says what decided the cases**, also on the card and in Markdown: commands, how many of them are known to be passable, a model, or only
  patterns and files. Only cases scored on both sides count.
- **The GitHub Action needed no new input.** Its comment shows only the last message, so that one now names the broken checks and the reason instead of
  "see above". It does not hold any output.
- The texts for a person moved from the CLI to `packages/server/src/script-checks.ts`, so that the terminal and the screen say the same.
- Left: the docs for users and a measurement with a real agent (step 5). The Action was not run on GitHub with such a scenario.
