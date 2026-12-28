/**
 * Tools whose sessions were in this repository, but whose files do not show it:
 * without a word they would look like tools Daedalyze does not know.
 */
import type { UsedVendor } from "@daedalyze/server/protocol";
import { useRpc } from "../api.ts";
import { copyLabel, useClipboard } from "../copy.ts";
import { plural } from "../format.ts";
import { vendorLabel } from "../labels.ts";
import { Button } from "../ui/index.ts";

function Used({ vendor, sessions, files }: UsedVendor) {
  const { copied, copy } = useClipboard();
  const line = `usedBy: [${vendor}]`;
  const used = `${vendorLabel(vendor)} was used here (${plural(sessions, "session")})`;
  if (files.length === 0)
    return <p className="dz-layernote">{used}, but it loads no file of this repository.</p>;
  return (
    <p className="dz-layernote">
      <span>
        {used} and reads {files.join(", ")}, but is not counted. To count it in, add{" "}
        <code>{line}</code> to <code>.daedalyze/config.yaml</code>.
      </span>{" "}
      {copy && (
        <Button kind="text" size="sm" onClick={() => copy(line)}>
          {copyLabel(copied, "Copy the line")}
        </Button>
      )}
    </p>
  );
}

export function UsedVendors() {
  const used = useRpc("workspace/used").data ?? [];
  return used.map((vendor) => <Used key={vendor.vendor} {...vendor} />);
}
