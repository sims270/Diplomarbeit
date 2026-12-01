import {
  getPickerlStatus,
  MAX_YEAR_BUILT,
  MIN_YEAR_BUILT,
  nextPickerlDueDate,
  type PickerlStatus,
} from '@/app/services/licensePlateService';
import { dateToIso } from '@/lib/dateFormat';
import { supabase } from '@/lib/supabase';

/**
 * Die PKW der Firma — nur wegen des Pickerls. Sie stehen in keiner
 * Tankliste, Umsatzliste oder Fahrer-Auswahl. Aufgebaut wie die Auflieger
 * (trailerService.ts), nur ohne Genehmigungen; die Pickerl-Rechnung ist
 * dieselbe wie beim LKW (licensePlateService.ts).
 *
 * Table: supabase/migrations/20261201140000_create_cars.sql
 */
export interface Car {
  id: string;
  plate: string;
  description: string;
  /** null = nicht eingetragen. */
  yearBuilt: number | null;
  /** ISO 'YYYY-MM-DD'; null = kein Pickerl-Datum eingetragen. */
  pickerlDueDate: string | null;
  /** Wie lange das nächste Pickerl gilt (1–4 Jahre). */
  pickerlValidityYears: number;
}

/**
 * Beim PKW darf das Pickerl ab einem Monat vor der Fälligkeit gemacht
 * werden — so früh erinnert die App, nicht drei Monate wie beim LKW.
 */
export const CAR_PICKERL_REMINDER_MONTHS = 1;

/** Zur Auswahl stehende Gültigkeiten in Jahren (CHECK in der Migration: 1–5). */
export const CAR_PICKERL_YEARS = [1, 2, 3, 4];

/** Pickerl-Status mit dem Vorlauf für PKW. */
export function getCarPickerlStatus(
  dueDate: string | null,
  today: string = dateToIso(new Date())
): PickerlStatus | null {
  return getPickerlStatus(dueDate, today, CAR_PICKERL_REMINDER_MONTHS);
}

/** Wirft bei einem Fehler — "keine PKW" und "nicht erreichbar" sollen nicht gleich aussehen. */
export async function getCars(): Promise<Car[]> {
  const { data, error } = await supabase
    .from('cars')
    .select('id, plate, description, year_built, pickerl_due_date, pickerl_validity_years')
    .order('plate')
    .order('id');

  if (error) throw new Error(error.message);

  return data.map((row) => ({
    id: row.id as string,
    plate: row.plate as string,
    description: (row.description as string | null) ?? '',
    yearBuilt: (row.year_built as number | null) ?? null,
    pickerlDueDate: (row.pickerl_due_date as string | null) ?? null,
    pickerlValidityYears: (row.pickerl_validity_years as number | null) ?? 1,
  }));
}

export async function addCar(details: {
  plate: string;
  description: string;
  yearBuilt: number | null;
  pickerlDueDate: string | null;
  pickerlValidityYears: number;
}): Promise<void> {
  const { error } = await supabase.from('cars').insert({
    plate: details.plate.trim().toUpperCase(),
    description: details.description.trim() || null,
    year_built: details.yearBuilt,
    pickerl_validity_years: details.pickerlValidityYears,
    pickerl_due_date: details.pickerlDueDate,
  });

  if (error) throw new Error(error.message);
}

export async function saveCar(
  id: string,
  details: {
    plate: string;
    description: string;
    yearBuilt: number | null;
    pickerlDueDate: string | null;
    pickerlValidityYears: number;
  }
): Promise<void> {
  const { data, error } = await supabase
    .from('cars')
    .update({
      plate: details.plate.trim().toUpperCase(),
      description: details.description.trim() || null,
      year_built: details.yearBuilt,
      pickerl_validity_years: details.pickerlValidityYears,
      pickerl_due_date: details.pickerlDueDate,
    })
    .eq('id', id)
    .select('id');

  if (error) throw new Error(error.message);
  // RLS verwirft Schreibzugriffe ohne Fehler — dann käme keine Zeile zurück.
  if (!data || data.length === 0) throw new Error('PKW wurde nicht gespeichert.');
}

/** Endgültig — an einem PKW hängt nichts, das erhalten bleiben müsste. */
export async function deleteCar(id: string): Promise<void> {
  const { data, error } = await supabase.from('cars').delete().eq('id', id).select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error('PKW wurde nicht gelöscht.');
}

/**
 * Quittiert das Pickerl wie beim LKW, nur mit der gewählten Gültigkeit, und
 * gibt das neue Datum zurück. Die Gültigkeit wird mitgespeichert, damit sie
 * beim nächsten Mal wieder vorausgewählt ist.
 */
export async function markCarPickerlDone(
  id: string,
  dueDate: string,
  years: number
): Promise<string> {
  const next = nextPickerlDueDate(dueDate, dateToIso(new Date()), years);
  const { data, error } = await supabase
    .from('cars')
    .update({ pickerl_due_date: next, pickerl_validity_years: years })
    .eq('id', id)
    .select('id');

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error('Pickerl wurde nicht gespeichert.');
  return next;
}

const normalizePlate = (plate: string) => plate.trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * Wie bei den Aufliegern: Dasselbe Kennzeichen darf mehrfach vorkommen
 * (Wechselkennzeichen), dann muss die Beschreibung unterscheiden.
 */
export function checkCarPlate(
  cars: Car[],
  plate: string,
  description: string,
  selfId?: string
): 'needsDescription' | 'duplicate' | null {
  const others = cars.filter(
    (car) => car.id !== selfId && normalizePlate(car.plate) === normalizePlate(plate)
  );
  if (others.length === 0) return null;
  const desc = description.trim().toLowerCase();
  if (!desc) return 'needsDescription';
  if (others.some((car) => car.description.trim().toLowerCase() === desc)) return 'duplicate';
  return null;
}

/** "W 12345 X · VW Golf", wenn sich mehrere PKW das Kennzeichen teilen; sonst nur das Kennzeichen. */
export function carDisplayName(car: Car, all: Car[]): string {
  const shared = all.some(
    (other) => other.id !== car.id && normalizePlate(other.plate) === normalizePlate(car.plate)
  );
  return shared && car.description ? `${car.plate} · ${car.description}` : car.plate;
}

/**
 * Baujahr aus dem Eingabefeld: leer = nicht eingetragen (null), sonst eine
 * plausible Jahreszahl wie beim LKW. 'invalid' = unbrauchbar.
 */
export function parseYearBuilt(input: string): number | null | 'invalid' {
  const year = input.trim();
  if (!year) return null;
  const parsed = Number(year);
  return Number.isInteger(parsed) && parsed >= MIN_YEAR_BUILT && parsed <= MAX_YEAR_BUILT
    ? parsed
    : 'invalid';
}
