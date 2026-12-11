import { OpenHoursSchema } from "@app/shared";
import { t, type BotLanguage } from "./i18n/index.js";

export type WeekdayKey =
  | "sunday"
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday";

const ORDERED_WEEKDAYS: readonly WeekdayKey[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

const SUNDAY_FIRST_WEEKDAYS: readonly WeekdayKey[] = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const SHORT_WEEKDAY_TO_KEY: Record<string, WeekdayKey> = {
  Sun: "sunday",
  Mon: "monday",
  Tue: "tuesday",
  Wed: "wednesday",
  Thu: "thursday",
  Fri: "friday",
  Sat: "saturday",
};

export interface DaySchedule {
  open: string;
  close: string;
  closed?: boolean;
}

export type OpenHoursMap = Partial<Record<WeekdayKey, DaySchedule>>;

export interface NextOpeningInfo {
  dayKey: WeekdayKey;
  openTime: string;
  isToday: boolean;
}

export interface OpeningHoursStatus {
  isOpen: boolean;
  configured: boolean;
  currentDayKey: WeekdayKey;
  nextOpening: NextOpeningInfo | null;
}

function parseTimeToMinutes(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

function normalizeOpenHours(raw: unknown): OpenHoursMap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const parsed = OpenHoursSchema.safeParse(raw);
  if (parsed.success) {
    const entries = Object.entries(parsed.data).filter(([, val]) => val !== undefined);
    return entries.length > 0 ? (parsed.data as OpenHoursMap) : null;
  }

  // Tolerate partial maps containing valid weekday entries even if unrelated keys exist
  const candidate: OpenHoursMap = {};
  const record = raw as Record<string, unknown>;
  for (const day of ORDERED_WEEKDAYS) {
    const entry = record[day];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const e = entry as Record<string, unknown>;
      if (typeof e.open === "string" && typeof e.close === "string") {
        const openMins = parseTimeToMinutes(e.open);
        const closeMins = parseTimeToMinutes(e.close);
        if (openMins !== null && closeMins !== null) {
          candidate[day] = {
            open: e.open.trim(),
            close: e.close.trim(),
            closed: typeof e.closed === "boolean" ? e.closed : undefined,
          };
        }
      }
    }
  }
  return Object.keys(candidate).length > 0 ? candidate : null;
}

function getLocalDayAndMinutes(
  timezone: string,
  now: Date
): { dayIndex: number; dayKey: WeekdayKey; minutes: number } {
  const safeTimezone = timezone.trim() || "UTC";
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTimezone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
  }

  const weekdayPart = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const hour = hourRaw === 24 ? 0 : hourRaw;

  const dayKey = SHORT_WEEKDAY_TO_KEY[weekdayPart] ?? "monday";
  const dayIndex = SUNDAY_FIRST_WEEKDAYS.indexOf(dayKey);

  return {
    dayIndex: dayIndex >= 0 ? dayIndex : 1,
    dayKey,
    minutes: hour * 60 + minute,
  };
}

function isWithinDayShift(schedule: DaySchedule | undefined, nowMinutes: number): boolean {
  if (!schedule || schedule.closed) return false;
  const openMins = parseTimeToMinutes(schedule.open);
  const closeMins = parseTimeToMinutes(schedule.close);
  if (openMins === null || closeMins === null) return false;

  // Treat "HH:MM -> 00:00" as closing at midnight end of today (24:00) when open > 00:00
  if (closeMins === 0 && openMins > 0) {
    return nowMinutes >= openMins;
  }
  // Standard daytime shift (e.g. 09:00 -> 23:00)
  if (openMins < closeMins) {
    return nowMinutes >= openMins && nowMinutes < closeMins;
  }
  // Overnight shift starting today (e.g. 18:00 -> 02:00)
  if (openMins > closeMins) {
    return nowMinutes >= openMins;
  }
  // Equal open and close timestamps treat as closed
  return false;
}

