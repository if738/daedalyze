# Checking the result with code, step 3: the commands in runs (I19)

- **`script` graders decide runs** in `dz run`, `dz prove` and `dz optimize --verify`. The commands run after the evidence of the agent is read and
  before the judge, so what they write is never taken for the agent's work.
- **Tried before anything is paid for**: on the untouched code, on the solution of the scenario, and on the starting copy of every other side of a
  comparison. A command that cannot run, or fails on its own solution, stops the start. One that passes without any work, or already differs
  between the sides, gives a warning. `dz dataset check` does this without an agent.
- **Files, solutions and images are fixed at the start**: the files are copied, and a digest of the command, its files and its image is kept with each
  verdict. An edit in the middle of a batch changes nothing.
- **Three commands in a row that docker does not start stop the batch**, like a judge that does not answer.
- **The output is stored nowhere.** `--show-output` prints the end of it, without secrets and paths of the user.
- **The duration of a run is now that of the agent alone**, so the checks do not make an agent look slow.
- The **Tests** screen refuses scenarios with commands until it tries them first too (step 4).
- Checked with a scripted vendor: `dz prove` says "helps", "no difference" and "harms" on nothing but exit codes. The whole path also ran with real docker,
  and `dz dataset check` by hand on Windows. No run of a real agent was paid for; that measurement is step 5.
