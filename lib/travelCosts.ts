// Reisekosten der eigenen Fahrer: Was der Fahrer auf den Zettel schreibt
// (Datum, Inland von/bis, Grenze, Land, Ausland von/bis), rechnet diese
// Datei in Tagesgeld und Nächtigung um.
//
// lib/travelCosts.ts und supabase/functions/_shared/travel-costs.ts sind
// IDENTISCH: Die App zeigt dem Chef dieselben Beträge, die der Excel-Export
// schreibt. Bei Änderungen beide Dateien gleich halten (und die
// Dashboard-Fassung von export-travel-costs).
//
// Die Regeln sind aus der Oktober-Tabelle des Chefs abgeleitet. Passt ein
// Betrag nicht, überschreibt ihn der Chef in der App; die Überschreibung gilt
// dann statt des berechneten Werts.
//
//   * Gezählt wird je angefangene Stunde, höchstens 12 Stunden am Tag.
//   * Eine Stunde ist ein Zwölftel des Tagessatzes (Inland 27,60 € → 2,30 €).
//   * Ausland zuerst: Die Stunden im Ausland werden nach dem Satz des Landes
//     bezahlt, das Inland bekommt den Rest bis 12. Beispiel 27.10.: 20 Stunden
//     unterwegs, davon 11 in Deutschland → 11 Std. Deutschland, 1 Std. Inland.
//   * Die Sätze ändern sich jährlich. Jeder Tag wird mit dem Satz gerechnet,
//     der an diesem Tag galt (valid_from), damit alte Monate beim erneuten
//     Export gleich bleiben.
//   * Nächtigung: wenn der Fahrer um 24:00 noch unterwegs ist, nach dem Land,
//     in dem er dann ist. Nicht an Tagen mit weniger als 3 Stunden (wie am
//     04.10.: Abfahrt 22:00).

export const INLAND_COUNTRY = 'Österreich';

const MAX_HOURS_PER_DAY = 12;
const MIN_MINUTES_FOR_NIGHT = 3 * 60;
const DAY_MINUTES = 24 * 60;

export interface TravelCostRate {
  country: string;
  /** Ab diesem Tag gilt der Satz ('YYYY-MM-DD'), bis ein neuerer kommt. */
  validFrom: string;
  /** Tagessatz für 12 Stunden */
  dayRate: number;
  /** Nächtigungsgeld; null = unbekannt, der Chef trägt es selbst ein */
  nightRate: number | null;
}

/** Ein Eintrag vom Zettel — eine Zeile. Zeiten als 'HH:MM'. */
export interface TravelCostSegments {
  id: string;
  entryDate: string;
  inlandFrom: string | null;
  inlandUntil: string | null;
  border: string;
  country: string;
  abroadFrom: string | null;
  abroadUntil: string | null;
}

export interface TravelCostAmounts {
  inland: number | null;
  abroad: number | null;
  nightAbroad: number | null;
  nightInland: number | null;
}

const TIME_PATTERN = /^([01]\d|2[0-4]):([0-5]\d)$/;

