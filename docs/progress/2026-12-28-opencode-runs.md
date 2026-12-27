# OpenCode: scenario runs (N5, step 5)

- `headless`: `opencode run` of 2.6.7 in the sandbox, with mocks, tool lists, the key of one provider, and the outcome from the database of the run.
- `runDetails`: the inputs of the tools and the cost, for the graders.
- Decision: version 2 only. The image has one version, and a repository with `versions: { opencode: 1 }` is refused with the reason, since version 1
  loads the same files differently.
- Decision: everything goes through `OPENCODE_CONFIG_CONTENT`. It outranks the files of the repository, so none of them is changed for a run.
- Decision: with a list of tools those that change nothing stay allowed, as an agent that may not read does no work.
- Decision: when the model is known, only the key and the host of its provider are open to the run. An unknown provider is refused.
- Decision: no price means no cost, not $0.00. The limits count such a run by its tokens or by past runs.
- Decision: OpenCode is no judge. Its CLI would keep every question among the sessions of the user and load their plugins.
- The sandbox image has one more CLI, so it is built anew once.
- How it was checked: runs in the real sandbox with a stand-in for the model: a free one, one with a list of tools, one with forbidden tools, a timeout, and
  mocks called directly and through `execute`; the real servers never started. With a wrong key the answer of the provider came back through the proxy.
- Not checked: a real model, a key that works, and every provider but Anthropic.
