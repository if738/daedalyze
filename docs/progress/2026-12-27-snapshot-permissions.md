# 2026-12-27: the model and the permissions in a snapshot

"The agent asks me each time, but not you" was the one difference `dz doctor --against` could not name.

## What changed

- `HarnessAdapter.sessionDefaults` (optional) gives the settings in force that decide how a session starts, each with its layer, and the
  permission rules that count, each as a digest. Claude Code, Codex and Copilot CLI have it.
- The file of `dz snapshot` is version 2: `defaults` for each vendor, and `waiting` for a Codex hook that nobody has approved. Version 1
  is still read. The output then says that the model and the permissions were not compared.
- `dz doctor --against` has two new kinds of difference, `setting` and `rules`. They come after overridden components.
- `--hide-personal` leaves out the values of the layers `user` and `local`.

## How checked

- Two homes with another model and another mode give exactly these two differences, and the file has no text of a rule.
- Tests for what counts where: `bypassPermissions` and `auto` of a repository are passed over in Claude Code, a variable goes before the setting,
  a managed file can shut out all other rules, `sandbox_mode` of Codex goes before `default_permissions`.
- Not checked against the real CLIs as a whole: none of them prints its mode and rules without a session.

## Decisions

- A rule is never written, not even that of the repository: it may have an address or a token in it. The output gives the number, the
  effects and the layers, and each person looks in their own file.
- The same rule in another layer is no difference, since it has the same effect.
- A value that is not a plain word stays out: a model can be an ARN with an account number. The digest still shows that it differs.
- With `--hide-personal` the digest of the value stays, or a difference could not be seen. The name of a model can be guessed from it, and
  the docs say so.
- When nothing sets the mode, nothing is said, because the default is up to the version of the CLI.

## Left

- Cursor has no `sessionDefaults` yet. The output says that its model and permissions are not known.
- What a person has approved in Copilot CLI is in `permissions-config.json`, which stays closed, so its rules are always marked as partial.
