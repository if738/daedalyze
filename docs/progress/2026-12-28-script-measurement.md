# The first real measurement with code as the judge (I19)

- **The question.** On 2026-12-25 a model said that `test-driven-development` helps: 1.00 with it, 0.25 without it. Its criteria asked for an automated test, so
  that is what it measured. Now: is the code itself more often right?
- **The setup.** The same four tasks for `http-server` with the same prompts, the same skill with the start text of its plugin, the same model
  (claude-sonnet-5-5, Claude Code 2.1.358). There was no judge. A run passed when hidden tests found everything the prompt asks for and the 42 test files the project had
  before still passed. Whether the agent wrote tests did not count. The rules were written down before the first paid run.
- **The result: no difference shown.** 40 runs, $4.08, p = 0.45.

| Task                             | With the skill | Without it | Cost of a run, with and without |
| -------------------------------- | -------------: | ---------: | ------------------------------: |
| A footer for the directory list  |         5 of 5 |     5 of 5 |                    $0.10, $0.04 |
| `--nosniff`                      |         3 of 5 |     5 of 5 |                    $0.20, $0.13 |
| `--robots-noindex`               |         5 of 5 |     5 of 5 |                    $0.17, $0.12 |
| `.dockerignore`, no skill needed |         5 of 5 |     5 of 5 |                    $0.03, $0.02 |

- The skill was called in 15 of 15 runs that should call it and in 0 of 5 others. On the three features a run with it cost 1.6 times as much and took 1.7 times as long.
- **The two failures with the skill** are too few to say that it does harm. Their code is not known: Daedalyze stores no code, and the output of the checks was not
  saved, which was a mistake of ours. In the log of tool calls these two are the only ones of the ten `--nosniff` runs that never name `lib/http-server.js`, the file that
  passes an option of the command line on to the core. A solution without that file, tried afterwards, sets the header when the core is used directly and never when the
  command is, and the check refuses it. That fits, but it is a guess.
- **What it does not show.** With four tasks and five runs a difference smaller than about 0.5 can go unseen. The tasks are small, and the model solves most of them anyway. The skill may
  help with harder ones, and tests have a use of their own that this does not measure.
- **The checks were tried first**, for free: `dz dataset check`, and 26 solutions, 8 right and 18 wrong. They found two faults in the checks: one wrong solution passed, and a test of
  the project failed at random, most likely because `http-server` drops a connection after 120 ms of silence. Since then a test of the project counts as broken only when it fails three times in a row.
- A pilot of 8 runs ($0.88) came before; all passed, nothing was changed after it, and it is not in the numbers.
- **For authors of checks:** on Windows and macOS the copy in `/work` lies on the host, and reading many small files there is slow. Copying it to `/tmp` first cut a check from
  23 to 12 seconds.
- Left: the release. The Action has not run on GitHub with a `script` scenario.
