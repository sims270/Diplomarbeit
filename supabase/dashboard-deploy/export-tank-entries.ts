// ============================================================================
// export-tank-entries — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/export-tank-entries/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts und _shared/verify-boss.ts
// stehen hier inline. Der Dashboard-Editor legt die eingefuegte Datei allein
// unter /tmp/.../source/index.ts ab, relative Imports laufen dort ins Leere.
//
// Sobald die Supabase CLI eingerichtet ist, ist die Repo-Fassung die
// massgebliche und diese Datei wird nicht mehr gebraucht.
// ============================================================================

import ExcelJS from "npm:exceljs@4.4.0";
import {
  createClient,
  type SupabaseClient,
  type User,
} from "jsr:@supabase/supabase-js@2";

// --- aus _shared/cors.ts ----------------------------------------------------
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// -------------------------------------------------------------- _shared/errors
const INTERNAL_ERROR_MESSAGE = "Interner Fehler. Bitte später erneut versuchen.";

// Meldungen von Postgres und Auth verraten Tabellen- und Constraint-Namen.
// Die Details landen deshalb nur im Log der Function.
function internalError(context: string, cause: unknown): Response {
  console.error(`[${context}]`, cause);
  return json({ error: INTERNAL_ERROR_MESSAGE }, 500);
}

// ----------------------------------------------------------- _shared/fetch-all
const FETCH_PAGE_SIZE = 1000;

// PostgREST liefert höchstens 1000 Zeilen je Abfrage. Ohne Blättern fehlten
// ab Zeile 1001 still Daten im Export. Die Abfrage braucht eine eindeutige
// Sortierung, sonst können Zeilen zwischen zwei Seiten verrutschen.
async function fetchAll<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += FETCH_PAGE_SIZE) {
    const { data, error } = await page(from, from + FETCH_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < FETCH_PAGE_SIZE) return rows;
  }
}

// --- aus _shared/verify-boss.ts ---------------------------------------------
interface VerifyBossResult {
  caller?: User;
  adminClient?: SupabaseClient;
  error?: string;
  status?: number;
}

// Confirms the request carries a valid session for a "boss" account, then
// hands back an admin client (service_role) for the caller to use. The
// service_role key never leaves this server-side runtime.
async function verifyBoss(req: Request): Promise<VerifyBossResult> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return { error: "Missing Authorization header", status: 401 };
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Scoped to the caller's own JWT — only used to find out who's calling.
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const {
    data: { user: caller },
    error: callerError,
  } = await callerClient.auth.getUser();

  if (callerError || !caller) {
    return { error: "Invalid or expired session", status: 401 };
  }

  // x-audit-actor: Mit dem Service-Role-Schlüssel ist auth.uid() leer. Das
  // Änderungsprotokoll (20261210120000_audit_log.sql) liest den Chef dann aus
  // diesem Header, aber nur bei service_role — ein Client kann ihn nicht fälschen.
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    global: { headers: { "x-audit-actor": caller.id } },
  });

  // app_role() mit dem JWT des Aufrufers statt eines Blicks in profiles: Nur so
  // zählt auch die E-Mail-Bestätigung (20261229110000_enforce_mfa.sql). Der
  // Service-Role-Schlüssel ginge daran vorbei.
  const { data: role, error: roleError } = await callerClient.rpc("app_role");
  if (roleError) {
    console.error("[verify-boss]", roleError);
    return { error: INTERNAL_ERROR_MESSAGE, status: 500 };
  }
  if (role !== "boss") {
    return { error: "Only a boss account can do this", status: 403 };
  }

  return { caller, adminClient };
}

// --- die eigentliche Function ----------------------------------------------
interface TankEntryRow {
  entry_date: string;
  license_plate: string;
  license_plate_key: string;
  km_stand: number;
  liters_diesel: string | number;
  liters_adblue: string | number | null;
  fuel_station: string;
  price_adblue: string | number | null;
  price_adblue_per_liter: string | number | null;
  price_per_liter: string | number | null;
  price_total: string | number | null;
}

