# Checking the result with code, step 2: the containers (I19)

- **Two containers for a command.** One lays a fresh copy of the result, with the solution and the files of the check over it, into an empty directory; the
  other runs the command there. So the exit code belongs to the command alone, and the host never reads what the agent left. Neither has a
  network or a key. `dockerScripts` does it, `scriptOutcome` gives the verdict. Nothing calls them yet: that is step 3.
- **The exit code comes from the state of the container**, not from the docker client, which returns 125 both when a container did not start and
  when the command ended with 125. A command that started always passes or fails; only docker or the user can make it unknown.
- **What the agent leaves cannot stop the laying.** Beyond links, pipes and unreadable files, which the spec had, directories without the
  right to write are opened where a file of the check has to go. A result that cannot be read at all fails, instead of being empty: a test
  runner finds nothing to fail in an empty directory. Laying has a limit of 120 s.
- **The time limit is for the command.** Killed right after a slow start, it is "the container took too long to start", not a failure of the agent.
- **Only a real docker showed it:** on Docker Desktop the mounted directory belongs to root, so `chmod` on it fails, and no check with files
  would have run on Windows. Hence `test/integration/script-containers.test.ts`, which runs wherever docker has Linux containers.
- **By the way:** on macOS and Linux a copy with directories without the right to write stayed in the temporary directory. `removeTemp` now
  gives the right back first.
- The sandbox image has a new script, so its tag changes and it is built once more.
