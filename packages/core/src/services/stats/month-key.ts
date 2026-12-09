/** Formats a Date as its UTC "YYYY-MM" month, the key the stats aggregators group snapshots by. */
export function to_month_key(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}
