// Supabase Edge Function: export-revenue-list
//
// Baut die Umsatzliste des Chefs als .xlsx-Datei — bisher von Hand
// geschrieben. Aufbau wie seine bisherige Datei, alles auf einem Blatt:
// je LKW ein Block nebeneinander, oben das Kennzeichen, darunter Fahrt für
// Fahrt Datum, Frachtkilometer, Leerkilometer, Preis und Richtung. In der
// gelben Spalte rechts daneben die Beträge der Beilader.
//
// Monat für Monat untereinander: Eine Fahrt zählt in den Monat, in dem
// abgeladen wird. Nach jedem Monat die Summen von km, Leer-km, Preis und
// Beilader, darunter "Gesamt" (Preis + Beilader), dann eine leere Zeile.
//
// Woher die Werte kommen:
//   Datum          Ladedatum des Auftrags (sonst Entladedatum, sonst der
//                  Tag, an dem der Fahrer ihn erledigt hat)
//   Kilometer      vom Fahrer beim Erledigen (20260914100000)
//   Preis          Preis am Auftrag; sobald es eine Rechnung gibt, deren
//                  Preis samt Dieselzuschlag und Zuschlag für weitere Stellen
//   Richtung       trägt der Chef in der Umsatzliste der App nach
//   LKW            beim Erledigen festgehaltenes Kennzeichen (20260914120000)
//
// Warum Edge Function: dieselbe Begründung wie bei export-tank-entries —
// die Web-App ist statisch gebaut, und exceljs ist keine Abhängigkeit der
// App.
//
// Deploy: supabase functions deploy export-revenue-list

import ExcelJS from "npm:exceljs@4.4.0";
import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { fetchAll } from "../_shared/fetch-all.ts";
import { verifyBoss } from "../_shared/verify-boss.ts";
import { INVALID_YEAR, readExportYear } from "../_shared/export-year.ts";

interface OrderRow {
  id: string;
  order_nr: string;
  cargo_type: string | null;
  empty_km: number | null;
  freight_km: number | null;
  loading_date: string | null;
  unloading_date: string | null;
  completed_at: string | null;
  direction: string | null;
  license_plate: string | null;
  /** Gutschrift statt Rechnung (20261201120000_credit_notes.sql). */
  credit_note: boolean | null;
}

interface InvoiceRow {
  order_id: string;
  preis: string | number | null;
}

/** Rechnungsposition samt Dieselzuschlag (20261119210000_invoice_item_extras.sql,
 * 20261215120000_invoice_item_diesel_amount.sql) und Zuschlag für weitere
 * Lade-/Entladestellen (20261222100000_invoice_item_stop_surcharge.sql). */
interface InvoiceItemRow {
  order_id: string;
  preis: string | number | null;
  diesel_prozent: string | number | null;
  diesel_betrag: string | number | null;
  stopp_betrag: string | number | null;
}

interface PlateRow {
  name: string;
  retired_at: string | null;
}

interface Trip {
  orderNr: string;
  date: string | null;
  /** 'YYYY-MM' — der Monat, in dem abgeladen wurde (monthDate). */
  month: string;
  freightKm: number | null;
  emptyKm: number | null;
  price: number | null;
  direction: string;
}

interface TruckBlock {
  name: string;
  komplett: Trip[];
  beilader: Trip[];
}

const NO_TRUCK = "Ohne LKW";

// Spalten je LKW-Block, in der Reihenfolge der bisherigen Datei.
const BLOCK_WIDTH = 6;
const COLUMN_WIDTHS = [12, 9, 9, 11, 10, 11];
const HEADERS = ["Datum", "km", "Leer-km", "Preis", "Richtung", "Beilader"];

// Wie license_plate_key in tank_entries: "GR 400 FX" und "gr400fx" sind
// derselbe LKW.
function plateKey(plate: string): string {
  return plate.replace(/\s+/g, "").toUpperCase();
}

// numeric kommt aus PostgREST als String — als Text in die Zelle
// geschrieben wäre die Spalte in Excel nicht summierbar.
function toNumberOrNull(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

// Was der Kunde für die Fahrt zahlt: Preis der Rechnung, Zuschlag für
// weitere Lade-/Entladestellen und Dieselzuschlag, gleich gerechnet wie auf
// der Rechnung (export-invoice positionTotal): beim Diesel gilt ein fester
// Betrag, sonst Preis mal Prozent, auf Cent gerundet. null, wenn die
// Position weder Preis noch Betrag hat — dann bleibt der Preis am Auftrag
// stehen.
function invoiceItemTotal(row: InvoiceItemRow): number | null {
  const price = toNumberOrNull(row.preis);
  const stopp = toNumberOrNull(row.stopp_betrag);
  const betrag = toNumberOrNull(row.diesel_betrag);
  if (price === null && stopp === null && betrag === null) return null;
  const prozent = toNumberOrNull(row.diesel_prozent);
  const diesel = betrag !== null
    ? roundCents(betrag)
    : price !== null && prozent ? roundCents((price * prozent) / 100) : 0;
  return roundCents((price ?? 0) + (stopp ?? 0) + diesel);
}

// completed_at ist ein UTC-Zeitstempel. Der Tag, den der Fahrer erlebt hat,
// ist der in Österreich — abends läge ein slice(0, 10) einen Tag daneben.
function toViennaIsoDate(timestamp: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna" }).format(
    new Date(timestamp),
  );
}

