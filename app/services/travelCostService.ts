import { fetchAll } from '@/lib/fetchAll';
import { saveToRememberedFile, supportsRememberedFile } from '@/lib/rememberedFile';
import { supabase } from '@/lib/supabase';
import type { TravelCostAmounts, TravelCostRate, TravelCostSegments } from '@/lib/travelCosts';
import { Platform } from 'react-native';

/**
 * Reisekosten der eigenen Fahrer — der digitale Ersatz für den Zettel
 * "Reisekosten". Tabelle, Rechte und Sätze:
 * supabase/migrations/20261206100000_travel_costs.sql. Gerechnet wird in
 * lib/travelCosts.ts.
 *
 * Der Fahrer sieht nur seine eigenen Einträge (RLS), ändert und löscht sie
 * drei Tage lang. Der Chef sieht alle und kann die Beträge überschreiben.
 */
export interface TravelCostEntry extends TravelCostSegments {
  driverId: string | null;
  driverName: string;
  licensePlate: string;
  /** Freiwillige Orte ('A-8010 Graz'), nur zur Info — gerechnet wird mit dem Land. */
  inlandPlace: string;
  abroadPlace: string;
  createdAt: string;
  /** Vom Chef gesetzte Beträge; null = berechnen. */
  overrides: TravelCostAmounts;
}

export type TravelCostInput = Omit<TravelCostSegments, 'id'> & {
  licensePlate: string;
  inlandPlace: string;
  abroadPlace: string;
};

interface TravelCostRow {
  id: string;
  driver_id: string | null;
  driver_name: string;
  license_plate: string;
  inland_place: string | null;
  abroad_place: string | null;
  created_at: string;
  entry_date: string;
  inland_from: string | null;
  inland_until: string | null;
  border: string;
  country: string;
  abroad_from: string | null;
  abroad_until: string | null;
  amount_inland: string | number | null;
  amount_abroad: string | number | null;
  amount_night_abroad: string | number | null;
  amount_night_inland: string | number | null;
}

// numeric kommt aus PostgREST als String.
const toAmount = (value: string | number | null) => (value === null ? null : Number(value));

function mapRow(row: TravelCostRow): TravelCostEntry {
  return {
    id: row.id,
    driverId: row.driver_id,
    driverName: row.driver_name,
    licensePlate: row.license_plate,
    inlandPlace: row.inland_place ?? '',
    abroadPlace: row.abroad_place ?? '',
    createdAt: row.created_at,
    entryDate: row.entry_date,
    inlandFrom: row.inland_from,
    inlandUntil: row.inland_until,
    border: row.border,
    country: row.country,
    abroadFrom: row.abroad_from,
    abroadUntil: row.abroad_until,
    overrides: {
      inland: toAmount(row.amount_inland),
      abroad: toAmount(row.amount_abroad),
      nightAbroad: toAmount(row.amount_night_abroad),
      nightInland: toAmount(row.amount_night_inland),
    },
  };
}

function toColumns(input: TravelCostInput) {
  const time = (value: string | null) => (value && value.trim() ? value.trim() : null);
  const hasAbroad = Boolean(time(input.abroadFrom));
  const hasInland = Boolean(time(input.inlandFrom));
  return {
    entry_date: input.entryDate,
    license_plate: input.licensePlate.trim().toUpperCase(),
    inland_from: time(input.inlandFrom),
    inland_until: time(input.inlandUntil),
    // Ohne Abschnitt kein Ort, sonst bliebe ein alter stehen.
    inland_place: hasInland ? input.inlandPlace.trim() : '',
    border: input.border.trim(),
    // Ohne Auslands-Abschnitt kein Land — sonst bliebe ein altes stehen.
    country: hasAbroad ? input.country.trim() : '',
    abroad_from: time(input.abroadFrom),
    abroad_until: time(input.abroadUntil),
    abroad_place: hasAbroad ? input.abroadPlace.trim() : '',
  };
}

const SELECT =
  'id, driver_id, driver_name, license_plate, inland_place, abroad_place, created_at, entry_date, inland_from, inland_until, border, country, abroad_from, abroad_until, amount_inland, amount_abroad, amount_night_abroad, amount_night_inland';

/** Einträge eines Monats ('YYYY-MM'); für den Fahrer nur seine eigenen (RLS). */
export async function getTravelCostsForMonth(month: string): Promise<TravelCostEntry[]> {
  const [year, monthNr] = month.split('-').map(Number);
  const first = `${month}-01`;
  const next = new Date(Date.UTC(year, monthNr, 1)).toISOString().slice(0, 10);

  const rows = await fetchAll<TravelCostRow>((from, to) =>
    supabase
      .from('travel_cost_entries')
      .select(SELECT)
      .gte('entry_date', first)
      .lt('entry_date', next)
      .order('entry_date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  );
  return rows.map(mapRow);
}

export async function getTravelCostRates(): Promise<TravelCostRate[]> {
  const { data, error } = await supabase
    .from('travel_cost_rates')
    .select('country, valid_from, day_rate, night_rate')
    .order('country')
    .order('valid_from');
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    country: row.country,
    validFrom: row.valid_from,
    dayRate: Number(row.day_rate),
    nightRate: row.night_rate === null ? null : Number(row.night_rate),
  }));
}

