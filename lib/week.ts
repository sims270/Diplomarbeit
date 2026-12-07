import { dateToIso, isoToDate } from '@/lib/dateFormat';

/**
 * Kalenderwochen für die Wochenübersicht (app/chef/week.tsx). Gerechnet wird
 * mit ISO-Daten 'YYYY-MM-DD' in Ortszeit; eine Woche beginnt am Montag.
 */

export function addDaysIso(iso: string, days: number): string {
  const date = isoToDate(iso);
  date.setDate(date.getDate() + days);
  return dateToIso(date);
}

/** Der Montag der Woche, in der der Tag liegt. */
export function mondayOf(iso: string): string {
  const date = isoToDate(iso);
  const weekday = (date.getDay() + 6) % 7; // Mo = 0 … So = 6
  return addDaysIso(iso, -weekday);
}

/** Die sieben Tage ab Montag. */
export function daysOfWeek(monday: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDaysIso(monday, index));
}

/** Kalenderwoche nach ISO 8601 (die Woche mit dem ersten Donnerstag ist KW 1). */
export function isoWeekNumber(iso: string): number {
  const thursday = isoToDate(addDaysIso(mondayOf(iso), 3));
  const firstOfYear = new Date(thursday.getFullYear(), 0, 1);
  const dayOfYear = Math.round((thursday.getTime() - firstOfYear.getTime()) / 86_400_000);
  return Math.floor(dayOfYear / 7) + 1;
}
