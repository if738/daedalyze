# Security

Please do not report vulnerabilities in public issues. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on the repository page.

The report is answered within a week. A fix goes into a new release, and the advisory is
published once the release is out.

## In scope

Daedalyze reads untrusted repositories, so the guarantees it makes are the ones worth testing:

- Analysing a repository (`scan`, `lint`, `budget`, `drift`, `graph`, `report`, the server and
  the UI) executes nothing from it: no hooks, plugins or MCP servers. Two commands start something on the machine, and only
  after they have shown it and asked: `dz launch` and `dz budget --measure-mcp`.
- The harness is changed only by the commands and buttons listed in [Privacy and safety](docs/PRIVACY.md), only as previewed and
  confirmed, only inside the repository and never in `.git`.
- `trace import` stores no prompt text and no tool results; `dataset mine` redacts keys, tokens,
  credentials and e-mail addresses.
- The local server listens on 127.0.0.1 only, requires its session token, and refuses requests
  with a foreign `Host` or `Origin` header (DNS rebinding, cross-site requests).
- `dz run` keeps the vendor CLI in its Docker sandbox: an internal network with a proxy that
  allows only the vendor API, an empty home directory, credentials only in the environment.
  What the agent leaves is read without following a link out of the working copy or its home, so a link to a file
  of your machine brings its text neither into a grader nor to the judge.
- The commands of `script` graders run only in containers without network, credentials and capabilities, on copies. Neither the code of
  the agent nor a link it leaves reaches a file of your machine from there.
- Nothing goes over the network without an explicit option.

A way around any of these is a vulnerability.

## Supported versions

The newest release only, until 1.0.
