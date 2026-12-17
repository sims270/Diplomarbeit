// Supabase Edge Function: export-travel-costs
//
// Baut aus den Reisekosten aller eigenen Fahrer eine .xlsx-Datei — ein
// Arbeitsblatt je Monat und Fahrer ("Oktober_plasch"), aufgebaut wie die
// bisherige Reisekosten-Tabelle des Chefs und im Farbschema der Tankliste.
// Links steht, was der Fahrer eingetragen hat, rechts Tagesgeld und
// Nächtigung (_shared/travel-costs.ts). Vom Chef geänderte Beträge sind
// rosa hinterlegt. Tabelle und Sätze:
// supabase/migrations/20261206100000_travel_costs.sql.
//
// Einspielen: supabase/dashboard-deploy/export-travel-costs.ts

import ExcelJS from "npm:exceljs@4.4.0";
import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { fetchAll } from "../_shared/fetch-all.ts";
import {
  calculateTravelCosts,
  INLAND_COUNTRY,
  matchRateCountry,
  type TravelCostAmounts,
  type TravelCostRate,
  type TravelCostSegments,
} from "../_shared/travel-costs.ts";
import { verifyBoss } from "../_shared/verify-boss.ts";
import { INVALID_YEAR, readExportYear } from "../_shared/export-year.ts";

interface EntryRow {
  id: string;
  driver_id: string | null;
  driver_name: string;
  license_plate: string;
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

const MONTH_NAMES = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

// Farben wie in der Tankliste: RAL 3002 (#9b2321), helles Rosa, Grau.
const PRIMARY = "FF9B2321";
const SOFT = "FFF6DEDD";
const GREY = "FFF2F2F2";
const WHITE = "FFFFFFFF";

const thin = { style: "thin" as const, color: { argb: "FFBFBFBF" } };
const thick = { style: "medium" as const, color: { argb: PRIMARY } };

const toAmount = (value: string | number | null) => (value === null ? null : Number(value));

/** Mittags verankert, damit das Datum in keiner Zeitzone auf den Vortag kippt. */
function toExcelDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

function sanitizeSheetName(raw: string): string {
  return raw.replace(/[:\\/?*[\]]/g, "-").slice(0, 31) || "Reisekosten";
}

interface SheetGroup {
  year: number;
  month: number;
  driverKey: string;
  driverName: string;
  entries: EntryRow[];
}

function groupByMonthAndDriver(rows: EntryRow[]): SheetGroup[] {
  const groups = new Map<string, SheetGroup>();
  for (const row of rows) {
    const [year, month] = row.entry_date.split("-").map(Number);
    // Gelöschte Fahrer haben keine ID mehr, dann zählt der gespeicherte Name.
    const driverKey = row.driver_id ?? `name:${row.driver_name}`;
    const key = `${year}-${month}-${driverKey}`;
    const group = groups.get(key) ?? { year, month, driverKey, driverName: "", entries: [] };
    group.entries.push(row);
    if (row.driver_name) group.driverName = row.driver_name;
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) => a.year - b.year || a.month - b.month || a.driverName.localeCompare(b.driverName),
  );
}

function toSheetName(group: SheetGroup, taken: Set<string>): string {
  const name = group.driverName || "Fahrer";
  const month = MONTH_NAMES[group.month - 1];
  const candidates = [`${month}_${name}`, `${month} ${group.year}_${name}`];
  for (const candidate of candidates) {
    const sheetName = sanitizeSheetName(candidate);
    if (!taken.has(sheetName)) {
      taken.add(sheetName);
      return sheetName;
    }
  }
  let suffix = 2;
  while (taken.has(sanitizeSheetName(`${candidates[1]} (${suffix})`))) suffix += 1;
  const sheetName = sanitizeSheetName(`${candidates[1]} (${suffix})`);
  taken.add(sheetName);
  return sheetName;
}

// Spalten wie in der Tabelle des Chefs: links der Zettel, rechts die Beträge.
const COLUMNS = [
  { key: "date", header: "Datum", width: 12 },
  { key: "inland", header: "Inland", width: 12 },
  { key: "inlandFrom", header: "von", width: 7 },
  { key: "inlandUntil", header: "bis", width: 7 },
  { key: "border", header: "Grenze", width: 14 },
  { key: "country", header: "Ausland", width: 14 },
  { key: "abroadFrom", header: "von", width: 7 },
  { key: "abroadUntil", header: "bis", width: 7 },
  { key: "amountInland", header: "Inland", width: 11 },
  { key: "amountAbroad", header: "Ausland", width: 11 },
  { key: "nightAbroad", header: "Ausland", width: 11 },
  { key: "nightInland", header: "Inland", width: 11 },
] as const;
const AMOUNT_KEYS = ["amountInland", "amountAbroad", "nightAbroad", "nightInland"] as const;
const AMOUNT_FIELDS: Record<(typeof AMOUNT_KEYS)[number], keyof TravelCostAmounts> = {
  amountInland: "inland",
  amountAbroad: "abroad",
  nightAbroad: "nightAbroad",
  nightInland: "nightInland",
};
const LAST_COL = "L";

function writeSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  group: SheetGroup,
  computed: Map<string, TravelCostAmounts>,
  rates: TravelCostRate[],
): void {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = COLUMNS.map((col) => ({ key: col.key, width: col.width }));

  // Zeile 1: Titel wie "Reisekosten Oktober 2026_Plasch Werner".
  sheet.mergeCells(`A1:${LAST_COL}1`);
  const title = sheet.getCell("A1");
  title.value = `Reisekosten ${MONTH_NAMES[group.month - 1]} ${group.year}_${group.driverName || "Fahrer"}`;
  title.font = { bold: true, size: 16, color: { argb: WHITE } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: PRIMARY } };
  title.alignment = { vertical: "middle", horizontal: "center" };
  sheet.getRow(1).height = 30;

  // Zeile 2: Kennzeichen vom Zettel.
  const plates = [...new Set(group.entries.map((e) => e.license_plate).filter(Boolean))];
  const plateCell = sheet.getCell("A2");
  plateCell.value = `Kennzeichen: ${plates.join(", ") || "—"}`;
  plateCell.font = { bold: true };
  sheet.mergeCells(`A2:${LAST_COL}2`);

  // Zeilen 3 und 4: Kopf in der Primärfarbe, darüber die Gruppen.
  const header = sheet.getRow(4);
  COLUMNS.forEach((col, index) => {
    header.getCell(index + 1).value = col.header;
  });
  sheet.getCell("I3").value = "Tagesgeld";
  sheet.getCell("K3").value = "Nächtigungen";
  for (const rowNumber of [3, 4]) {
    const row = sheet.getRow(rowNumber);
    for (let col = 1; col <= COLUMNS.length; col++) {
      const cell = row.getCell(col);
      cell.font = { bold: true, color: { argb: WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: PRIMARY } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = { left: thin, right: thin, top: thin, bottom: thin };
    }
    row.height = 18;
  }
  sheet.mergeCells("I3:J3");
  sheet.mergeCells("K3:L3");

  // Einträge: nach Datum, innerhalb des Tages nach Uhrzeit (wie die Rechnung).
  const order = [...computed.keys()];
  const entries = [...group.entries].sort(
    (a, b) => a.entry_date.localeCompare(b.entry_date) || order.indexOf(a.id) - order.indexOf(b.id),
  );

  const firstDataRow = 5;
  for (const entry of entries) {
    const calc = computed.get(entry.id) ?? {
      inland: null, abroad: null, nightAbroad: null, nightInland: null,
    };
    const overrides: TravelCostAmounts = {
      inland: toAmount(entry.amount_inland),
      abroad: toAmount(entry.amount_abroad),
      nightAbroad: toAmount(entry.amount_night_abroad),
      nightInland: toAmount(entry.amount_night_inland),
    };

    const row = sheet.addRow({
      date: toExcelDate(entry.entry_date),
      inland: entry.inland_from ? INLAND_COUNTRY : null,
      inlandFrom: entry.inland_from,
      inlandUntil: entry.inland_until,
      border: entry.border || null,
      // Nur das Land, auch wenn ein alter Eintrag den Ort dahinter hat
      // ("Frankreich, 25640 Champoux"). Orte stehen nur in der App.
      country: entry.abroad_from ? matchRateCountry(entry.country, rates) ?? entry.country : null,
      abroadFrom: entry.abroad_from,
      abroadUntil: entry.abroad_until,
    });

    for (const key of AMOUNT_KEYS) {
      const field = AMOUNT_FIELDS[key];
      const override = overrides[field];
      const value = override ?? calc[field];
      const cell = row.getCell(key);
      // 0 bleibt leer, wie in der bisherigen Tabelle.
      cell.value = value ? value : null;
      if (override !== null) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } };
      }
    }

    row.eachCell({ includeEmpty: true }, (cell, col) => {
      if (col > COLUMNS.length) return;
      cell.border = { left: thin, right: thin, top: thin, bottom: thin };
      cell.alignment = { vertical: "middle", horizontal: col >= 9 ? "right" : col === 1 || col === 2 || col === 5 || col === 6 ? "left" : "center" };
    });
  }
  const lastDataRow = Math.max(sheet.rowCount, firstDataRow);

  sheet.getColumn("date").numFmt = "dd.mm.yyyy";
  for (const key of AMOUNT_KEYS) sheet.getColumn(key).numFmt = "#,##0.00";

  // Summen als Formeln, damit sie mitrechnen, wenn in Excel noch etwas
  // geändert wird.
  const sumRowNumber = lastDataRow + 2;
  const sumRow = sheet.getRow(sumRowNumber);
  sumRow.getCell("H").value = "Summe";
  const totalRowNumber = sumRowNumber + 1;
  const totalRow = sheet.getRow(totalRowNumber);
  totalRow.getCell("H").value = "Gesamt";
  for (const key of AMOUNT_KEYS) {
    const letter = sheet.getColumn(key).letter;
    let result = 0;
    for (let r = firstDataRow; r <= lastDataRow; r++) {
      const value = sheet.getCell(`${letter}${r}`).value;
      if (typeof value === "number") result += value;
    }
    sumRow.getCell(key).value = {
      formula: `SUM(${letter}${firstDataRow}:${letter}${lastDataRow})`,
      result: Math.round(result * 100) / 100,
    };
  }
  totalRow.getCell("L").value = {
    formula: `SUM(I${sumRowNumber}:L${sumRowNumber})`,
    result: AMOUNT_KEYS.reduce((sum, key) => {
      const value = sumRow.getCell(key).value as { result?: number };
      return sum + (value?.result ?? 0);
    }, 0),
  };
  sheet.mergeCells(`I${totalRowNumber}:K${totalRowNumber}`);

  for (const [rowNumber, highlight] of [[sumRowNumber, false], [totalRowNumber, true]] as const) {
    const row = sheet.getRow(rowNumber);
    row.height = 20;
    for (const letter of ["H", "I", "J", "K", "L"]) {
      const cell = row.getCell(letter);
      cell.font = { bold: true, color: { argb: highlight ? PRIMARY : "FF000000" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: highlight ? SOFT : GREY } };
      cell.numFmt = "#,##0.00";
      cell.alignment = { vertical: "middle", horizontal: letter === "H" ? "left" : "right", indent: letter === "H" ? 1 : 0 };
      cell.border = {
        top: rowNumber === sumRowNumber ? thick : thin,
        bottom: rowNumber === totalRowNumber ? thick : thin,
        left: letter === "H" ? thick : thin,
        right: letter === "L" ? thick : thin,
      };
    }
  }

  const legend = sheet.getCell(`A${totalRowNumber + 2}`);
  legend.value = "Rosa hinterlegt: vom Chef in der App geändert. Alle anderen Beträge sind berechnet.";
  legend.font = { italic: true, color: { argb: "FF7F7F7F" } };

  // Kopf beim Scrollen stehen lassen; A4-Querformat zum Ausdrucken.
  sheet.views = [{ state: "frozen", ySplit: 4 }];
  sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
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

  let rows: EntryRow[];
  let rates: TravelCostRate[];
  try {
    rows = await fetchAll<EntryRow>((from, to) =>
      adminClient
        .from("travel_cost_entries")
        .select(
          "id, driver_id, driver_name, license_plate, entry_date, inland_from, inland_until, border, country, abroad_from, abroad_until, amount_inland, amount_abroad, amount_night_abroad, amount_night_inland",
        )
        .gte("entry_date", `${year}-01-01`)
        .lte("entry_date", `${year}-12-31`)
        .order("entry_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    );
    const { data: rateRows, error: rateError } = await adminClient
      .from("travel_cost_rates")
      .select("country, valid_from, day_rate, night_rate");
    if (rateError) throw rateError;
    rates = (rateRows ?? []).map((rate) => ({
      country: rate.country,
      validFrom: rate.valid_from,
      dayRate: Number(rate.day_rate),
      nightRate: rate.night_rate === null ? null : Number(rate.night_rate),
    }));
  } catch (queryError) {
    return internalError("export-travel-costs", queryError);
  }

  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();
  const groups = groupByMonthAndDriver(rows);

  // Eine Mappe ohne Blatt ist keine gültige xlsx-Datei.
  if (groups.length === 0) {
    workbook.addWorksheet("Reisekosten").getCell("A1").value = "Noch keine Reisekosten erfasst.";
  }

  const taken = new Set<string>();
  for (const group of groups) {
    const segments: TravelCostSegments[] = group.entries.map((entry) => ({
      id: entry.id,
      entryDate: entry.entry_date,
      inlandFrom: entry.inland_from,
      inlandUntil: entry.inland_until,
      border: entry.border,
      country: entry.country,
      abroadFrom: entry.abroad_from,
      abroadUntil: entry.abroad_until,
    }));
    writeSheet(workbook, toSheetName(group, taken), group, calculateTravelCosts(segments, rates), rates);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `Reisekosten_${year}.xlsx`;

  return new Response(buffer, {
    headers: {
      ...corsHeaders,
      // octet-stream, damit supabase-js einen Blob liefert (siehe
      // export-tank-entries).
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
});
