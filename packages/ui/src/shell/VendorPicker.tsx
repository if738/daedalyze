import type { Creates } from "@daedalyze/server/protocol";
import { vendorLabel } from "../labels.ts";
import { FieldGroup } from "./fields.tsx";

/** For which vendors something new is made. */
export function VendorPicker({
  creates,
  vendors,
  onPick,
}: {
  creates: readonly Creates[];
  vendors: readonly string[];
  onPick: (vendors: string[]) => void;
}) {
  return (
    <FieldGroup name="vendors" legend="For">
      {creates.map(({ vendor }) => (
        <label key={vendor}>
          <input
            type="checkbox"
            checked={vendors.includes(vendor)}
            onChange={(e) =>
              onPick(
                creates
                  .map((c) => c.vendor)
                  .filter((v) => (v === vendor ? e.target.checked : vendors.includes(v))),
              )
            }
          />
          {vendorLabel(vendor)}
        </label>
      ))}
    </FieldGroup>
  );
}
