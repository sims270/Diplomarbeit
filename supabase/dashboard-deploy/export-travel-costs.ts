// ============================================================================
// export-travel-costs — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/export-travel-costs/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/errors.ts,
// _shared/fetch-all.ts, _shared/travel-costs.ts und _shared/verify-boss.ts
// stehen hier inline. Der Dashboard-Editor legt die eingefuegte Datei allein
// unter /tmp/.../source/index.ts ab, relative Imports laufen dort ins Leere.
// ============================================================================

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
import {
  createClient,
  type SupabaseClient,
  type User,
} from "jsr:@supabase/supabase-js@2";

// ---------------------------------------------------------------- _shared/cors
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
const PAGE_SIZE = 1000;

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
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

// -------------------------------------------------------- _shared/travel-costs
// Reisekosten der eigenen Fahrer: Was der Fahrer auf den Zettel schreibt
// (Datum, Inland von/bis, Grenze, Land, Ausland von/bis), rechnet diese
// Datei in Tagesgeld und Nächtigung um.
//
// lib/travelCosts.ts und supabase/functions/_shared/travel-costs.ts sind
// IDENTISCH: Die App zeigt dem Chef dieselben Beträge, die der Excel-Export
// schreibt. Bei Änderungen beide Dateien gleich halten (und die
// Dashboard-Fassung von export-travel-costs).
//
// Die Regeln sind aus der Oktober-Tabelle des Chefs abgeleitet. Passt ein
// Betrag nicht, überschreibt ihn der Chef in der App; die Überschreibung gilt
// dann statt des berechneten Werts.
//
//   * Gezählt wird je angefangene Stunde, höchstens 12 Stunden am Tag.
//   * Eine Stunde ist ein Zwölftel des Tagessatzes (Inland 27,60 € → 2,30 €).
//   * Ausland zuerst: Die Stunden im Ausland werden nach dem Satz des Landes
//     bezahlt, das Inland bekommt den Rest bis 12. Beispiel 27.10.: 20 Stunden
//     unterwegs, davon 11 in Deutschland → 11 Std. Deutschland, 1 Std. Inland.
//   * Die Sätze ändern sich jährlich. Jeder Tag wird mit dem Satz gerechnet,
//     der an diesem Tag galt (valid_from), damit alte Monate beim erneuten
//     Export gleich bleiben.
//   * Nächtigung: wenn der Fahrer um 24:00 noch unterwegs ist, nach dem Land,
//     in dem er dann ist. Nicht an Tagen mit weniger als 3 Stunden (wie am
//     04.10.: Abfahrt 22:00).

const INLAND_COUNTRY = 'Österreich';

const MAX_HOURS_PER_DAY = 12;
const MIN_MINUTES_FOR_NIGHT = 3 * 60;
const DAY_MINUTES = 24 * 60;

interface TravelCostRate {
  country: string;
  /** Ab diesem Tag gilt der Satz ('YYYY-MM-DD'), bis ein neuerer kommt. */
  validFrom: string;
  /** Tagessatz für 12 Stunden */
  dayRate: number;
  /** Nächtigungsgeld; null = unbekannt, der Chef trägt es selbst ein */
  nightRate: number | null;
}

/** Ein Eintrag vom Zettel — eine Zeile. Zeiten als 'HH:MM'. */
interface TravelCostSegments {
  id: string;
  entryDate: string;
  inlandFrom: string | null;
  inlandUntil: string | null;
  border: string;
  country: string;
  abroadFrom: string | null;
  abroadUntil: string | null;
}

interface TravelCostAmounts {
  inland: number | null;
  abroad: number | null;
  nightAbroad: number | null;
  nightInland: number | null;
}

const TIME_PATTERN = /^([01]\d|2[0-4]):([0-5]\d)$/;

