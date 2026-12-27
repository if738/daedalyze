import { useEffect, useState } from "react";

const SHOWN_MS = 2_500;

/** `failed`: the browser refused, as it does without the focus or in some frames. */
export type Copied = "copied" | "failed" | undefined;

/**
 * Puts a text on the clipboard and says how it went, for a moment. `copy` is absent where there is
 * no clipboard.
 */
export function useClipboard(): { copied: Copied; copy?: (text: string) => void } {
  const [copied, setCopied] = useState<Copied>();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) return { copied };
  return {
    copied,
    copy: (text) =>
      void clipboard.writeText(text).then(
        () => setCopied("copied"),
        () => setCopied("failed"),
      ),
  };
}

/** The word on the button. */
export const copyLabel = (copied: Copied, label = "Copy"): string =>
  copied === "copied" ? "Copied" : copied === "failed" ? "Could not copy" : label;

/** The same for screen readers. */
export const copyStatus = (copied: Copied, what: string): string =>
  copied === "copied"
    ? `Copied ${what}`
    : copied === "failed"
      ? `Could not copy ${what}: the browser refused`
      : "";
