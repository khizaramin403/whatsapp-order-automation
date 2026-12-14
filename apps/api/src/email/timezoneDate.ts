/**
 * Formats a Date as YYYY-MM-DD in the given IANA timezone.
 * Falls back to UTC if the timezone identifier is invalid.
 */
export function getDateKeyInTimezone(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);

    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;

    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fall back to UTC below
  }

  return date.toISOString().slice(0, 10);
}

function getTimezoneOffsetMs(utcDate: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(utcDate);

  const getNum = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");

  const year = getNum("year");
  const month = getNum("month");
  const day = getNum("day");
  const rawHour = getNum("hour");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = getNum("minute");
  const second = getNum("second");

  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtcMs - utcDate.getTime();
}

function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string
): Date {
  const approxUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
  const offset1 = getTimezoneOffsetMs(approxUtc, timeZone);
  const adjusted = new Date(approxUtc.getTime() - offset1);
  const offset2 = getTimezoneOffsetMs(adjusted, timeZone);
  if (offset2 !== offset1) {
    return new Date(approxUtc.getTime() - offset2);
  }
  return adjusted;
}

/**
 * Computes [start, end] UTC Dates covering the full calendar day `dateKey` (YYYY-MM-DD)
 * in the hotel's IANA timezone.
 */
export function getUtcRangeForLocalDate(
  dateKey: string,
  timeZone: string
): { start: Date; end: Date } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new Error(`Invalid dateKey format: ${dateKey}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  try {
    const start = zonedDateTimeToUtc(year, month, day, 0, 0, 0, 0, timeZone);
    const nextDayStart = zonedDateTimeToUtc(year, month, day + 1, 0, 0, 0, 0, timeZone);
    const end = new Date(nextDayStart.getTime() - 1);
    return { start, end };
  } catch {
    const start = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    const end = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    return { start, end };
  }
}