function tripDate(order: OrderRow): string | null {
  if (order.loading_date) return order.loading_date;
  if (order.unloading_date) return order.unloading_date;
  return order.completed_at ? toViennaIsoDate(order.completed_at) : null;
}

// Eine Ladung gehört in den Monat, in dem sie abgeladen wird: Entladedatum,
// sonst Ladedatum, sonst Tag des Erledigens. In der Spalte "Datum" steht
// trotzdem das Ladedatum (tripDate) — so will es der Chef.
function monthDate(order: OrderRow): string | null {
  if (order.unloading_date) return order.unloading_date;
  if (order.loading_date) return order.loading_date;
  return order.completed_at ? toViennaIsoDate(order.completed_at) : null;
}

const MONTH_NAMES = [
  "Jänner", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

/** Spaltenbuchstabe für eine Formel, z. B. 1 → "A", 27 → "AA". */
function columnLetter(column: number): string {
  let letters = "";
  let n = column;
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

// Siehe export-tank-entries: mittags verankert, damit das Datum beim
// Umrechnen in die Excel-Serienzahl nicht auf den Vortag kippt.
function toExcelDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

function toGermanDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}.${m}.${y}`;
}

// Ohne Datum ans Ende, sonst chronologisch.
function byDate(a: Trip, b: Trip): number {
  if (a.date === b.date) return a.orderNr.localeCompare(b.orderNr, "de", { numeric: true });
  if (a.date === null) return 1;
  if (b.date === null) return -1;
  return a.date.localeCompare(b.date);
}

/**
 * Ein Block je LKW. Reihenfolge wie in der LKW-Verwaltung (nach dem
 * Eintragen), damit die Blöcke bei jedem Export an derselben Stelle stehen
 * — der Chef findet "seinen" LKW dann immer in denselben Spalten.
 *
 * Aktive LKW bekommen ihren Block auch ohne Fahrt; ausgeflottete nur, wenn
 * es Fahrten mit ihnen gibt. Kennzeichen, die nicht in der Flotte stehen,
 * folgen alphabetisch, Aufträge ganz ohne LKW zuletzt.
 */
function buildBlocks(
  orders: OrderRow[],
  prices: Map<string, number | null>,
  plates: PlateRow[],
): TruckBlock[] {
  const blocks = new Map<string, TruckBlock>();

  for (const plate of plates) {
    const key = plateKey(plate.name);
    if (!plate.retired_at && !blocks.has(key)) {
      blocks.set(key, { name: plate.name, komplett: [], beilader: [] });
    }
  }

  const fleetNames = new Map(plates.map((p) => [plateKey(p.name), p.name]));
  const extra = new Map<string, TruckBlock>();

  for (const order of orders) {
    const raw = order.license_plate?.trim() ?? "";
    const key = raw ? plateKey(raw) : NO_TRUCK;

    let block = blocks.get(key) ?? extra.get(key);
    if (!block) {
      block = { name: raw ? (fleetNames.get(key) ?? raw) : NO_TRUCK, komplett: [], beilader: [] };
      // Ausgeflottete LKW mit Fahrten stehen bei der Flotte, nicht hinten.
      if (fleetNames.has(key)) blocks.set(key, block);
      else extra.set(key, block);
    }

    const trip: Trip = {
      orderNr: order.order_nr,
      date: tripDate(order),
      month: (monthDate(order) ?? "").slice(0, 7),
      freightKm: order.freight_km,
      emptyKm: order.empty_km,
      price: prices.get(order.id) ?? null,
      direction: order.direction?.trim() ?? "",
    };

    if (order.cargo_type === "beilader") block.beilader.push(trip);
    else block.komplett.push(trip);
  }

  // Ausgeflottete LKW, die erst über ihre Fahrten dazukamen, an die Stelle
  // aus der Flottenliste rücken.
  const fleetOrder = new Map(plates.map((p, index) => [plateKey(p.name), index]));
  const fleetBlocks = [...blocks.entries()]
    .sort(([a], [b]) => (fleetOrder.get(a) ?? 0) - (fleetOrder.get(b) ?? 0))
    .map(([, block]) => block);

  const extraBlocks = [...extra.entries()]
    .sort(([a], [b]) => (a === NO_TRUCK ? 1 : b === NO_TRUCK ? -1 : a.localeCompare(b)))
    .map(([, block]) => block);

  const all = [...fleetBlocks, ...extraBlocks];
  for (const block of all) {
    block.komplett.sort(byDate);
    block.beilader.sort(byDate);
  }
  return all;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const { adminClient, error, status } = await verifyBoss(req);
  if (error || !adminClient) {
    return json({ error }, status ?? 401);
  }

  // Je Jahr eine eigene Datei (_shared/export-year.ts).
  const year = await readExportYear(req);
  if (year === null) {
    return json({ error: INVALID_YEAR }, 400);
  }

  let orders: OrderRow[];
  let invoices: InvoiceItemRow[];
  let orderPrices: InvoiceRow[];
  let platesResult;
  try {
    [orders, invoices, orderPrices, platesResult] = await Promise.all([
      fetchAll<OrderRow>((from, to) =>
        adminClient
          .from("orders")
          .select(
            "id, order_nr, cargo_type, empty_km, freight_km, loading_date, unloading_date, completed_at, direction, license_plate, credit_note",
          )
          .eq("status", "completed")
          .order("id")
          .range(from, to)
      ),
      fetchAll<InvoiceItemRow>((from, to) =>
        adminClient
          .from("invoice_items")
          .select("order_id, preis, diesel_prozent, diesel_betrag, stopp_betrag")
          .order("id")
          .range(from, to)
      ),
      fetchAll<InvoiceRow>((from, to) =>
        adminClient.from("order_prices").select("order_id, preis").order("order_id").range(from, to)
      ),
      adminClient
        .from("license_plates")
        .select("name, retired_at")
        .order("created_at", { ascending: true }),
    ]);
  } catch (queryError) {
    return internalError("export-revenue-list", queryError);
  }

  if (platesResult.error) {
    return internalError("export-revenue-list", platesResult.error);
  }

  const prices = new Map(
    invoices.map((row) => [
      row.order_id,
      invoiceItemTotal(row),
    ]),
  );

  // Ohne Rechnung (noch nicht verrechnet, oder Gutschrift) gilt der Preis
  // am Auftrag — wie im Wochenumsatz. Die Rechnung geht vor: Dort hat der
  // Chef den Preis zuletzt bearbeitet.
  for (const row of orderPrices) {
    if (!prices.has(row.order_id) || prices.get(row.order_id) === null) {
      prices.set(row.order_id, toNumberOrNull(row.preis));
    }
  }

  // Nur die Fahrten des gewählten Jahres, nach dem Monat, in dem abgeladen
  // wurde — eine Ladung vom 30.12. mit Abladung am 02.01. zählt ins neue Jahr.
  const yearPrefix = `${year}-`;
  const blocks = buildBlocks(
    orders.filter((order) => monthDate(order)?.startsWith(yearPrefix)),
    prices,
    (platesResult.data ?? []) as PlateRow[],
  );

  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();
  // Summen sind Formeln: Excel rechnet sie beim Öffnen frisch, auch wo
  // ExcelJS keinen Wert mitspeichert (Summe 0).
  workbook.calcProperties = { fullCalcOnLoad: true };
  const sheet = workbook.addWorksheet("Umsatzliste");

  const yellow: ExcelJS.Fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFFFF00" },
  };

  // Spaltennummern in ExcelJS beginnen bei 1.
  const blockCol = (index: number, offset: number) => index * BLOCK_WIDTH + 1 + offset;

  blocks.forEach((block, index) => {
    const col = (offset: number) => blockCol(index, offset);

    COLUMN_WIDTHS.forEach((width, offset) => {
      sheet.getColumn(col(offset)).width = width;
    });

    const title = sheet.getCell(1, col(0));
    title.value = block.name;
    title.font = { bold: true };

    HEADERS.forEach((header, offset) => {
      const cell = sheet.getCell(2, col(offset));
      cell.value = header;
      cell.font = { italic: true, size: 9, color: { argb: "FF7F7F7F" } };
    });
  });

  // Monat für Monat untereinander, nach jedem Monat die Summen und eine
  // leere Zeile. Ein Monat steht bei allen LKW auf derselben Höhe — so lässt
  // er sich quer über die LKW vergleichen; kürzere Blöcke bleiben unten leer.
  const months = [
    ...new Set(blocks.flatMap((block) => [...block.komplett, ...block.beilader].map((t) => t.month))),
  ].sort();

  const sumLine: Partial<ExcelJS.Borders> = { top: { style: "thin" } };
  const total = (values: (number | null)[]) =>
    roundCents(values.reduce<number>((sum, value) => sum + (value ?? 0), 0));

  let row = 3;
  for (const month of months) {
    const perBlock = blocks.map((block) => ({
      komplett: block.komplett.filter((trip) => trip.month === month),
      beilader: block.beilader.filter((trip) => trip.month === month),
    }));
    const height = Math.max(
      1,
      ...perBlock.map((p) => Math.max(p.komplett.length, p.beilader.length)),
    );
    const firstRow = row;
    const lastRow = row + height - 1;
    const sumRow = lastRow + 1;
    const totalRow = lastRow + 2;
    const monthName = MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;

    blocks.forEach((_, index) => {
      const col = (offset: number) => blockCol(index, offset);
      const { komplett, beilader } = perBlock[index];

      komplett.forEach((trip, i) => {
        const r = firstRow + i;
        if (trip.date) {
          const cell = sheet.getCell(r, col(0));
          cell.value = toExcelDate(trip.date);
          cell.numFmt = "dd.mm.yyyy";
        }
        sheet.getCell(r, col(1)).value = trip.freightKm;
        sheet.getCell(r, col(2)).value = trip.emptyKm;
        const price = sheet.getCell(r, col(3));
        price.value = trip.price;
        price.numFmt = "#,##0.00";
        sheet.getCell(r, col(4)).value = trip.direction || null;
      });

      // Gelb wie in der bisherigen Datei, auch in leeren Zellen neben den
      // Fahrten — so ist die Beilader-Spalte als solche erkennbar, auch wenn
      // es noch keinen Beilader gab.
      for (let r = firstRow; r <= sumRow; r++) {
        sheet.getCell(r, col(5)).fill = yellow;
      }

      beilader.forEach((trip, i) => {
        const cell = sheet.getCell(firstRow + i, col(5));
        cell.value = trip.price;
        cell.numFmt = "#,##0.00";
        // Zum Beilader steht in der Liste nur der Betrag. Welcher Auftrag
        // dahintersteht, zeigt die Notiz beim Darüberfahren mit der Maus.
        cell.note = [`Auftrag ${trip.orderNr}`, trip.date ? toGermanDate(trip.date) : null]
          .filter(Boolean)
          .join(" · ");
      });

      // Summen als Formel: Ändert der Chef in Excel einen Wert, stimmen sie
      // weiter. `result` ist der Wert, den Excel bis zum Neuberechnen zeigt.
      const label = sheet.getCell(sumRow, col(0));
      label.value = monthName;
      label.font = { bold: true };
      label.border = sumLine;

      const sumCell = (offset: number, values: (number | null)[], money: boolean) => {
        const letter = columnLetter(col(offset));
        const cell = sheet.getCell(sumRow, col(offset));
        cell.value = { formula: `SUM(${letter}${firstRow}:${letter}${lastRow})`, result: total(values) };
        cell.font = { bold: true };
        cell.border = sumLine;
        if (money) cell.numFmt = "#,##0.00";
      };
      sumCell(1, komplett.map((t) => t.freightKm), false);
      sumCell(2, komplett.map((t) => t.emptyKm), false);
      sumCell(3, komplett.map((t) => t.price), true);
      sheet.getCell(sumRow, col(4)).border = sumLine;
      sumCell(5, beilader.map((t) => t.price), true);

      // Gesamt = normale Fahrten + Beilader, unter der Preis-Spalte.
      const totalLabel = sheet.getCell(totalRow, col(0));
      totalLabel.value = "Gesamt";
      totalLabel.font = { bold: true };
      const priceLetter = columnLetter(col(3));
      const beiladerLetter = columnLetter(col(5));
      const totalCell = sheet.getCell(totalRow, col(3));
      totalCell.value = {
        formula: `${priceLetter}${sumRow}+${beiladerLetter}${sumRow}`,
        result: roundCents(
          total(komplett.map((t) => t.price)) + total(beilader.map((t) => t.price)),
        ),
      };
      totalCell.numFmt = "#,##0.00";
      totalCell.font = { bold: true };
    });

    // Eine Zeile frei bis zum nächsten Monat.
    row = totalRow + 2;
  }

  // Kennzeichen und Spaltenköpfe beim Scrollen stehen lassen.
  sheet.views = [{ state: "frozen", ySplit: 2 }];

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `Umsatzliste_${new Date().toISOString().slice(0, 10)}.xlsx`;

  return new Response(buffer, {
    headers: {
      ...corsHeaders,
      // octet-stream statt xlsx-Typ, siehe export-tank-entries: nur so
      // liefert supabase-js einen Blob statt kaputtem Text.
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
});
