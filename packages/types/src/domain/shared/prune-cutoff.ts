const HOUR_MS = 60 * 60 * 1000;
const UNIT_MS: Record<string, number> = { h: HOUR_MS, d: 24 * HOUR_MS, w: 7 * 24 * HOUR_MS };

/**
 * Reads a prune cut-off: an age such as `90d`, `12w` or `36h`, counted back from `now`, or an ISO
 * 8601 date or date-time such as `2026-08-01` or `2026-08-01T00:00:00Z`. A date without a time is
 * midnight UTC; a date-time without an offset is the host's local time, as `Date` reads it.
 * Undefined when the value is neither, so the caller refuses it rather than prune to some other
 * instant. The CLI's `--before` and the SDK's `before` both read it here.
 *
 * Imports nothing, so the SDK bundle takes it without pulling in a service.
 */
export function parse_prune_cutoff(value: string, now: Date): Date | undefined {
  const trimmed = value.trim();
  const age = /^(\d+)([hdw])$/.exec(trimmed);
  if (age?.[1] !== undefined && age[2] !== undefined) {
    const unit_ms = UNIT_MS[age[2]] ?? 0;
    return valid_or_undefined(new Date(now.getTime() - Number(age[1]) * unit_ms));
  }
  const iso = ISO_DATE_OR_DATE_TIME.exec(trimmed);
  if (!iso || !is_calendar_date(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return undefined;
  return valid_or_undefined(new Date(trimmed));
}

/**
 * A date, or a date-time with an optional offset. Checked in full because `Date` also reads
 * forms such as `2026-03-01 12:00` or `2026-03-01 GMT+5`, each as some other instant.
 */
const ISO_DATE_OR_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** True when the day exists in that month; `Date` rolls `2026-02-30` over to March 2. */
function is_calendar_date(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** The date, or undefined when it is out of range, such as an age of `99999999999999d`. */
function valid_or_undefined(date: Date): Date | undefined {
  return Number.isNaN(date.getTime()) ? undefined : date;
}
