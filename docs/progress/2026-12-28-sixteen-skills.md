# Sixteen popular skills: are they called, and do three of them help

Claude Code 2.1.358 with claude-sonnet-5-6, cases and judge claude-opus-5-5, the released 0.5.0 of `dz`. 434 runs, $44.13 with the writing of the
cases; the cost of three runs that ran into the time limit is not known. The user had set a limit of $50.

## How

- A copy of a project per skill, with this skill and nothing else in its harness: `http-party/http-server` (0d3b7bb),
  `satnaing/shadcn-admin` (c69e365) for the skills about interfaces, `usebasejump/basejump` (7a1f95c) for Postgres.
- `dz dataset generate` wrote four cases where the skill should be used and two where it should not; all 96 were read before use.
- Called or not: `dz run --runs 3 --no-judge`, 288 runs, $25.70. The full test: `dz prove` on the four cases where it should be used, 5 runs per
  side, 120 runs, $14.31. The two others were left out, because no skill had been called there.
- Picked by installs on skills.sh, among skills that the model may call and that need no network and no browser. So `grill-me`,
  `grill-with-docs`, `improve-codebase-architecture`, `implement` and `to-spec` are missing: their author lets only the user start them.

## Called

| Skill                              | Source                                    | Called | Case by case (`pos`, `-2`, `-3`, `-4`) |
| ---------------------------------- | ----------------------------------------- | -----: | -------------------------------------- |
| `web-design-guidelines`            | `vercel-labs/agent-skills` 18e8440        |  12/12 | 3, 3, 3, 3                             |
| `supabase-postgres-best-practices` | `supabase/agent-skills` c9be0e9           |  12/12 | 3, 3, 3, 3                             |
| `brainstorming`                    | `obra/superpowers` 522986d                |  12/12 | 3, 3, 3, 3                             |
| `systematic-debugging`             | same                                      |  12/12 | 3, 3, 3, 3                             |
| `verification-before-completion`   | same                                      |  12/12 | 3, 3, 3, 3                             |
| `caveman-commit`                   | `juliusbrussee/caveman` 95227c7           |  11/12 | 3, 2, 3, 3                             |
| `domain-modeling`                  | `mattpocock/skills` a4351dd               |  10/12 | 3, 1, 3, 3                             |
| `code-simplification`              | `addyosmani/agent-skills` 702dac3         |  10/12 | 3, 1, 3, 3                             |
| `emil-design-eng`                  | `emilkowalski/skills` 3ee2f06             |  10/12 | 1, 3, 3, 3                             |
| `tdd`                              | `mattpocock/skills` a4351dd               |   9/12 | 3, 3, 0, 3                             |
| `code-review-and-quality`          | `addyosmani/agent-skills` 702dac3         |   9/12 | 0, 3, 3, 3                             |
| `frontend-design`                  | `anthropics/skills` 719bc4d               |   6/12 | 3, 3, 0, 0                             |
| `codebase-design`                  | `mattpocock/skills` a4351dd               |   5/12 | 0, 3, 2, 0                             |
| `vercel-react-best-practices`      | `vercel-labs/agent-skills` 18e8440        |   2/12 | 0, 0, 2, 0                             |
| `diagnosing-bugs`                  | `mattpocock/skills` a4351dd               |   0/12 | 0, 0, 0, 0                             |
| `security-audit`                   | `cloudflare/security-audit-skill` ff8913c |   0/12 | 0, 0, 0, 0                             |

- 0 of 96 runs called a skill where it should not be.
- The two that were never called do work: asked for by name, each was called (one run each).
- The three of superpowers had the text of `using-superpowers` as `CLAUDE.md`, since the plugin adds it at the start of every session. Without it, on the
  same four cases: `systematic-debugging` 0/12, `brainstorming` 12/12.

## Helps

| Skill                              | Verdict           | With it | Without it |       p | Cost of a run without the judge |
| ---------------------------------- | ----------------- | ------: | ---------: | ------: | ------------------------------- |
| `emil-design-eng`                  | helps             |    0.95 |       0.30 | < 0.001 | $0.093, without it $0.059       |
| `web-design-guidelines`            | helps in one case |    0.80 |       0.55 |   0.025 | $0.122, without it $0.117       |
| `supabase-postgres-best-practices` | no difference     |    1.00 |       0.95 |    1.00 | $0.102, without it $0.094       |

- `emil-design-eng`: without it the model kept `transition-all` and left out `prefers-reduced-motion`. One case is doubtful: it asks to animate a menu
  that the project animates already, and without the skill the agent changed nothing. Leaving it out gives 0.93 and 0.40.
- `web-design-guidelines`: the runs without it failed because findings had no line number, which the skill asks for and so does the criterion. It does
  not show that more or graver problems were found. One case failed on both sides for findings outside the three files it names.
- `supabase-postgres-best-practices`: three cases passed in every run on both sides, so they could not show a difference. Harder ones might.

## Left

- The criteria come from a model that has read the skill, so "helps" says that the skill does its job, not that the result is better in general.
- One skill at a time: how often one is called next to dozens of others is not measured.
- Nobody answered the questions that a skill asked, and packages could not be installed in the sandbox.
