import type { Order } from '@/app/services/orderService';
import { dateToIso, formatDateRange, isoToGerman } from '@/lib/dateFormat';
import { extraStopsPdfGroups } from '@/lib/extraStops';
import {
  escapeHtml,
  fieldRow,
  footer,
  formatTimeWindow,
  letterhead,
  lines,
  PDF_STYLES,
  pdfRow,
  splitOrderRows,
  withAustriaCode,
} from '@/lib/pdfLayout';

/** Firma und Anschrift untereinander; leere Teile fallen weg. Österreich als "AT-". */
function place(company: string, address: string): string {
  return [company, withAustriaCode(address)]
    .map((part) => part.trim())
    .filter(Boolean)
    .map(lines)
    .join('<br/>');
}

/**
 * Renders the Transportauftrag PDF for an internal job assigned to the
 * company's own driver — same letterhead/footer/styling as the external
 * carrier version (lib/transportauftragPdf.ts), but only ever page 1: no
 * recipient-company fields (there's no external recipient) and none of the
 * fixed legal pages (those only apply once a job leaves the company).
 */
export function buildOwnOrderHtml(order: Order, driverUsername?: string): string {
  // Dates are stored as plain ISO ('YYYY-MM-DD') from the date picker; the
  // paper template shows the German "TT.MM.JJJJ" form.
  const loadingDateDisplay = formatDateRange(order.loadingDate, order.loadingDateUntil);
  const unloadingDateDisplay = formatDateRange(order.unloadingDate, order.unloadingDateUntil);
  const loadingTimeWindow = formatTimeWindow(order.loadingTimeFrom, order.loadingTimeUntil);
  const unloadingTimeWindow = formatTimeWindow(order.unloadingTimeFrom, order.unloadingTimeUntil);
  const loadingUntil = loadingTimeWindow
    ? `${loadingDateDisplay}, ${loadingTimeWindow}`
    : loadingDateDisplay;
  const unloadingUntil = unloadingTimeWindow
    ? `${unloadingDateDisplay}, ${unloadingTimeWindow}`
    : unloadingDateDisplay;
  // "05.10.2026" mit führender Null wie auf dem Firmenpapier —
  // toLocaleDateString('de-AT') ließe sie weg ("5.10.2026").
  const today = isoToGerman(dateToIso(new Date()));

  // Kopf bis zur ersten Zeile: nur "Fahrer:" (mit Abstand), sonst nichts.
  const headHeight = 17.85 + (driverUsername ? 12.65 : 0);
  // Gruppen bleiben beim Seitenumbruch zusammen.
  const pages = splitOrderRows(
    [
      [
        pdfRow('Ladetermin:', escapeHtml(loadingUntil), { gap: driverUsername ? 2 : 0, bold: true }),
        pdfRow('Ladestelle:', place(order.loadingCompany, order.loadingAddress), { gap: 1 }),
      ],
      ...extraStopsPdfGroups(order.extraLoadingStops, 'loading', order.loadingCompany),
      [
        ...(order.referenceNumber.trim()
          ? [pdfRow('Referenznummer:', lines(order.referenceNumber), { gap: 2 })]
          : []),
        pdfRow('Ladegut:', place(order.cargoDescription, order.loadingMeters), { gap: 2 }),
      ],
      [
        pdfRow('Entladetermin:', escapeHtml(unloadingUntil), { gap: 2, bold: true }),
        pdfRow('Entladestelle:', place(order.unloadingCompany, order.unloadingAddress), { gap: 2 }),
      ],
      ...extraStopsPdfGroups(order.extraUnloadingStops, 'unloading', order.unloadingCompany),
    ],
    headHeight
  );
  const dateRow = `<div class="dateRow"><span class="dateBlock">Stadlhof, ${today}<br/>Transportnummer ${escapeHtml(order.orderNr)}</span></div>`;

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8" />
<style>
${PDF_STYLES}
</style>
</head>
<body>

  <div class="page order">
    ${letterhead}
    ${dateRow}

    <h1 class="title">TRANSPORTAUFTRAG</h1>

    <!-- Gleiches Raster wie der Fremdauftrag (lib/transportauftragPdf.ts). -->
    <div class="head">
      ${driverUsername ? fieldRow('Fahrer:', escapeHtml(driverUsername)) : ''}
    </div>

    ${pages[0]}

    ${footer('Seite | 1')}
  </div>
${pages
  .slice(1)
  .map(
    (rows, i) => `  <div class="page order">
    ${letterhead}
    ${dateRow}
    <div class="gap1"></div>
    ${rows}
    ${footer(`Seite | ${i + 2}`)}
  </div>`
  )
  .join('\n')}

</body>
</html>`;
}
