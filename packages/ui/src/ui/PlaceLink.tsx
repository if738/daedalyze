import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from "react";
import { formatPlace } from "../location.ts";
import { type Place, useUi } from "../store.ts";

/** A plain click, not one that asks the browser for a new tab or window. */
export const isPlainClick = (e: MouseEvent): boolean =>
  e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

/**
 * A link to a place of the UI. It goes there as `navigate` does, and is a real link for the rest:
 * Ctrl+click opens another tab, the menu of the browser copies its address, a screen reader
 * says that it leads elsewhere. `onGo` runs before the move (a filter of the list to open);
 * with `go` the move is the caller's own.
 */
export function PlaceLink({
  place,
  className = "dz-link dz-textbtn",
  onGo,
  go,
  children,
  ...rest
}: {
  place: Place;
  onGo?: () => void;
  go?: () => void;
} & Omit<ComponentPropsWithoutRef<"a">, "href" | "onClick">) {
  return (
    <a
      {...rest}
      href={`#${formatPlace(place)}`}
      className={`dz-place ${className}`}
      onClick={(e) => {
        if (!isPlainClick(e)) return;
        e.preventDefault();
        onGo?.();
        if (go) go();
        else useUi.getState().navigate(place);
      }}
    >
      {children}
    </a>
  );
}

/** A link in the dress of a `Button`. */
export function LinkButton({
  kind = "primary",
  size = "md",
  children,
  ...rest
}: {
  kind?: "primary" | "secondary" | "text";
  size?: "md" | "sm";
  children: ReactNode;
} & Omit<ComponentPropsWithoutRef<typeof PlaceLink>, "className">) {
  return (
    <PlaceLink
      {...rest}
      data-kind={kind}
      data-size={size === "sm" ? "sm" : undefined}
      className={
        kind === "text"
          ? "dz-link dz-textbtn"
          : `dz-btn dz-motion ${kind === "primary" ? "dz-primary" : "dz-secondary"}`
      }
    >
      {children}
    </PlaceLink>
  );
}