// numeric kommt aus PostgREST als String — als Text in die Zelle
// geschrieben wäre die Spalte in Excel nicht summierbar.
function toNumber(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

const MONTH_NAMES = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

interface SheetGroup {
  year: number;
  /** 1–12 */
  month: number;
  plateKey: string;
  entries: TankEntryRow[];
}

/**
 * Ein Arbeitsblatt je Kennzeichen und Monat — dieselbe Aufteilung, die die
 * bisherige Excel-Datei des Chefs von Hand hatte ("Juni_LNTSHO1",
 * "Juli_GR400FX").
 *
 * Die Zeilen kommen bereits nach Kennzeichen und Datum sortiert aus der
 * Datenbank; da Map die Einfügereihenfolge erhält, stehen die Einträge
 * innerhalb eines Blatts damit automatisch chronologisch. Sortiert wird
 * hier nur noch die Reihenfolge der Blätter selbst.
 */
function groupByMonthAndPlate(rows: TankEntryRow[]): SheetGroup[] {
  const groups = new Map<string, SheetGroup>();

  for (const row of rows) {
    const [year, month] = row.entry_date.split("-").map(Number);
    const plateKey = row.license_plate_key || row.license_plate;
    const key = `${year}-${month}-${plateKey}`;

    const existing = groups.get(key);
    if (existing) {
      existing.entries.push(row);
    } else {
      groups.set(key, { year, month, plateKey, entries: [row] });
    }
  }

  // Chronologisch, innerhalb eines Monats alphabetisch nach Kennzeichen.
  return [...groups.values()].sort(
    (a, b) =>
      a.year - b.year ||
      a.month - b.month ||
      a.plateKey.localeCompare(b.plateKey),
  );
}

/**
 * Excel verbietet in Blattnamen : \ / ? * [ ] und begrenzt sie auf 31
 * Zeichen. Das Kennzeichen reißt das normalerweise nicht, aber der Wert
 * kommt aus einem Freitextfeld — ungeprüft würde ein einziger Schrägstrich
 * die ganze Datei unlesbar machen.
 */
function sanitizeSheetName(raw: string): string {
  const cleaned = raw.replace(/[:\\/?*[\]]/g, "-").slice(0, 31);
  return cleaned || "Tankliste";
}

/**
 * Bevorzugt "Juli_GR400FX", genau wie in der bisherigen Datei. Der Jahres-
 * zusatz greift nur, wenn derselbe Monatsname mit demselben Kennzeichen in
 * zwei Jahren vorkommt: Excel lässt zwei gleichnamige Blätter nicht zu, und
 * der Export enthält alle je erfassten Tankvorgänge — ohne diesen Ausweg
 * wäre die Datei ab dem dreizehnten Monat nicht mehr erzeugbar.
 */
function toSheetName(group: SheetGroup, taken: Set<string>): string {
  const month = MONTH_NAMES[group.month - 1];

  // Nur der Platzhalter für "noch keine Tankvorgänge" hat keinen Monat.
  if (!month) {
    const name = sanitizeSheetName(group.plateKey);
    taken.add(name);
    return name;
  }

  const candidates = [
    `${month}_${group.plateKey}`,
    `${month} ${group.year}_${group.plateKey}`,
  ];

  for (const candidate of candidates) {
    const name = sanitizeSheetName(candidate);
    if (!taken.has(name)) {
      taken.add(name);
      return name;
    }
  }

  // Nur noch erreichbar, wenn das Kürzen auf 31 Zeichen zwei Namen
  // gleichgemacht hat.
  let suffix = 2;
  let name = sanitizeSheetName(`${candidates[1]} (${suffix})`);
  while (taken.has(name)) {
    suffix += 1;
    name = sanitizeSheetName(`${candidates[1]} (${suffix})`);
  }
  taken.add(name);
  return name;
}

/**
 * Wie viele Tage der Monat hat. Tag 0 des Folgemonats ist der letzte Tag
 * des gesuchten — damit stimmen Februar und Schaltjahre ohne Sonderfall.
 */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function toIsoDate(year: number, month: number, day: number): string {
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

/**
 * ExcelJS rechnet ein JS-Date über UTC in die Excel-Serienzahl um. Ein aus
 * 'YYYY-MM-DD' gebautes Date liegt auf UTC-Mitternacht und kippt dabei je
 * nach Zeitzone auf den Vortag. Mittags verankert übersteht das Datum jede
 * Verschiebung, ohne dass die Zelle ihren echten Datumstyp verliert.
 */
function toExcelDate(isoDate: string): Date | string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** Was die Auswertung unter einem Monatsblatt braucht. */
interface SummaryInput {
  /** Excel-Zeile der ersten Tankung im Monat (= erste Volltankung). */
  firstRow: number;
  /** Excel-Zeile der letzten Tankung im Monat (= letzte Volltankung). */
  lastRow: number;
  /** Letzte Zeile des Tageskalenders. */
  lastCalendarRow: number;
  firstKm: number;
  lastKm: number;
  dieselTotal: number;
  dieselFirst: number;
  dieselCost: number;
  adblueTotal: number;
  adblueCost: number;
}

/**
 * Die Auswertung unter dem Kalender — derselbe Block, den die Excel-Datei
 * des Chefs unten im Blatt hatte.
 *
 * Gerechnet wird von Volltankung zu Volltankung: Die gefahrenen km sind der
 * km-Stand der letzten Tankung im Monat minus den der ersten. Der Diesel der
 * ersten Tankung zählt für den Verbrauch nicht mit — er wurde vor dieser
 * Strecke verfahren und füllt den Tank nur auf den Ausgangsstand. Erst die
 * Liter danach gehören zu den gefahrenen km.
 *
 * Als Formeln statt fester Zahlen, damit die Werte mitrechnen, wenn der
 * Chef in der Datei noch etwas korrigiert. Das mitgegebene Ergebnis ist nur
 * der Anzeigewert für Programme, die nicht selbst rechnen (Vorschau am
 * Handy, Mail-Anhang) — Excel rechnet beim Öffnen neu.
 */
function addSummary(sheet: ExcelJS.Worksheet, s: SummaryInput): void {
  const km = s.lastKm - s.firstKm;
  const dieselAfterFirst = s.dieselTotal - s.dieselFirst;
  const consumption = km > 0 ? (dieselAfterFirst / km) * 100 : "";
  const calendar = (col: string) => `${col}2:${col}${s.lastCalendarRow}`;

  // Zwei Leerzeilen Abstand zum Kalender, wie in der bisherigen Datei,
  // darunter die Überschrift. Die Reihenfolge unten legt fest, in welcher
  // Zeile km und Liter landen.
  const titleRow = s.lastCalendarRow + 3;
  const start = titleRow + 1;
  const kmRow = start;
  const afterFirstRow = start + 2;

  // Bei nur einer Tankung im Monat bleibt der Bereich "ohne erste Tankung"
  // leer — SUM über eine umgedrehte Spanne (C5:C4) würde die erste Tankung
  // wieder mitzählen.
  const afterFirstFormula =
    s.lastRow > s.firstRow ? `SUM(C${s.firstRow + 1}:C${s.lastRow})` : "0";

  const rows: {
    label: string;
    formula: string;
    result: number | string;
    numFmt: string;
    /** Die Kennzahl, nach der der Chef sucht — farbig hervorgehoben. */
    highlight?: boolean;
    /** Erste Zeile eines neuen Abschnitts — dickere Linie darüber. */
    sectionStart?: boolean;
  }[] = [
    {
      label: "Gefahrene km",
      formula: `B${s.lastRow}-B${s.firstRow}`,
      result: km,
      numFmt: '#,##0 "km"',
    },
    {
      label: "Diesel gesamt",
      formula: `SUM(${calendar("C")})`,
      result: s.dieselTotal,
      numFmt: '#,##0.00 "l"',
    },
    {
      label: "Diesel ohne 1. Tankung",
      formula: afterFirstFormula,
      result: dieselAfterFirst,
      numFmt: '#,##0.00 "l"',
    },
    {
      label: "Ø-Verbrauch / 100 km",
      // Ohne gefahrene km (nur eine Tankung) gibt es keinen Verbrauch —
      // leer statt #DIV/0!.
      formula: `IF(C${kmRow}>0,C${afterFirstRow}/C${kmRow}*100,"")`,
      result: consumption,
      numFmt: '#,##0.00 "l"',
      highlight: true,
    },
    {
      label: "Dieselkosten / Monat",
      formula: `SUM(${calendar("I")})`,
      result: s.dieselCost,
      numFmt: '"EUR" #,##0.00',
    },
    {
      label: "AdBlue gesamt",
      formula: `SUM(${calendar("D")})`,
      result: s.adblueTotal,
      numFmt: '#,##0.00 "l"',
      sectionStart: true,
    },
    {
      label: "AdBlue-Kosten / Monat",
      formula: `SUM(${calendar("F")})`,
      result: s.adblueCost,
      numFmt: '"EUR" #,##0.00',
    },
  ];

  const thin = { style: "thin" as const, color: { argb: "FFBFBFBF" } };
  const thick = { style: "medium" as const, color: { argb: "FF9B2321" } };
  const lastRow = start + rows.length - 1;

  // Überschrift in der Primärfarbe, wie die Kopfzeile der Tabelle.
  const title = sheet.getCell(`A${titleRow}`);
  title.value = "Monatsauswertung";
  title.numFmt = "General";
  title.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF9B2321" } };
  title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  title.border = { top: thick, left: thick, right: thick, bottom: thick };
  // Erst nach dem Formatieren verbinden: ExcelJS gibt den Stil nur beim
  // Verbinden an B und C weiter — sonst fehlt dort Rahmen und Farbe.
  sheet.mergeCells(`A${titleRow}:C${titleRow}`);
  sheet.getRow(titleRow).height = 22;

  rows.forEach((entry, index) => {
    const rowNumber = start + index;
    sheet.getRow(rowNumber).height = 18;

    // Rahmen: außen in der Primärfarbe, innen dünn grau, zwischen Diesel
    // und AdBlue eine kräftigere Trennlinie.
    const border = {
      top: entry.sectionStart ? thick : thin,
      bottom: rowNumber === lastRow ? thick : thin,
      left: thin,
      right: thin,
    };

    // Die Bezeichnung über A und B, damit sie neben den schmalen
    // Datenspalten Platz hat; der Wert steht in C unter den Litern.
    const label = sheet.getCell(`A${rowNumber}`);
    label.value = entry.label;
    // Sonst erbt die Zelle das Datumsformat der Spalte A.
    label.numFmt = "General";
    label.font = { bold: entry.highlight ?? false };
    label.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: entry.highlight ? "FFF6DEDD" : "FFF2F2F2" },
    };
    label.alignment = { vertical: "middle", indent: 1 };
    label.border = { ...border, left: thick };
    sheet.mergeCells(`A${rowNumber}:B${rowNumber}`);

    const value = sheet.getCell(`C${rowNumber}`);
    value.value = { formula: entry.formula, result: entry.result };
    value.numFmt = entry.numFmt;
    value.font = entry.highlight
      ? { bold: true, color: { argb: "FF9B2321" } }
      : { bold: true };
    if (entry.highlight) {
      value.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF6DEDD" } };
    }
    value.alignment = { vertical: "middle", horizontal: "right" };
    value.border = { ...border, right: thick };
  });
}

