import { LISTS_FOLDER_KEY, saveFileToFolder, type SavedFile } from '@/lib/folderSave';
import { supabase } from '@/lib/supabase';
import { Platform } from 'react-native';

/**
 * Excel-Listen des Chefs: Tankliste, Umsatzliste, Umsatzliste 2, Gewinnliste
 * und Reisekosten. Gebaut werden sie in je einer Edge Function (exceljs ist
 * keine Abhängigkeit der App, und die Function prüft, dass ein Chef fragt).
 *
 * Je Jahr eine eigene Datei: Die Function bekommt das Jahr mit
 * (_shared/export-year.ts) und liefert nur dessen Daten. Gespeichert wird in
 * den Listen-Ordner dieses Laptops, Unterordner des Jahres
 * ("Listen/2027/Tankliste_2027.xlsx"), sonst als Download (lib/folderSave.ts).
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type ListKind = 'tankliste' | 'umsatzliste' | 'umsatzliste2' | 'gewinnliste' | 'reisekosten';

const LISTS: Record<ListKind, { functionName: string; baseName: string }> = {
  tankliste: { functionName: 'export-tank-entries', baseName: 'Tankliste' },
  umsatzliste: { functionName: 'export-revenue-list', baseName: 'Umsatzliste' },
  // Die Wochen-Disposition, ein Blatt je Kalenderwoche.
  umsatzliste2: { functionName: 'export-weekly-revenue', baseName: 'Umsatzliste_2' },
  // Eingang, Ausgang und Gewinn der erledigten Fremdaufträge je Monat.
  gewinnliste: { functionName: 'export-external-profit', baseName: 'Gewinnliste' },
  reisekosten: { functionName: 'export-travel-costs', baseName: 'Reisekosten' },
};

/** Die Function hat das Jahr abgelehnt; die Oberfläche übersetzt das. */
export const INVALID_YEAR = 'INVALID_YEAR';

/**
 * supabase-js meldet Fehler aus Edge Functions so, dass der Rohtext für den
 * Chef wertlos ist: Bei einer Antwort mit 4xx/5xx steht die Begründung im
 * JSON-Body, und ein FunctionsFetchError heißt fast immer "noch nicht
 * eingespielt".
 */
async function describeFunctionError(
  error: { name?: string; message?: string },
  functionName: string
): Promise<string> {
  const response = (error as { context?: unknown }).context;

  if (response instanceof Response) {
    try {
      const body = await response.clone().json();
      if (body?.error) return String(body.error);
    } catch {
      // Kein JSON-Body — dann bleibt es bei den Hinweisen unten.
    }
  }

  if (error.name === 'FunctionsFetchError') {
    return (
      `Die Edge Function "${functionName}" ist nicht erreichbar. ` +
      'Sie muss einmalig im Supabase-Dashboard angelegt werden ' +
      `(supabase/dashboard-deploy/${functionName}.ts).`
    );
  }

  return error.message ?? 'Export fehlgeschlagen.';
}

async function fetchListXlsx(functionName: string, year: number): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke(functionName, {
    method: 'POST',
    body: { year },
  });

  if (error) {
    throw new Error(await describeFunctionError(error, functionName));
  }

  // Die Function antwortet als octet-stream, supabase-js liefert daraus
  // einen Blob. Kommt stattdessen ein JSON-Objekt an, war es eine
  // Fehlerantwort (z. B. 403 für einen Nicht-Chef).
  if (!(data instanceof Blob)) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : 'Unerwartete Antwort vom Server.';
    throw new Error(message);
  }

  // Der Blob trägt den generischen octet-stream-Typ; erst mit dem echten
  // xlsx-Typ schlägt Windows die Datei von sich aus in Excel auf.
  return data.slice(0, data.size, XLSX_MIME);
}

/**
 * Muss direkt aus dem Klick heraus aufgerufen werden: Beim ersten Mal zeigt
 * der Browser den Ordner-Dialog, das erlaubt er nur kurz nach einer
 * Nutzeraktion.
 *
 * Nur für Web: Das Chef-Dashboard läuft im Browser (Vercel).
 */
export async function exportList(kind: ListKind, year: number): Promise<SavedFile> {
  if (Platform.OS !== 'web') {
    throw new Error(
      'Der Excel-Export steht im Web-Dashboard zur Verfügung. Bitte dort herunterladen.'
    );
  }

  const { functionName, baseName } = LISTS[kind];
  return saveFileToFolder({
    key: LISTS_FOLDER_KEY,
    fileName: `${baseName}_${year}.xlsx`,
    subfolder: String(year),
    produce: () => fetchListXlsx(functionName, year),
  });
}
