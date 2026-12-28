# Preparing a run on Codex no longer writes through a link out of the copy

- **The bug.** Before a run on Codex, `prepare` takes `mcp_servers` out of `.codex/config.toml` of the working copy. A copy keeps links that lead out
  of the repository, so with `.codex` or the file itself linked to, say, the dotfiles of the user, the servers were deleted from the real file.
  A run must never write to anything but its copy. Found while reading the code for `2026-12-28-safe-read.md`, then reproduced with a test.
- **The fix.** A config behind such a link is left alone. In the sandbox the link leads nowhere, so Codex reads no servers from it either.
- **Copilot CLI** writes to agent files in the same step, but its parser skips links that lead out, so it was not affected; a test now holds that.
- **Checked**: the test fails on the old code and passes on the new, with a link to the directory (Windows, Linux) and to the file (Linux).