// --- aus _shared/export-year.ts ---------------------------------------------
// Jahr einer Excel-Liste (Tankliste, Umsatzlisten, Gewinnliste, Reisekosten).
//
// Jede Liste gibt es je Jahr als eigene Datei ("Tankliste_2027.xlsx"). Die App
// schickt das Jahr im JSON-Body mit: { "year": 2027 }. Ohne Angabe gilt das
// laufende Jahr in Wien. null = ungültige Angabe, die Function antwortet 400.

function currentViennaYear(): number {
  return Number(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna", year: "numeric" }).format(
      new Date(),
    ),
  );
}

async function readExportYear(req: Request): Promise<number | null> {
  let body: unknown = null;
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    return null;
  }

  const raw = body && typeof body === "object" ? (body as { year?: unknown }).year : undefined;
  if (raw === undefined || raw === null) return currentViennaYear();
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 2020 && raw <= 2100
    ? raw
    : null;
}

/** Feste Kennung für die App, die sie übersetzt. */
const INVALID_YEAR = "INVALID_YEAR";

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

  let rows: TankEntryRow[];
  try {
    rows = await fetchAll<TankEntryRow>((from, to) =>
      adminClient
        .from("tank_entries")
        .select(
          "entry_date, license_plate, license_plate_key, km_stand, liters_diesel, liters_adblue, fuel_station, price_adblue, price_adblue_per_liter, price_per_liter, price_total",
        )
        .gte("entry_date", `${year}-01-01`)
        .lte("entry_date", `${year}-12-31`)
        .order("license_plate_key", { ascending: true })
        .order("entry_date", { ascending: true })
        // Zwei Tankungen am selben Tag: der km-Stand legt fest, welche die
        // erste ist — die Auswertung rechnet ab der ersten Volltankung.
        .order("km_stand", { ascending: true })
        // Eindeutig, damit beim Blättern keine Zeile verrutscht.
        .order("id", { ascending: true })
        .range(from, to)
    );
  } catch (queryError) {
    return internalError("export-tank-entries", queryError);
  }

  // Gruppiert wird über den normalisierten Schlüssel, damit "GR400FX" und
  // "gr 400 fx" auf demselben Blatt landen.
  const groups = groupByMonthAndPlate(rows);

  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();

  // Eine Mappe ohne Arbeitsblatt ist keine gültige xlsx-Datei — solange
  // noch niemand getankt hat, braucht es trotzdem eines.
  if (groups.length === 0) {
    groups.push({ year: 0, month: 0, plateKey: "Tankliste", entries: [] });
  }

  const takenSheetNames = new Set<string>();

  for (const group of groups) {
    const sheet = workbook.addWorksheet(toSheetName(group, takenSheetNames));
    const entries = group.entries;

    // Preis/Liter und Preis ges. trägt der Chef in der App ein (siehe
    // 20260914110000_add_prices_to_tank_entries.sql). Stehen sie hier mit
    // drin, ist jeder Export vollständig — die Datei darf bei jedem Export
    // neu geschrieben werden, ohne dass nachgetragene Preise verloren gehen.
    // Keine Formel für die Gesamtsumme: Auf dem Beleg steht sie oft inklusive
    // AdBlue oder mit Rabatt, Liter mal Literpreis wäre dann falsch.
    sheet.columns = [
      { header: "Datum", key: "date", width: 14 },
      { header: "km-Stand", key: "km", width: 14 },
      { header: "Liter Diesel", key: "diesel", width: 14 },
      { header: "Liter AdBlue", key: "adblue", width: 14 },
      { header: "AdBlue Preis/Liter", key: "priceAdbluePerLiter", width: 18 },
      { header: "Preis AdBlue", key: "priceAdblue", width: 14 },
      { header: "Tankstelle/Ort", key: "station", width: 32 },
      { header: "Preis/Liter", key: "pricePerLiter", width: 14 },
      { header: "Preis ges.", key: "priceTotal", width: 16 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
    headerRow.fill = {
      type: "pattern",
      pattern: "solid",
      // RAL 3002 (#9b2321) — die Primärfarbe der App.
      fgColor: { argb: "FF9B2321" },
    };
    headerRow.alignment = { vertical: "middle", horizontal: "center" };

    // Die Tankvorgänge nach Tag im Monat vorsortieren.
    const byDay = new Map<number, TankEntryRow[]>();
    for (const entry of entries) {
      const day = Number(entry.entry_date.split("-")[2]);
      const existing = byDay.get(day);
      if (existing) {
        existing.push(entry);
      } else {
        byDay.set(day, [entry]);
      }
    }

    // Der Monat steht durchgehend im Blatt — jeder Tag von 1 bis 30/31
    // bekommt eine Zeile, auch wenn nicht getankt wurde. Genau so sah das
    // bisherige Blatt des Chefs aus: ein Kalender, in dem nur an Tanktagen
    // etwas steht. (group.month ist 0 beim Platzhalterblatt für "noch
    // keine Tankvorgänge" — das bleibt leer.)
    // Für die Auswertung unter dem Kalender: wo die erste und letzte
    // Tankung steht und was sich über den Monat summiert.
    let summary: SummaryInput | null = null;

    if (group.month >= 1) {
      const lastDay = daysInMonth(group.year, group.month);

      for (let day = 1; day <= lastDay; day++) {
        const isoDate = toIsoDate(group.year, group.month, day);
        const dayEntries = byDay.get(day) ?? [];

        if (dayEntries.length === 0) {
          // Tag ohne Tankvorgang: nur das Datum, alle anderen Zellen leer.
          sheet.addRow({ date: toExcelDate(isoDate) });
          continue;
        }

        // Wurde an einem Tag mehrfach getankt, bekommt jeder Vorgang seine
        // eigene Zeile unter demselben Datum — sonst ginge einer verloren.
        for (const entry of dayEntries) {
          const row = sheet.addRow({
            date: toExcelDate(isoDate),
            km: entry.km_stand,
            diesel: toNumber(entry.liters_diesel),
            // Leer lassen statt 0 — auf dem Zettel steht dort ein Strich,
            // wenn nichts nachgefüllt wurde.
            adblue: entry.liters_adblue === null ? null : toNumber(entry.liters_adblue),
            priceAdbluePerLiter:
              entry.price_adblue_per_liter === null ? null : toNumber(entry.price_adblue_per_liter),
            priceAdblue: entry.price_adblue === null ? null : toNumber(entry.price_adblue),
            station: entry.fuel_station,
            // Leer, solange der Chef den Preis noch nicht eingetragen hat —
            // so fällt eine fehlende Zeile in Excel sofort auf.
            pricePerLiter: entry.price_per_liter === null ? null : toNumber(entry.price_per_liter),
            priceTotal: entry.price_total === null ? null : toNumber(entry.price_total),
          });

          const diesel = toNumber(entry.liters_diesel);
          if (!summary) {
            summary = {
              firstRow: row.number,
              lastRow: row.number,
              lastCalendarRow: row.number,
              firstKm: entry.km_stand,
              lastKm: entry.km_stand,
              dieselTotal: 0,
              dieselFirst: diesel,
              dieselCost: 0,
              adblueTotal: 0,
              adblueCost: 0,
            };
          }
          summary.lastRow = row.number;
          summary.lastKm = entry.km_stand;
          summary.dieselTotal += diesel;
          summary.dieselCost += entry.price_total === null ? 0 : toNumber(entry.price_total);
          summary.adblueTotal += entry.liters_adblue === null ? 0 : toNumber(entry.liters_adblue);
          summary.adblueCost += entry.price_adblue === null ? 0 : toNumber(entry.price_adblue);
        }
      }
    }

    sheet.getColumn("date").numFmt = "dd.mm.yyyy";
    sheet.getColumn("km").numFmt = "#,##0";
    sheet.getColumn("diesel").numFmt = "#,##0.00";
    sheet.getColumn("adblue").numFmt = "#,##0.00";
    // Zwei bis vier Nachkommastellen: zeigt einen Literpreis (0,8900) wie
    // einen Betrag (12,50) so, wie er eingetragen wurde.
    sheet.getColumn("priceAdbluePerLiter").numFmt = "#,##0.0000";
    sheet.getColumn("priceAdblue").numFmt = "#,##0.00##";
    // Vier Nachkommastellen, weil Literpreise so notiert werden (1,3775).
    sheet.getColumn("pricePerLiter").numFmt = "#,##0.0000";
    sheet.getColumn("priceTotal").numFmt = '"EUR" #,##0.00';

    // Erst nach den Spaltenformaten: die gelten für jede schon vorhandene
    // Zelle der Spalte und würden die Formate der Auswertung überschreiben.
    if (summary) {
      summary.lastCalendarRow = sheet.rowCount;
      addSummary(sheet, summary);
    }

    // Kopfzeile beim Scrollen stehen lassen — die Blätter werden mit der
    // Zeit lang.
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `Tankliste_${year}.xlsx`;

  return new Response(buffer, {
    headers: {
      ...corsHeaders,
      // Bewusst octet-stream statt des exakten xlsx-Typs: supabase-js
      // entscheidet in functions.invoke anhand des Content-Type, wie es den
      // Body liest, und kennt dabei nur json, octet-stream,
      // text/event-stream und multipart/form-data. Alles andere — der
      // xlsx-Typ eingeschlossen — landet im text()-Zweig, und der macht aus
      // der Binärdatei unbrauchbaren UTF-8-Text. Mit octet-stream kommt ein
      // echter Blob an, dem der Client beim Speichern den richtigen
      // xlsx-Typ gibt (siehe app/services/tankEntryService.ts).
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
});
