import {
  SaveCancelledError,
  saveToRememberedFolder,
  supportsRememberedFolder,
} from '@/lib/rememberedFile';

/**
 * Speichert eine Datei im Web in einen Ordner, den der Chef auf diesem Laptop
 * einmal gewählt hat (lib/rememberedFile.ts), darin im Unterordner des Jahres
 * ("Rechnungen/2027/RN 05_2027.xlsx"). Kann der Browser das nicht (Firefox,
 * Safari, Handy) oder wird der Dialog abgebrochen, geht die Datei wie bisher
 * in "Downloads".
 *
 * Drei Ordner, jeder mit eigenem Schlüssel: Auftrags-PDFs, Rechnungen und
 * die Excel-Listen (Tankliste, Umsatzlisten, Gewinnliste, Reisekosten).
 */

/** Rechnungen (Excel), siehe app/services/invoiceService.ts. */
export const INVOICE_FOLDER_KEY = 'rechnungen-xlsx';

/** Tankliste, Umsatzliste, Umsatzliste 2, Gewinnliste und Reisekosten. */
export const LISTS_FOLDER_KEY = 'listen-xlsx';

export interface SavedFile {
  savedTo: 'folder' | 'download';
  fileName: string;
  /** Nur bei savedTo 'folder', samt Jahresordner: "Rechnungen/2027". */
  folderName?: string;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Erst im nächsten Tick freigeben, Safari bricht den Download sonst ab.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Möglichst direkt aus dem Klick heraus aufrufen: Beim ersten Mal zeigt der
 * Browser den Ordner-Dialog, und das erlaubt er nur kurz nach einer
 * Nutzeraktion. produce wird erst danach aufgerufen.
 */
export async function saveFileToFolder(options: {
  key: string;
  fileName: string;
  /** Unterordner, meist das Jahr. */
  subfolder?: string;
  produce: () => Promise<Blob>;
}): Promise<SavedFile> {
  if (supportsRememberedFolder()) {
    try {
      const saved = await saveToRememberedFolder(options);
      return { savedTo: 'folder', ...saved };
    } catch (error) {
      // Ordner-Dialog weggeklickt, oder der Browser verweigert ihn, weil der
      // Klick schon zu lange her ist: Die Datei soll trotzdem nicht verloren
      // gehen, dann eben in "Downloads". Andere Fehler (Datei gesperrt,
      // Ordner weg) muss der Chef sehen.
      const name = error instanceof DOMException ? error.name : '';
      if (
        !(error instanceof SaveCancelledError) &&
        name !== 'SecurityError' &&
        name !== 'NotAllowedError'
      ) {
        throw error;
      }
    }
  }

  downloadBlob(await options.produce(), options.fileName);
  return { savedTo: 'download', fileName: options.fileName };
}

/**
 * Meldung, wohin die Datei gegangen ist. Die Vorlagen kommen aus den
 * Übersetzungen ({folder}, {file}).
 */
export function describeSavedFile(
  saved: SavedFile,
  folderTemplate: string,
  downloadTemplate: string
): string {
  return saved.savedTo === 'folder'
    ? folderTemplate.replace('{folder}', saved.folderName ?? '').replace('{file}', saved.fileName)
    : downloadTemplate.replace('{file}', saved.fileName);
}
