import { formatDateRange, isInvalidDateRange } from '@/lib/dateFormat';
import {
  escapeHtml,
  formatTimeWindow,
  lines,
  pdfRow,
  type PdfRow,
  withAustriaCode,
} from '@/lib/pdfLayout';

/**
 * Weitere Lade- bzw. Entladestelle eines Auftrags, zusätzlich zur ersten:
 * Firma, Adresse, Termin, Ladegut und Referenz. Gespeichert als JSON-Liste in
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
  /** Letzter Tag eines Zeitraums, ISO oder leer = nur "date". */
  dateUntil: string;
  timeFrom: string;
  timeUntil: string;
  /** Ladegut dieser Stelle; leer = keins angegeben. */
  cargo: string;
  /** Referenz dieser Stelle (z. B. Lade- oder Entladenummer); leer = keine. */
  reference: string;
}

export const emptyStop = (): ExtraStop => ({
  company: '',
  address: '',
  date: '',
  dateUntil: '',
  timeFrom: '',
  timeUntil: '',
  cargo: '',
  reference: '',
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
      dateUntil: text(item.dateUntil),
      timeFrom: text(item.timeFrom),
      timeUntil: text(item.timeUntil),
      cargo: text(item.cargo),
      reference: text(item.reference),
    }));
}

/** Zum Speichern: getrimmt, ganz leere Stellen fallen weg. */
export function cleanStops(stops: ExtraStop[]): ExtraStop[] {
  return stops
    .map((stop) => ({
      company: (stop.company ?? '').trim(),
      address: stop.address.trim(),
      date: stop.date.trim(),
      dateUntil: (stop.dateUntil ?? '').trim(),
      timeFrom: stop.timeFrom.trim(),
      timeUntil: stop.timeUntil.trim(),
      cargo: (stop.cargo ?? '').trim(),
      reference: (stop.reference ?? '').trim(),
    }))
    .filter(
      (stop) =>
        stop.company ||
        stop.address ||
        stop.date ||
        stop.dateUntil ||
        stop.timeFrom ||
        stop.timeUntil ||
        stop.cargo ||
        stop.reference
    );
}

/**
 * Firma aus der Auswahlliste in eine weitere Stelle übernehmen — wie bei der
 * ersten Stelle samt Adresse; ohne hinterlegte Adresse bleibt die alte stehen.
 * `field` sagt, aus welcher Liste gewählt wurde: 'loadingCompany' für die
 * Ladestellen, sonst die Entladestellen.
 */
export function pickStopCompany<
  T extends { extraLoadingStops: ExtraStop[]; extraUnloadingStops: ExtraStop[] },
>(
  form: T,
  field: string,
  index: number,
  option: { name?: string; value?: string; address: string }
): Partial<T> {
  const key = field === 'loadingCompany' ? 'extraLoadingStops' : 'extraUnloadingStops';
  const name = option.value ?? option.name ?? '';
  const stops = form[key].map((stop, i) =>
    i === index ? { ...stop, company: name, address: option.address || stop.address } : stop
  );
  return { [key]: stops } as Partial<T>;
}

/** Die Firma der Stelle, sonst die der ersten Stelle. */
export function companyOf(stop: ExtraStop, firstCompany: string): string {
  return (stop.company ?? '').trim() || firstCompany.trim();
}

/** Termin wie bei der ersten Stelle: "01.12.–02.12.2026, von 08:00 bis 10:00 Uhr". */
export function formatStopTermin(stop: ExtraStop): string {
  const date = formatDateRange(stop.date, stop.dateUntil);
  const window = formatTimeWindow(stop.timeFrom, stop.timeUntil);
  return [date, window].filter(Boolean).join(', ');
}

/**
 * Zeilen für den Transportauftrag (lib/ownOrderPdf.ts,
 * lib/transportauftragPdf.ts): je weitere Stelle "2. Ladetermin" fett und
 * darunter "2. Ladestelle" mit Firma und Adresse, im selben Raster wie die
 * erste Stelle.
 */
export function extraStopsPdfGroups(
  stops: ExtraStop[],
  kind: 'loading' | 'unloading',
  firstCompany: string
): PdfRow[][] {
  const word = kind === 'loading' ? 'Lade' : 'Entlade';
  return cleanStops(stops).map((stop, index) => {
    const n = index + 2;
    const place = [companyOf(stop, firstCompany), withAustriaCode(stop.address)]
      .map((part) => part.trim())
      .filter(Boolean)
      .map(lines)
      .join('<br/>');
    // Referenz und Ladegut nur, wenn eingetragen — ältere Stellen haben keine.
    // Eine Gruppe: Termin, Stelle, Referenz und Ladegut einer Stelle werden
    // nicht auf zwei Seiten getrennt.
    return [
      pdfRow(`${n}. ${word}termin:`, escapeHtml(formatStopTermin(stop)), { gap: 1, bold: true }),
      pdfRow(`${n}. ${word}stelle:`, place, { gap: 1 }),
      ...(stop.reference ? [pdfRow(`${n}. Referenz:`, lines(stop.reference), { gap: 1 })] : []),
      ...(stop.cargo ? [pdfRow(`${n}. Ladegut:`, lines(stop.cargo), { gap: 1 })] : []),
    ];
  });
}

/**
 * Liegt irgendwo im Auftrag "bis" vor dem ersten Tag — bei der ersten Lade-
 * oder Entladestelle oder einer weiteren? Dann speichern die Formulare nicht
 * (die Datenbank würde es bei der ersten Stelle ohnehin ablehnen).
 */
export function hasInvalidDateRange(order: {
  loadingDate: string;
  loadingDateUntil?: string;
  unloadingDate: string;
  unloadingDateUntil?: string;
  extraLoadingStops: ExtraStop[];
  extraUnloadingStops: ExtraStop[];
}): boolean {
  return (
    isInvalidDateRange(order.loadingDate, order.loadingDateUntil) ||
    isInvalidDateRange(order.unloadingDate, order.unloadingDateUntil) ||
    [...order.extraLoadingStops, ...order.extraUnloadingStops].some((stop) =>
      isInvalidDateRange(stop.date, stop.dateUntil)
    )
  );
}