function isWithinOvernightCarryover(prevSchedule: DaySchedule | undefined, nowMinutes: number): boolean {
  if (!prevSchedule || prevSchedule.closed) return false;
  const openMins = parseTimeToMinutes(prevSchedule.open);
  const closeMins = parseTimeToMinutes(prevSchedule.close);
  if (openMins === null || closeMins === null) return false;

  // Only shifts where close > 00:00 and close < open spill into the next morning
  return closeMins > 0 && closeMins < openMins && nowMinutes < closeMins;
}

/**
 * Evaluates whether a hotel is currently open in its configured IANA timezone
 * and computes the next scheduled opening day and time when closed.
 */
export function evaluateOpeningHours(
  rawOpenHours: unknown,
  timezone: string | undefined,
  now: Date = new Date()
): OpeningHoursStatus {
  const { dayIndex, dayKey, minutes } = getLocalDayAndMinutes(timezone ?? "UTC", now);
  const map = normalizeOpenHours(rawOpenHours);

  if (!map) {
    return {
      isOpen: true,
      configured: false,
      currentDayKey: dayKey,
      nextOpening: null,
    };
  }

  const todaySchedule = map[dayKey];
  const prevDayKey = SUNDAY_FIRST_WEEKDAYS[(dayIndex + 6) % 7];
  const prevSchedule = prevDayKey ? map[prevDayKey] : undefined;

  if (isWithinDayShift(todaySchedule, minutes) || isWithinOvernightCarryover(prevSchedule, minutes)) {
    return {
      isOpen: true,
      configured: true,
      currentDayKey: dayKey,
      nextOpening: null,
    };
  }

  // Find next opening time starting with later today, then up to 7 days ahead
  let nextOpening: NextOpeningInfo | null = null;
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidateKey = SUNDAY_FIRST_WEEKDAYS[(dayIndex + offset) % 7];
    if (!candidateKey) continue;
    const sched = map[candidateKey];
    if (!sched || sched.closed) continue;
    const openMins = parseTimeToMinutes(sched.open);
    const closeMins = parseTimeToMinutes(sched.close);
    if (openMins === null || closeMins === null || openMins === closeMins) continue;

    if (offset === 0) {
      if (minutes < openMins) {
        nextOpening = { dayKey: candidateKey, openTime: sched.open, isToday: true };
        break;
      }
      continue;
    }

    nextOpening = { dayKey: candidateKey, openTime: sched.open, isToday: false };
    break;
  }

  return {
    isOpen: false,
    configured: true,
    currentDayKey: dayKey,
    nextOpening,
  };
}

/**
 * Formats the hotel's weekly schedule in the customer's language for the closed reply.
 */
export function formatOpeningHoursSchedule(rawOpenHours: unknown, lang: BotLanguage): string {
  const map = normalizeOpenHours(rawOpenHours);
  if (!map) return "";

  const lines: string[] = [];
  for (const dayKey of ORDERED_WEEKDAYS) {
    const sched = map[dayKey];
    if (!sched) continue;
    const dayLabel = t(lang, `hours.days.${dayKey}`);
    if (sched.closed || sched.open === sched.close) {
      lines.push(`${dayLabel}: ${t(lang, "hours.dayClosed")}`);
    } else {
      lines.push(`${dayLabel}: ${sched.open} - ${sched.close}`);
    }
  }
  return lines.join("\n");
}

/**
 * Formats the complete localized closed-hotel reply with next opening info and schedule.
 */
export function buildClosedHotelMessage(params: {
  lang: BotLanguage;
  hotelName: string;
  openHours: unknown;
  status: OpeningHoursStatus;
}): string {
  const { lang, hotelName, openHours, status } = params;
  let nextOpenLine = t(lang, "hours.nextOpenUnknown");

  if (status.nextOpening) {
    if (status.nextOpening.isToday) {
      nextOpenLine = t(lang, "hours.nextOpenToday", {
        time: status.nextOpening.openTime,
      });
    } else {
      nextOpenLine = t(lang, "hours.nextOpenDay", {
        day: t(lang, `hours.days.${status.nextOpening.dayKey}`),
        time: status.nextOpening.openTime,
      });
    }
  }

  return t(lang, "hours.closed", {
    hotelName,
    nextOpenLine,
    schedule: formatOpeningHoursSchedule(openHours, lang),
  });
}
