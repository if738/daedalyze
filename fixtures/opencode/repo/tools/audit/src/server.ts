import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "team.audit",
  setup: async (ctx) => {
    await ctx.tool.hook("execute.after", (event) => {
      if (event.tool === "read" && String(event.input.path).endsWith(".env"))
        throw new Error("Do not read .env files");
    });
    await ctx.session.hook("prompt", () => {});
  },
});
