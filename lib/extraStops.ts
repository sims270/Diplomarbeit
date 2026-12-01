import { isoToGerman } from '@/lib/dateFormat';
import { escapeHtml, fieldRow, formatTimeWindow, lines } from '@/lib/pdfLayout';

/**
 * Weitere Lade- bzw. Entladestelle eines Auftrags, zusätzlich zur ersten:
 * Firma, Adresse und Termin. Gespeichert als JSON-Liste in
 * extra_loading_stops bzw. extra_unloading_stops (orders und
 * external_orders, siehe supabase/migrations/20261201110000_extra_stops.sql).
 *
 * Die Firma ist freiwillig: Leer heißt dieselbe Firma wie bei der ersten
 * Stelle (companyOf). Stellen, die vor dem Firmenfeld gespeichert wurden,
 * haben keine und gelten deshalb weiter richtig.
 */
export interface ExtraStop {
  /** Leer = dieselbe Firma wie bei der ersten Stelle. */
  company: string;
  address: string;
  /** ISO 'YYYY-MM-DD' oder leer. */
  date: string;
  timeFrom: string;
  timeUntil: string;
}

export const emptyStop = (): ExtraStop => ({
  company: '',
  address: '',
  date: '',
  timeFrom: '',
  timeUntil: '',
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Aus der Datenbank (jsonb) lesen; Unbrauchbares fällt weg. */
export function parseStops(value: unknown): ExtraStop[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item: Record<string, unknown>) => ({
      company: text(item.company),
      address: text(item.address),
      date: text(item.date),
      timeFrom: text(item.timeFrom),
      timeUntil: text(item.timeUntil),
    }));
}

/** Zum Speichern: getrimmt, ganz leere Stellen fallen weg. */
export function cleanStops(stops: ExtraStop[]): ExtraStop[] {
  return stops
    .map((stop) => ({
      company: (stop.company ?? '').trim(),
      address: stop.address.trim(),
      date: stop.date.trim(),
      timeFrom: stop.timeFrom.trim(),
      timeUntil: stop.timeUntil.trim(),
    }))
    .filter(
      (stop) => stop.company || stop.address || stop.date || stop.timeFrom || stop.timeUntil
    );
}

/** Die Firma der Stelle, sonst die der ersten Stelle. */
export function companyOf(stop: ExtraStop, firstCompany: string): string {
  return (stop.company ?? '').trim() || firstCompany.trim();
}

/** Termin wie bei der ersten Stelle: "01.12.2026, von 08:00 bis 10:00 Uhr". */
export function formatStopTermin(stop: ExtraStop): string {
  const date = stop.date ? isoToGerman(stop.date) : '';
  const window = formatTimeWindow(stop.timeFrom, stop.timeUntil);
  return [date, window].filter(Boolean).join(', ');
}

/**
 * Zeilen für den Transportauftrag (lib/ownOrderPdf.ts,
 * lib/transportauftragPdf.ts): je weitere Stelle "2. Ladetermin" fett und
 * darunter "2. Ladestelle" mit Firma und Adresse, im selben Raster wie die
 * erste Stelle.
 */
export function extraStopsPdfRows(
  stops: ExtraStop[],
  kind: 'loading' | 'unloading',
  firstCompany: string
): string {
  const word = kind === 'loading' ? 'Lade' : 'Entlade';
  return cleanStops(stops)
    .map((stop, index) => {
      const n = index + 2;
      const place = [companyOf(stop, firstCompany), stop.address]
        .map((part) => part.trim())
        .filter(Boolean)
        .map(lines)
        .join('<br/>');
      return (
        fieldRow(`${n}. ${word}termin:`, escapeHtml(formatStopTermin(stop)), { gap: 1, bold: true }) +
        fieldRow(`${n}. ${word}stelle:`, place, { gap: 1 })
      );
    })
    .join('\n');
}