/** Minuten seit Mitternacht, null bei ungültiger Eingabe. '24:00' = 1440. */
export function parseTime(value: string | null | undefined): number | null {
  const match = TIME_PATTERN.exec((value ?? '').trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes > DAY_MINUTES ? null : minutes;
}

/**
 * Normalisiert Eingaben wie '415', '4:15', '4.15' oder '0415' zu '04:15'.
 * Leer bleibt leer; Unlesbares kommt unverändert zurück, damit die Prüfung
 * es meldet.
 */
export function normalizeTime(value: string): string {
  const raw = value.trim().replace(/[.,]/g, ':');
  if (!raw) return '';
  let hours: string;
  let minutes: string;
  const withColon = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (withColon) {
    [, hours, minutes] = withColon;
  } else if (/^\d{1,2}$/.test(raw)) {
    hours = raw;
    minutes = '00';
  } else if (/^\d{3,4}$/.test(raw)) {
    hours = raw.slice(0, -2);
    minutes = raw.slice(-2);
  } else {
    return value.trim();
  }
  return `${hours.padStart(2, '0')}:${minutes}`;
}

/**
 * Dauer eines Abschnitts in Minuten. Auf dem Zettel heißt "bis 00:00" bis
 * Mitternacht, also 24:00. null, wenn eine Zeit fehlt oder bis nicht nach
 * von liegt.
 */
export function segmentMinutes(from: string | null, until: string | null): number | null {
  const start = parseTime(from);
  let end = parseTime(until);
  if (start === null || end === null) return null;
  if (end === 0) end = DAY_MINUTES;
  return end > start ? end - start : null;
}

export type TravelCostInputError =
  | 'errorDate'
  | 'errorNothing'
  | 'errorInlandTimes'
  | 'errorAbroadTimes'
  | 'errorCountry';

/**
 * Prüft eine Zeile wie auf dem Zettel, bevor sie gespeichert wird. Gibt die
 * Kennung des Fehlers zurück (Übersetzung unter travelCosts.<Kennung>).
 */
export function validateTravelCostInput(input: {
  entryDate: string;
  inlandFrom: string | null;
  inlandUntil: string | null;
  country: string;
  abroadFrom: string | null;
  abroadUntil: string | null;
}): TravelCostInputError | null {
  const filled = (value: string | null) => Boolean(value && value.trim());
  const hasInland = filled(input.inlandFrom) || filled(input.inlandUntil);
  const hasAbroad = filled(input.abroadFrom) || filled(input.abroadUntil);
  if (!input.entryDate) return 'errorDate';
  if (!hasInland && !hasAbroad) return 'errorNothing';
  if (hasInland && segmentMinutes(input.inlandFrom, input.inlandUntil) === null) return 'errorInlandTimes';
  if (hasAbroad && segmentMinutes(input.abroadFrom, input.abroadUntil) === null) return 'errorAbroadTimes';
  if (hasAbroad && !input.country.trim()) return 'errorCountry';
  return null;
}

/**
 * Das Land aus travel_cost_rates, das im eingetippten Text gemeint ist. Der
 * Fahrer schreibt oft den Ort dazu ("Frankreich, 25640 Champoux"); erkannt
 * wird das Land am Anfang des Texts. Bei mehreren Treffern gewinnt der
 * längste Name. null, wenn kein Land mit Satz passt.
 */
export function matchRateCountry(entered: string, rates: TravelCostRate[]): string | null {
  const text = entered.trim().toLowerCase();
  let best: string | null = null;
  for (const rate of rates) {
    const name = rate.country.trim().toLowerCase();
    if (!name || !text.startsWith(name)) continue;
    // "Frankreich," passt, "Frankreichs…" nicht: danach darf kein Buchstabe folgen.
    const next = text.charAt(name.length);
    if (next && next.toLowerCase() !== next.toUpperCase()) continue;
    if (!best || name.length > best.length) best = rate.country.trim();
  }
  return best;
}

function endsAtMidnight(from: string | null, until: string | null): boolean {
  const minutes = segmentMinutes(from, until);
  const end = parseTime(until);
  return minutes !== null && (end === 0 || end === DAY_MINUTES);
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function startOf(entry: TravelCostSegments): number {
  const starts = [parseTime(entry.inlandFrom), parseTime(entry.abroadFrom)].filter(
    (value): value is number => value !== null
  );
  return starts.length > 0 ? Math.min(...starts) : DAY_MINUTES;
}

/**
 * Sortiert die Einträge eines Tages nach der frühesten Uhrzeit — so stehen
 * sie auch auf dem Zettel und in der Excel.
 */
export function sortEntriesOfDay<T extends TravelCostSegments>(entries: T[]): T[] {
  return [...entries].sort((a, b) => startOf(a) - startOf(b) || a.id.localeCompare(b.id));
}

/**
 * Berechnet die Beträge aller Einträge eines Fahrers. Tagesgeld steht beim
 * ersten Eintrag des Tages, die Nächtigung beim letzten — wie in der
 * bisherigen Excel des Chefs. Ergebnis je Eintrags-ID; leere Beträge sind
 * null statt 0, damit die Zelle leer bleibt.
 */
export function calculateTravelCosts(
  entries: TravelCostSegments[],
  rates: TravelCostRate[]
): Map<string, TravelCostAmounts> {
  const byDay = new Map<string, TravelCostSegments[]>();
  for (const entry of entries) {
    byDay.set(entry.entryDate, [...(byDay.get(entry.entryDate) ?? []), entry]);
  }

  const result = new Map<string, TravelCostAmounts>();
  for (const [day, dayEntries] of byDay) {
    // Der neueste Satz des Landes, der an diesem Tag schon galt.
    const rateOf = (country: string) => {
      const matched = matchRateCountry(country, rates)?.toLowerCase();
      if (!matched) return null;
      let best: TravelCostRate | null = null;
      for (const rate of rates) {
        if (rate.country.trim().toLowerCase() !== matched) continue;
        if (rate.validFrom > day) continue;
        if (!best || rate.validFrom > best.validFrom) best = rate;
      }
      return best;
    };
    const inlandRate = rateOf(INLAND_COUNTRY);
    const sorted = sortEntriesOfDay(dayEntries);
    for (const entry of sorted) {
      result.set(entry.id, { inland: null, abroad: null, nightAbroad: null, nightInland: null });
    }

    let inlandMinutes = 0;
    const abroadMinutes = new Map<string, number>();
    for (const entry of sorted) {
      inlandMinutes += segmentMinutes(entry.inlandFrom, entry.inlandUntil) ?? 0;
      const abroad = segmentMinutes(entry.abroadFrom, entry.abroadUntil);
      if (abroad !== null) {
        // Nach erkanntem Land zusammenzählen, egal welcher Ort dabeisteht.
        const country = matchRateCountry(entry.country, rates) ?? (entry.country.trim() || '?');
        abroadMinutes.set(country, (abroadMinutes.get(country) ?? 0) + abroad);
      }
    }

    // Ausland zuerst, zusammen höchstens 12 Stunden.
    let abroadHours = 0;
    let abroadAmount = 0;
    let abroadKnown = true;
    for (const [country, minutes] of abroadMinutes) {
      const hours = Math.min(Math.ceil(minutes / 60), MAX_HOURS_PER_DAY - abroadHours);
      abroadHours += hours;
      const rate = rateOf(country);
      if (rate) {
        abroadAmount += (hours * rate.dayRate) / MAX_HOURS_PER_DAY;
      } else {
        // Land ohne Satz: Betrag offen lassen, der Chef trägt ihn ein.
        abroadKnown = false;
      }
    }

    let totalMinutes = inlandMinutes;
    for (const minutes of abroadMinutes.values()) totalMinutes += minutes;
    const totalHours = Math.min(Math.ceil(totalMinutes / 60), MAX_HOURS_PER_DAY);
    const inlandHours = inlandMinutes > 0 ? Math.max(0, totalHours - abroadHours) : 0;

    const first = result.get(sorted[0].id)!;
    if (inlandHours > 0 && inlandRate) {
      first.inland = roundCents((inlandHours * inlandRate.dayRate) / MAX_HOURS_PER_DAY);
    }
    if (abroadHours > 0 && abroadKnown) {
      first.abroad = roundCents(abroadAmount);
    }

    // Nächtigung: Wo ist der Fahrer um 24:00?
    if (totalMinutes >= MIN_MINUTES_FOR_NIGHT) {
      const last = result.get(sorted[sorted.length - 1].id)!;
      const abroadAtMidnight = sorted.find((entry) =>
        endsAtMidnight(entry.abroadFrom, entry.abroadUntil)
      );
      const inlandAtMidnight = sorted.some((entry) =>
        endsAtMidnight(entry.inlandFrom, entry.inlandUntil)
      );
      if (abroadAtMidnight) {
        const nightRate = rateOf(abroadAtMidnight.country)?.nightRate ?? null;
        if (nightRate !== null) last.nightAbroad = roundCents(nightRate);
      } else if (inlandAtMidnight && inlandRate?.nightRate != null) {
        last.nightInland = roundCents(inlandRate.nightRate);
      }
    }
  }

  return result;
}
