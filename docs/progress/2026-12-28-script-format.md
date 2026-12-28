# Checking the result with code, step 1: the format (I19)

- **The format.** A scenario can hold `script: <command>`, or `script: { run, files, cwd, timeout_seconds, image }`, and beside `fixture` a directory
  `solution`. Two checks are the same command when these five fields are equal; name and weight do not count.
- **Not run yet.** The grader answers "unknown: not run" and stays out of the score. `dz dataset validate` calls every command an error for now, so
  `dz run`, `dz prove` and the Tests screen refuse as before, and nobody pays for runs that cannot decide. `dz run` prints no warnings, so
  a warning would not have been enough. The error goes away with step 3; a changelog entry comes with it too.
- **`dz dataset validate`** checks that the directories exist in the repository, hold only regular files, at most 500 and 20 MB, and lie in `.daedalyze/`, where
  the agent does not see them. It also names two checks with one label, because results are added up by label, and a solution that nothing tries.
- **Links are refused**, in the directory and on the way to it: a link would bring a file from outside the repository into the container, or
  lead nowhere there.
- **The image name** may not start with `-`. It is an argument of `docker`, which would take `--privileged` or `-v/:/host` as an option.
- **Rule checks** refuse a command, also under `not`: they are graded in every run of every scenario.
