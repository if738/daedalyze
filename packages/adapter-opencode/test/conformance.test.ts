import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { adapter } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");

conformanceSuite(adapter, { fixture: join(fixtures, "opencode") });
// Files of Claude Code and Codex, which OpenCode reads in part.
conformanceSuite(adapter, { fixture: join(fixtures, "basic") });
// `~/.config/opencode` and an organization.
conformanceSuite(adapter, {
  fixture: join(fixtures, "opencode-user"),
  layers: ["managed", "user", "project", "local"],
});
// By the rules of version 1.
conformanceSuite(adapter, { fixture: join(fixtures, "opencode-v1") });