export async function createTravelCost(input: TravelCostInput): Promise<void> {
  const { data: userData } = await supabase.auth.getUser();
  const driverId = userData.user?.id;
  if (!driverId) throw new Error('Nicht angemeldet — bitte neu einloggen.');

  const { error } = await supabase
    .from('travel_cost_entries')
    .insert({ driver_id: driverId, ...toColumns(input) });
  if (error) throw new Error(error.message);
}

// RLS verwirft ein verbotenes Update oder Delete ohne Fehler, deshalb die
// betroffenen Zeilen zurückholen und zählen.
export async function updateTravelCost(id: string, input: TravelCostInput): Promise<void> {
  const { data, error } = await supabase
    .from('travel_cost_entries')
    .update(toColumns(input))
    .eq('id', id)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error(TRAVEL_COST_NOT_ALLOWED);
}

export async function deleteTravelCost(id: string): Promise<void> {
  const { data, error } = await supabase
    .from('travel_cost_entries')
    .delete()
    .eq('id', id)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error(TRAVEL_COST_NOT_ALLOWED);
}

/** Nur der Chef. null je Betrag = wieder berechnen. */
export async function setTravelCostAmounts(id: string, amounts: TravelCostAmounts): Promise<void> {
  const { error } = await supabase.rpc('set_travel_cost_amounts', {
    entry_id: id,
    amount_inland: amounts.inland,
    amount_abroad: amounts.abroad,
    amount_night_abroad: amounts.nightAbroad,
    amount_night_inland: amounts.nightInland,
  });
  if (error) throw new Error(error.message);
}

// Auswahl für Land und Grenze (Textfeld mit ▾). Frei eintippen geht trotzdem.
// Für ein Land ohne Satz in travel_cost_rates bleibt der Betrag leer, bis der
// Satz dort eingetragen ist oder der Chef den Betrag selbst setzt.
export const TRAVEL_COUNTRIES = ['Italien', 'Deutschland', 'Frankreich', 'Belgien', 'Niederlande', 'Spanien'];
export const TRAVEL_BORDERS = ['Mulhouse', 'Suben', 'Arnoldstein', 'Walserberg', 'Ventimiglia', 'Iffezheim'];

/** Feste Kennung: Frist abgelaufen oder nicht der eigene Eintrag. */
export const TRAVEL_COST_NOT_ALLOWED = 'TRAVEL_COST_NOT_ALLOWED';

/** So lange nach dem Erfassen darf der Fahrer ändern und löschen (wie die Policy). */
const DRIVER_EDIT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export function travelCostEditDeadline(entry: TravelCostEntry): Date {
  return new Date(Date.parse(entry.createdAt) + DRIVER_EDIT_WINDOW_MS);
}

export function isTravelCostEditableByDriver(entry: TravelCostEntry, now = new Date()): boolean {
  return now.getTime() < travelCostEditDeadline(entry).getTime();
}

// --- Excel-Export (wie die Tankliste, siehe tankEntryService.ts) ----------------

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Unter diesem Schlüssel merkt sich der Browser die Datei des Chefs. */
export const REISEKOSTEN_FILE_KEY = 'reisekosten';

async function fetchTravelCostsXlsx(): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke('export-travel-costs', {
    method: 'POST',
  });

  if (error) {
    const response = (error as { context?: unknown }).context;
    if (response instanceof Response) {
      const body = await response.clone().json().catch(() => null);
      if (body?.error) throw new Error(String(body.error));
    }
    if (error.name === 'FunctionsFetchError') {
      throw new Error(
        'Die Edge Function "export-travel-costs" ist nicht erreichbar. ' +
          'Sie muss einmalig im Supabase-Dashboard angelegt werden.'
      );
    }
    throw new Error(error.message ?? 'Export fehlgeschlagen.');
  }

  if (!(data instanceof Blob)) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : 'Unerwartete Antwort vom Server.';
    throw new Error(message);
  }

  return data.slice(0, data.size, XLSX_MIME);
}

/**
 * Reisekosten aller Fahrer als Excel, ein Blatt je Fahrer und Monat. In Edge
 * und Chrome wird die einmal gewählte Datei jedes Mal überschrieben, sonst
 * ein Download. Direkt aus dem Klick heraus aufrufen (Dateidialog).
 */
export async function exportTravelCosts(
  options: { chooseNewFile?: boolean } = {}
): Promise<{ savedTo: 'file' | 'download'; fileName: string }> {
  if (Platform.OS !== 'web') {
    throw new Error('Der Excel-Export steht im Web-Dashboard zur Verfügung. Bitte dort herunterladen.');
  }

  if (supportsRememberedFile()) {
    const fileName = await saveToRememberedFile({
      key: REISEKOSTEN_FILE_KEY,
      suggestedName: 'Reisekosten.xlsx',
      mimeType: XLSX_MIME,
      extension: '.xlsx',
      description: 'Excel-Tabelle',
      produce: fetchTravelCostsXlsx,
      chooseNew: options.chooseNewFile,
    });
    return { savedTo: 'file', fileName };
  }

  const blob = await fetchTravelCostsXlsx();
  const url = URL.createObjectURL(blob);
  const fileName = `Reisekosten_${new Date().toISOString().slice(0, 10)}.xlsx`;
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return { savedTo: 'download', fileName };
}
