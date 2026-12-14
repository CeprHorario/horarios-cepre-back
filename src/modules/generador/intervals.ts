/** Minutos desde medianoche. Los extremos se interpretan como [inicio, fin). */
export interface TimeInterval {
  readonly weekday: string;
  readonly startMinute: number;
  readonly endMinute: number;
}

export function overlaps(a: TimeInterval, b: TimeInterval): boolean {
  return (
    a.weekday === b.weekday &&
    a.startMinute < b.endMinute &&
    b.startMinute < a.endMinute
  );
}

export function covers(
  intervals: readonly TimeInterval[],
  target: TimeInterval,
): boolean {
  let cursor = target.startMinute;
  for (const item of intervals
    .filter((i) => i.weekday === target.weekday)
    .sort((a, b) => a.startMinute - b.startMinute)) {
    if (item.startMinute > cursor) break;
    if (item.endMinute > cursor) cursor = item.endMinute;
    if (cursor >= target.endMinute) return true;
  }
  return false;
}

export function normalizeIntervals<T extends TimeInterval>(
  intervals: readonly T[],
): T[] {
  const result: T[] = [];
  for (const item of [...intervals].sort(
    (a, b) =>
      a.weekday.localeCompare(b.weekday) || a.startMinute - b.startMinute,
  )) {
    const previous = result.at(-1);
    if (
      previous &&
      previous.weekday === item.weekday &&
      item.startMinute <= previous.endMinute
    ) {
      result[result.length - 1] = {
        ...previous,
        endMinute: Math.max(previous.endMinute, item.endMinute),
      };
    } else result.push({ ...item });
  }
  return result;
}
