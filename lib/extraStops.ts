import { isoToGerman } from '@/lib/dateFormat';
import { escapeHtml, fieldRow, formatTimeWindow, lines } from '@/lib/pdfLayout';

/**
 * Weitere Lade- bzw. Entladestelle eines Auftrags, zusätzlich zur ersten.
 * Die Firma ist dieselbe wie bei der ersten Stelle, deshalb nur Adresse und
 * Termin. Gespeichert als JSON-Liste in extra_loading_stops bzw.
 * extra_unloading_stops (orders und external_orders, siehe
 * supabase/migrations/20261201110000_extra_stops.sql).
 */
export interface ExtraStop {
  address: string;
  /** ISO 'YYYY-MM-DD' oder leer. */
  date: string;
  timeFrom: string;
  timeUntil: string;
}

export const emptyStop = (): ExtraStop => ({ address: '', date: '', timeFrom: '', timeUntil: '' });

/** Aus der Datenbank (jsonb) lesen; Unbrauchbares fällt weg. */
export function parseStops(value: unknown): ExtraStop[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item: Record<string, unknown>) => ({
      address: typeof item.address === 'string' ? item.address : '',
      date: typeof item.date === 'string' ? item.date : '',
      timeFrom: typeof item.timeFrom === 'string' ? item.timeFrom : '',
      timeUntil: typeof item.timeUntil === 'string' ? item.timeUntil : '',
    }));
}

/** Zum Speichern: getrimmt, ganz leere Stellen fallen weg. */
export function cleanStops(stops: ExtraStop[]): ExtraStop[] {
  return stops
    .map((stop) => ({
      address: stop.address.trim(),
      date: stop.date.trim(),
      timeFrom: stop.timeFrom.trim(),
      timeUntil: stop.timeUntil.trim(),
    }))
    .filter((stop) => stop.address || stop.date || stop.timeFrom || stop.timeUntil);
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
  company: string
): string {
  const word = kind === 'loading' ? 'Lade' : 'Entlade';
  return cleanStops(stops)
    .map((stop, index) => {
      const n = index + 2;
      const place = [company, stop.address]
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
