/** So much of the end is always there. */
const TAIL = 14;

/**
 * A name in one line that loses its middle and not its end when there is no room: the names of
 * sessions and files begin alike and differ at the end.
 */
export function MiddleCut({ text }: { text: string }) {
  if (text.length <= TAIL * 2) return <span className="dz-midcut">{text}</span>;
  return (
    <span className="dz-midcut">
      <span>{text.slice(0, -TAIL)}</span>
      <span>{text.slice(-TAIL)}</span>
    </span>
  );
}
