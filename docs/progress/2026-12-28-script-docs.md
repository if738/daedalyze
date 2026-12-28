# Checking the result with code, step 5: the docs (I19)

- **`TESTING.md` has a section "Check the result with code"**: a whole example, the fields, the trial, an image for projects with dependencies, and what is easy to
  get wrong (pipes, `npm test` that the agent can change, a program that is not there yet).
- `README.md` shows `script` before `judge` and says that it is not tried with a real agent yet. `SPEC.md` has the outcomes and the reasons, and its open question
  about isolating these graders is closed. `PRIVACY.md` and `SECURITY.md` say where the commands run and what is kept.
- **The examples were run** with `dz dataset check` and real docker: the plain one, one with an image of its own (vitest and TypeScript, by `npx` and by a script of
  `package.json`), and one in Python with pytest. The output of the trial in the docs is from there.
- Left: a measurement with a real agent, and the release.
