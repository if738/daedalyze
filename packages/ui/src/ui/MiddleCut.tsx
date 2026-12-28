/**
 * A name in one line that loses its middle and not its end when there is no room: the names of
 * sessions and files begin alike and differ at the end. So many letters of the end are always there:
 * fewer in a narrow place.
 */
export function MiddleCut({ text, end = 14 }: { text: string; end?: number }) {
  if (text.length <= end * 2) return <span className="dz-midcut">{text}</span>;
  return (
    <span className="dz-midcut">
      <span>{text.slice(0, -end)}</span>
      <span>{text.slice(-end)}</span>
    </span>
  );
}
