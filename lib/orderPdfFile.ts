import { htmlToPdfBlob } from '@/lib/htmlToPdf';
import { saveFileToFolder, type SavedFile } from '@/lib/folderSave';

/**
 * Speichert die PDF eines Auftrags (eigener Auftrag oder Fremdauftrag) im
 * Web — in den Auftrags-Ordner, den der Chef auf diesem Laptop gewählt hat
 * (lib/rememberedFile.ts), sonst als normaler Download.
 *
 * Eigene und Fremdaufträge haben je einen eigenen Ordner, darin je Jahr
 * einen Unterordner. Wird ein Auftrag geändert und neu exportiert, überschreibt die
 * neue PDF die alte gleichen Namens.
 */

/**
 * Schlüssel der gemerkten Ordner, siehe getRememberedFolderName. Eigene
 * Aufträge und Fremdaufträge liegen in getrennten Ordnern. Der bisherige
 * gemeinsame Ordner ('auftraege-pdf') gilt weiter für die eigenen.
 */
export const ORDER_PDF_FOLDER_KEY = 'auftraege-pdf';
export const EXTERNAL_ORDER_PDF_FOLDER_KEY = 'fremdauftraege-pdf';

export type SavedPdf = SavedFile;

/**
 * "Transportauftrag_Nr_123.pdf" für Fremdaufträge, "Auftrag_Nr_123.pdf" für
 * eigene. Sie liegen in getrennten Ordnern; die verschiedenen Namen
 * schützen trotzdem, falls jemand für beide denselben Ordner wählt.
 */
export function orderPdfFileName(kind: 'external' | 'own', orderNr: string): string {
  // Zeichen, die Windows in Dateinamen nicht erlaubt, durch "-" ersetzen.
  const nr = orderNr.trim().replace(/[\\/:*?"<>|\s]+/g, '-') || 'ohne-Nummer';
  return `${kind === 'external' ? 'Transportauftrag' : 'Auftrag'}_Nr_${nr}.pdf`;
}

/**
 * Meldung für den Chef, wohin die PDF gegangen ist. Die beiden Vorlagen
 * kommen aus den Übersetzungen (orderPdf.savedToFolder / downloaded).
 */
export function describeSavedPdf(
  saved: SavedPdf,
  folderTemplate: string,
  downloadTemplate: string
): string {
  return saved.savedTo === 'folder'
    ? folderTemplate.replace('{folder}', saved.folderName ?? '').replace('{file}', saved.fileName)
    : downloadTemplate.replace('{file}', saved.fileName);
}

/**
 * Möglichst direkt aus dem Klick heraus aufrufen: Beim ersten Mal zeigt der
 * Browser den Ordner-Dialog, und das erlaubt er nur kurz nach einer
 * Nutzeraktion.
 *
 * year: Die PDF landet im Unterordner des Jahres ("Aufträge/2027"), siehe
 * orderYear in lib/orderNr.ts.
 */
export function saveOrderPdf(
  html: string,
  fileName: string,
  year: number,
  kind: 'own' | 'external'
): Promise<SavedPdf> {
  return saveFileToFolder({
    key: kind === 'external' ? EXTERNAL_ORDER_PDF_FOLDER_KEY : ORDER_PDF_FOLDER_KEY,
    fileName,
    subfolder: String(year),
    produce: () => htmlToPdfBlob(html),
  });
}
