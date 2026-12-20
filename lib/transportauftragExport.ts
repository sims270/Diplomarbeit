import type { ExternalOrder } from '@/app/services/externalOrderService';
import { downloadBlob } from '@/lib/folderSave';
import { htmlToPdfBlob } from '@/lib/htmlToPdf';
import { orderYear } from '@/lib/orderNr';
import { orderPdfFileName, saveOrderPdf, type SavedPdf } from '@/lib/orderPdfFile';
import { buildTransportauftragHtml, type TransportauftragData } from '@/lib/transportauftragPdf';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

/**
 * Erzeugt die PDF des Transportauftrags.
 *
 * Web: als Datei in den Auftrags-Ordner dieses Laptops (lib/orderPdfFile.ts),
 * sonst als Download. Gibt zurück, wohin gespeichert wurde, damit der
 * Bildschirm es anzeigen kann. Drucken geht dann aus dem PDF-Programm.
 *
 * Handy: wie bisher über das Teilen-Menü des Geräts; Rückgabe null.
 *
 * Möglichst direkt nach dem Klick aufrufen — beim ersten Mal fragt der
 * Browser nach dem Ordner, und das nur kurz nach einer Nutzeraktion.
 */
export async function exportTransportauftragPdf(order: ExternalOrder): Promise<SavedPdf | null> {
  const html = buildTransportauftragHtml(order);

  if (Platform.OS === 'web') {
    return saveOrderPdf(html, orderPdfFileName('external', order.orderNr), orderYear(order), 'external');
  }

  await shareNativePdf(html, order.orderNr);
  return null;
}

/**
 * Dasselbe PDF für den fremden Frächter. Im Web immer als normaler Download:
 * Den Auftrags-Ordner und die Frage danach gibt es nur für den Chef.
 */
export async function downloadTransportauftragPdf(order: TransportauftragData): Promise<void> {
  const html = buildTransportauftragHtml(order);

  if (Platform.OS === 'web') {
    downloadBlob(await htmlToPdfBlob(html), orderPdfFileName('external', order.orderNr));
    return;
  }

  await shareNativePdf(html, order.orderNr);
}

async function shareNativePdf(html: string, orderNr: string): Promise<void> {
  const { uri } = await Print.printToFileAsync({ html, base64: false });

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, {
      mimeType: 'application/pdf',
      dialogTitle: `Transportauftrag Nr. ${orderNr}`,
      UTI: 'com.adobe.pdf',
    });
  } else {
    await Print.printAsync({ uri });
  }
}