/** Minuten seit Mitternacht, null bei ungültiger Eingabe. '24:00' = 1440. */
function parseTime(value: string | null | undefined): number | null {
  const match = TIME_PATTERN.exec((value ?? '').trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes > DAY_MINUTES ? null : minutes;
}

/**
 * Normalisiert Eingaben wie '415', '4:15', '4.15' oder '0415' zu '04:15'.
 * Leer bleibt leer; Unlesbares kommt unverändert zurück, damit die Prüfung
 * es meldet.
 */
function normalizeTime(value: string): string {
  const raw = value.trim().replace(/[.,]/g, ':');
  if (!raw) return '';
  let hours: string;
  let minutes: string;
  const withColon = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (withColon) {
    [, hours, minutes] = withColon;
  } else if (/^\d{1,2}$/.test(raw)) {
    hours = raw;
    minutes = '00';
  } else if (/^\d{3,4}$/.test(raw)) {
    hours = raw.slice(0, -2);
    minutes = raw.slice(-2);
  } else {
    return value.trim();
  }
  return `${hours.padStart(2, '0')}:${minutes}`;
}

/**
 * Dauer eines Abschnitts in Minuten. Auf dem Zettel heißt "bis 00:00" bis
 * Mitternacht, also 24:00. null, wenn eine Zeit fehlt oder bis nicht nach
 * von liegt.
 */
function segmentMinutes(from: string | null, until: string | null): number | null {
  const start = parseTime(from);
  let end = parseTime(until);
  if (start === null || end === null) return null;
  if (end === 0) end = DAY_MINUTES;
  return end > start ? end - start : null;
}

type TravelCostInputError =
  | 'errorDate'
  | 'errorNothing'
  | 'errorInlandTimes'
  | 'errorAbroadTimes'
  | 'errorCountry';

/**
 * Prüft eine Zeile wie auf dem Zettel, bevor sie gespeichert wird. Gibt die
 * Kennung des Fehlers zurück (Übersetzung unter travelCosts.<Kennung>).
 */
function validateTravelCostInput(input: {
  entryDate: string;
  inlandFrom: string | null;
  inlandUntil: string | null;
  country: string;
  abroadFrom: string | null;
  abroadUntil: string | null;
}): TravelCostInputError | null {
  const filled = (value: string | null) => Boolean(value && value.trim());
  const hasInland = filled(input.inlandFrom) || filled(input.inlandUntil);
  const hasAbroad = filled(input.abroadFrom) || filled(input.abroadUntil);
  if (!input.entryDate) return 'errorDate';
  if (!hasInland && !hasAbroad) return 'errorNothing';
  if (hasInland && segmentMinutes(input.inlandFrom, input.inlandUntil) === null) return 'errorInlandTimes';
  if (hasAbroad && segmentMinutes(input.abroadFrom, input.abroadUntil) === null) return 'errorAbroadTimes';
  if (hasAbroad && !input.country.trim()) return 'errorCountry';
  return null;
}

/**
 * Das Land aus travel_cost_rates, das im eingetippten Text gemeint ist. Der
 * Fahrer schreibt oft den Ort dazu ("Frankreich, 25640 Champoux"); erkannt
 * wird das Land am Anfang des Texts. Bei mehreren Treffern gewinnt der
 * längste Name. null, wenn kein Land mit Satz passt.
 */
function matchRateCountry(entered: string, rates: TravelCostRate[]): string | null {
  const text = entered.trim().toLowerCase();
  let best: string | null = null;
  for (const rate of rates) {
    const name = rate.country.trim().toLowerCase();
    if (!name || !text.startsWith(name)) continue;
    // "Frankreich," passt, "Frankreichs…" nicht: danach darf kein Buchstabe folgen.
    const next = text.charAt(name.length);
    if (next && next.toLowerCase() !== next.toUpperCase()) continue;
    if (!best || name.length > best.length) best = rate.country.trim();
  }
  return best;
}

function endsAtMidnight(from: string | null, until: string | null): boolean {
  const minutes = segmentMinutes(from, until);
  const end = parseTime(until);
  return minutes !== null && (end === 0 || end === DAY_MINUTES);
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function startOf(entry: TravelCostSegments): number {
  const starts = [parseTime(entry.inlandFrom), parseTime(entry.abroadFrom)].filter(
    (value): value is number => value !== null
  );
  return starts.length > 0 ? Math.min(...starts) : DAY_MINUTES;
}

/**
 * Sortiert die Einträge eines Tages nach der frühesten Uhrzeit — so stehen
 * sie auch auf dem Zettel und in der Excel.
 */
function sortEntriesOfDay<T extends TravelCostSegments>(entries: T[]): T[] {
  return [...entries].sort((a, b) => startOf(a) - startOf(b) || a.id.localeCompare(b.id));
}

/**
 * Berechnet die Beträge aller Einträge eines Fahrers. Tagesgeld steht beim
 * ersten Eintrag des Tages, die Nächtigung beim letzten — wie in der
 * bisherigen Excel des Chefs. Ergebnis je Eintrags-ID; leere Beträge sind
 * null statt 0, damit die Zelle leer bleibt.
 */
function calculateTravelCosts(
  entries: TravelCostSegments[],
  rates: TravelCostRate[]
): Map<string, TravelCostAmounts> {
  const byDay = new Map<string, TravelCostSegments[]>();
  for (const entry of entries) {
    byDay.set(entry.entryDate, [...(byDay.get(entry.entryDate) ?? []), entry]);
  }

  const result = new Map<string, TravelCostAmounts>();
  for (const [day, dayEntries] of byDay) {
    // Der neueste Satz des Landes, der an diesem Tag schon galt.
    const rateOf = (country: string) => {
      const matched = matchRateCountry(country, rates)?.toLowerCase();
      if (!matched) return null;
      let best: TravelCostRate | null = null;
      for (const rate of rates) {
        if (rate.country.trim().toLowerCase() !== matched) continue;
        if (rate.validFrom > day) continue;
        if (!best || rate.validFrom > best.validFrom) best = rate;
      }
      return best;
    };
    const inlandRate = rateOf(INLAND_COUNTRY);
    const sorted = sortEntriesOfDay(dayEntries);
    for (const entry of sorted) {
      result.set(entry.id, { inland: null, abroad: null, nightAbroad: null, nightInland: null });
    }

    let inlandMinutes = 0;
    const abroadMinutes = new Map<string, number>();
    for (const entry of sorted) {
      inlandMinutes += segmentMinutes(entry.inlandFrom, entry.inlandUntil) ?? 0;
      const abroad = segmentMinutes(entry.abroadFrom, entry.abroadUntil);
      if (abroad !== null) {
        // Nach erkanntem Land zusammenzählen, egal welcher Ort dabeisteht.
        const country = matchRateCountry(entry.country, rates) ?? (entry.country.trim() || '?');
        abroadMinutes.set(country, (abroadMinutes.get(country) ?? 0) + abroad);
      }
    }

    // Ausland zuerst, zusammen höchstens 12 Stunden.
    let abroadHours = 0;
    let abroadAmount = 0;
    let abroadKnown = true;
    for (const [country, minutes] of abroadMinutes) {
      const hours = Math.min(Math.ceil(minutes / 60), MAX_HOURS_PER_DAY - abroadHours);
      abroadHours += hours;
      const rate = rateOf(country);
      if (rate) {
        abroadAmount += (hours * rate.dayRate) / MAX_HOURS_PER_DAY;
      } else {
        // Land ohne Satz: Betrag offen lassen, der Chef trägt ihn ein.
        abroadKnown = false;
      }
    }

    let totalMinutes = inlandMinutes;
    for (const minutes of abroadMinutes.values()) totalMinutes += minutes;
    const totalHours = Math.min(Math.ceil(totalMinutes / 60), MAX_HOURS_PER_DAY);
    const inlandHours = inlandMinutes > 0 ? Math.max(0, totalHours - abroadHours) : 0;

    const first = result.get(sorted[0].id)!;
    if (inlandHours > 0 && inlandRate) {
      first.inland = roundCents((inlandHours * inlandRate.dayRate) / MAX_HOURS_PER_DAY);
    }
    if (abroadHours > 0 && abroadKnown) {
      first.abroad = roundCents(abroadAmount);
    }

    // Nächtigung: Wo ist der Fahrer um 24:00?
    if (totalMinutes >= MIN_MINUTES_FOR_NIGHT) {
      const last = result.get(sorted[sorted.length - 1].id)!;
      const abroadAtMidnight = sorted.find((entry) =>
        endsAtMidnight(entry.abroadFrom, entry.abroadUntil)
      );
      const inlandAtMidnight = sorted.some((entry) =>
        endsAtMidnight(entry.inlandFrom, entry.inlandUntil)
      );
      if (abroadAtMidnight) {
        const nightRate = rateOf(abroadAtMidnight.country)?.nightRate ?? null;
        if (nightRate !== null) last.nightAbroad = roundCents(nightRate);
      } else if (inlandAtMidnight && inlandRate?.nightRate != null) {
        last.nightInland = roundCents(inlandRate.nightRate);
      }
    }
  }

  return result;
}

// --------------------------------------------------------- _shared/verify-boss
interface VerifyBossResult {
  caller?: User;
  adminClient?: SupabaseClient;
  error?: string;
  status?: number;
}

// Die Rolle eines Kontos aus public.profiles
// (supabase/migrations/20260915110000_create_profiles.sql). Nicht aus dem
// user_metadata: das kann jeder Nutzer selbst ändern.
async function getRole(
  adminClient: SupabaseClient,
  userId: string
): Promise<string | null> {
  const { data, error } = await adminClient
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data?.role as string | undefined) ?? null;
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

  let role: string | null;
  try {
    role = await getRole(adminClient, caller.id);
  } catch (roleError) {
    console.error("[verify-boss]", roleError);
    return { error: INTERNAL_ERROR_MESSAGE, status: 500 };
  }

  if (role !== "boss") {
    return { error: "Only a boss account can do this", status: 403 };
  }

  return { caller, adminClient };
}

// ---------------------------------------------------------------- die Function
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
