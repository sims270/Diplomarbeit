// ============================================================================
// export-invoice — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/export-invoice/index.ts —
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

// Supabase Edge Function: export-invoice
//
// Alles rund um die Rechnung zu erledigten Aufträgen — als Einzelrechnung
// (eine Ladung) oder als Sammelrechnung (mehrere Ladungen, meist für große
// Kunden, die nicht jede Fahrt einzeln verrechnet haben wollen):
//
//   action "load"        — { orderId }: die Rechnung, auf der der Auftrag
//                          steht, samt allen Positionen. Gibt es keine,
//                          kommt invoice: null zurück — angelegt wird hier
//                          nichts, denn erst der Chef entscheidet, ob Einzel-
//                          oder Sammelrechnung.
//   action "create"      — { orderIds }: legt die Rechnung über diese
//                          Aufträge an, vergibt die Belegnummer und füllt
//                          Kopf und Positionen aus den Aufträgen vor.
//   action "addItems"    — { invoiceId, orderIds }: weitere Ladungen auf
//                          eine bestehende Rechnung.
//   action "removeItem"  — { invoiceId, itemId }: eine Ladung wieder von der
//                          Rechnung nehmen (nie die letzte).
//   action "export"      — { invoiceId }: baut daraus die .xlsx-Datei.
//
// Alle Wege, die Positionen erzeugen, gehen durch dieselbe Vorbefüllung
// (prefillInvoice), damit es nur eine Stelle gibt, die weiß, wie aus einem
// Auftrag eine Rechnungsposition wird. Gedruckt wird ausschließlich, was in
// invoices und invoice_items steht. Ändert der Chef die Rechnung, bleibt
// der Auftrag unangetastet: er dokumentiert die Fahrt, die Rechnung das
// Geschäft.
//
// Bewusst nur "der Rest" der Rechnung: Briefkopf oben und das Foto der
// LKW-Flotte unten sind auf dem Rechnungspapier vorgedruckt. Die Datei
// füllt also nur den freien Bereich dazwischen — freigehalten wird er über
// die Druckränder (siehe PAGE_SETUP), nicht über leere Zeilen. Reicht bei
// einer Sammelrechnung eine Seite nicht, wird zwischen zwei Positionen
// umgebrochen: unten "Übertrag: € …", die Folgeseite beginnt wieder mit
// Empfänger, Rechnungsblock samt Seitenzahl, Tabellenkopf und demselben
// Übertrag — wie auf den bisherigen Sammelrechnungen der Firma.
//
// Warum Edge Function und nicht im Client: exceljs ist keine Abhängigkeit
// der App (siehe package.json), und alle privilegierten Serveraufgaben
// dieses Projekts laufen bereits als Edge Function mit verifyBoss — so wie
// export-tank-entries, an dem sich diese Function auch sonst orientiert.
//
// "Auftrag" heißt hier eigener Auftrag (orders) oder Fremdauftrag
// (external_orders): Auch beim Fremdauftrag wird die Firma verrechnet, von
// der er kommt — nur der fremde Frachtführer bekommt keine Rechnung, den
// bezahlt die Firma. Beide Arten dürfen auf derselben Rechnung stehen.
//
// Tabellen: supabase/migrations/20260914130000_add_collective_invoices.sql
// und 20261005140000_invoice_external_orders.sql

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

interface OrderRow {
  id: string;
  order_nr: string;
  status: string;
  loading_date: string | null;
  loading_company: string;
  loading_address: string;
  loading_meters: string;
  /** Ladegut (orders seit 20261119200000, external_orders schon immer). */
  cargo_description: string;
  unloading_date: string | null;
  unloading_company: string;
  unloading_address: string;
  /** Weitere Lade- und Entladestellen (20261201110000_extra_stops.sql). */
  extra_loading_stops: unknown;
  extra_unloading_stops: unknown;
  /** Auftraggeber, der die Rechnung bekommt; '' = die Ladestelle. */
  client_company: string;
  /** Seine Anschrift aus der Firmenliste; '' = über den Namen nachschlagen. */
  client_address: string;
  /** true = Fremdauftrag (external_orders), sonst eigener Auftrag (orders). */
  external: boolean;
  /** Tauschpaletten angehakt (20261210140000_pallet_exchange.sql). */
  pallet_exchange: boolean;
  /** Getauschte Europaletten: 0 = keine, null = nicht eingetragen. */
  pallets_exchanged: number | null;
}

/** Die Spalten gibt es in orders und external_orders gleichermaßen. */
const ORDER_COLUMNS =
  "id, order_nr, status, loading_date, loading_company, loading_address, loading_meters, " +
  "cargo_description, unloading_date, unloading_company, unloading_address, client_company, client_address, " +
  "extra_loading_stops, extra_unloading_stops, pallet_exchange, pallets_exchanged";

/**
 * Der Rechnungskopf, wie er in public.invoices steht — jedes Feld
 * bearbeitbar im Formular des Chef-Dashboards.
 */
interface InvoiceRow {
  id: string;
  belegnummer: string | null;
  rechnungsdatum: string | null;
  empfaenger_name: string | null;
  empfaenger_strasse: string | null;
  empfaenger_ort: string | null;
  kundennummer: string | null;
  uid_nummer: string | null;
  ust_satz: string | number | null;
  zahlungsziel: string | null;
  /** null = aus Preisen und Ust-Satz berechnen (computeTotals). */
  netto_betrag: string | number | null;
  ust_betrag: string | number | null;
  end_betrag: string | number | null;
  /** Texte aus der Kundenvorlage (20261214120000_invoice_templates.sql). */
  empfaenger_zusatz: string | null;
  nummernzeilen: string | null;
  /**
   * Nummernzeilen für Positionen mit Ladestelle in Österreich; leer = die
   * normalen (20261221120000_invoice_template_austria_lines.sql).
   */
  nummernzeilen_at: string | null;
  pauschal_text: string | null;
  diesel_text: string | null;
  /**
   * Rechnung ohne Auftrag (Pönale, Mehrkosten, Material …), Positionen in
   * invoice_free_items (20261221100000_free_invoices.sql).
   */
  ohne_auftrag: boolean | null;
  /** Statt des Zahlungsziels "Gegenverrechnung - bitte nicht einzahlen!". */
  gegenverrechnung: boolean | null;
  /** Zeile ganz unten, z. B. „nicht steuerbarer Schadenersatz“. */
  schlusstext: string | null;
}

const INVOICE_COLUMNS =
  "id, belegnummer, rechnungsdatum, empfaenger_name, empfaenger_strasse, " +
  "empfaenger_ort, kundennummer, uid_nummer, ust_satz, zahlungsziel, " +
  "netto_betrag, ust_betrag, end_betrag, empfaenger_zusatz, nummernzeilen, pauschal_text, diesel_text, " +
  "ohne_auftrag, gegenverrechnung, schlusstext, nummernzeilen_at";

/**
 * Eine Position = ein verrechneter Auftrag.
 *
 * numeric-Spalten liefert PostgREST als String, damit keine
 * Nachkommastellen verloren gehen; für die Excel-Zelle werden sie in echte
 * Zahlen umgewandelt (toNumber).
 */
interface ItemRow {
  id: string;
  /**
   * Der Auftrag hinter der Position — eigener oder Fremdauftrag. In der
   * Tabelle sind das zwei Spalten (order_id, external_order_id);
   * loadInvoiceById legt sie hier zu einer zusammen, denn die ids beider
   * Tabellen sind uuids und können nicht kollidieren.
   */
  order_id: string;
  /** true = Fremdauftrag. */
  external: boolean;
  reihenfolge: number;
  position_datum: string | null;
  bezeichnung: string | null;
  transportnr: string | null;
  ladestelle: string | null;
  ladedatum: string | null;
  entladestelle: string | null;
  entladedatum: string | null;
  preis: string | number | null;
  /** Freie Zeile über "pauschal" (20261119210000_invoice_item_extras.sql). */
  zusatztext: string | null;
  /** Dieselzuschlag in Prozent vom Preis; null = keiner. */
  diesel_prozent: string | number | null;
  /**
   * Dieselzuschlag als fester Betrag in Euro, gilt statt des Prozentsatzes;
   * null = keiner (20261215120000_invoice_item_diesel_amount.sql).
   */
  diesel_betrag: string | number | null;
  /** Kalenderwoche für {kw} im Text des Zuschlags; leer = KW des Ladedatums. */
  diesel_kw: string | null;
  /** Von Hand eingetragen, für {lieferung} und {cmr} in den Nummernzeilen. */
  lieferung: string | null;
  cmr_nr: string | null;
  /**
   * Freie fette Zeilen, z. B. "Sondertransport" bei BHDT
   * (20261221110000_invoice_item_text_lines.sql); leer = keine.
   */
  textzeile1: string | null;
  textzeile2: string | null;
  /**
   * Zuschlag für weitere Lade-/Entladestellen
   * (20261222100000_invoice_item_stop_surcharge.sql): Text der Zeile, z. B.
   * "2. Entladestelle", und Betrag; ohne Betrag keine Zeile.
   */
  stopp_text: string | null;
  stopp_betrag: string | number | null;
  /** Nur zur Anzeige im Formular — welcher Auftrag hinter der Position steht. */
  order_nr?: string;
}

const ITEM_COLUMNS =
  "id, order_id, external_order_id, reihenfolge, position_datum, bezeichnung, transportnr, " +
  "ladestelle, ladedatum, entladestelle, entladedatum, preis, zusatztext, diesel_prozent, diesel_betrag, diesel_kw, " +
  "lieferung, cmr_nr, textzeile1, textzeile2, stopp_text, stopp_betrag, " +
  "orders(order_nr), " +
  "external_orders(order_nr)";

/** Eine Stückzeile einer Position ohne Auftrag: "12 Stk. Antirutschmatten à € 2,50". */
interface FreeLine {
  menge?: number | null;
  text?: string | null;
  einzelpreis?: number | null;
  betrag?: number | null;
}

/** Position einer Rechnung ohne Auftrag (invoice_free_items). */
interface FreeItemRow {
  position_datum: string | null;
  titel: string | null;
  details: string | null;
  pauschal_text: string | null;
  preis: string | number | null;
  zeilen: FreeLine[] | null;
}

const FREE_ITEM_COLUMNS = "position_datum, titel, details, pauschal_text, preis, zeilen";

interface InvoiceWithItems {
  invoice: InvoiceRow;
  items: ItemRow[];
  /** Nur bei Rechnungen ohne Auftrag; sonst leer. */
  freeItems?: FreeItemRow[];
}

/**
 * Betrag einer Position ohne Auftrag: die Summe der Stückzeilen, ohne
 * Stückzeilen der Pauschalpreis. Gleiche Rechnung wie freeItemTotal in
 * app/services/freeInvoiceService.ts.
 */
function freeItemTotal(item: FreeItemRow): number | null {
  const zeilen = item.zeilen ?? [];
  if (zeilen.length > 0) {
    return roundCents(zeilen.reduce((sum, line) => sum + (toNumber(line.betrag ?? null) ?? 0), 0));
  }
  return toNumber(item.preis);
}

/**
 * Seitenmaße, abgenommen an einer echten Rechnung auf dem Firmenpapier
 * (Briefkopf oben und das Foto der Halle unten sind vorgedruckt):
 *
 *   * Der Empfängername steht 45 mm unter der Blattkante — so hoch wie
 *     "Gülde GmbH & Co KG" auf der Musterrechnung. Daraus der obere Rand.
 *   * Das Hallenfoto beginnt bei rund 225 mm. Gedruckt wird höchstens bis
 *     221 mm (unterer Rand), der letzte Text endet also sicher darüber.
 *   * Links 19 mm, bündig mit dem Briefkopf.
 *
 * Alles in Zoll, wie Excel es erwartet.
 */
const MM = 1 / 25.4;
const PAGE_SETUP = {
  paperSize: 9, // A4
  orientation: "portrait" as const,
  margins: {
    top: 40.8 * MM,
    bottom: 76.2 * MM,
    left: 18 * MM,
    right: 10 * MM,
    header: 0,
    footer: 0,
  },
};

/**
 * Feste Zeilenhöhen in Punkt, damit sich ausrechnen lässt, was auf eine
 * Seite passt, und jede Zeile dort landet, wo sie auf der Musterrechnung
 * steht. Kopf: Name bei 45 mm, Anschrift und Rechnungsblock im Abstand von
 * 4,8 mm, Tabellenkopf bei 80 mm, erste Position bei 86 mm.
 */
// line 15 statt 13,6: Empfänger in Arial 12 braucht etwas mehr Höhe, sonst
// schneidet Excel die Unterlängen ab. Der Name bleibt bei 45 mm, der
// Tabellenkopf rutscht dadurch nur rund 2,5 mm nach unten.
const HEAD_PT = { title: 16, gap: 13.6, line: 15, tableHead: 15.6, afterTableHead: 4.5 };
/** Zeilen der Positionen und Summen — 4,2 mm wie auf der Musterrechnung. */
const LINE_PT = 12;
/** Nettobetrag und Rechnungsendbetrag — 6 mm hoch, damit über ihnen Luft
 *  ist (Excel stellt Text unten in die Zeile). Die Ust-Zeile bleibt LINE_PT
 *  und steht eng unter dem Nettobetrag, wie auf den Rechnungen der Firma. */
const TOTAL_PT = 17;
/** Zeile "Übertrag:" — höher als LINE_PT, sonst schneidet Excel die
 *  Ü-Punkte der fetten Schrift oben ab. */
const CARRY_ROW_PT = 15;
/**
 * Zeile mit großem Umlaut (Ä, Ö, Ü): Bei LINE_PT schneidet Excel die Punkte
 * oben ab. Nur diese Zeilen werden höher — alle höher zu machen hieße, dass
 * auf eine Seite eine Position weniger passt.
 */
const UMLAUT_PT = 15;

/** Höhe einer Zeile: LINE_PT, mit großem Umlaut im Text UMLAUT_PT. */
function lineHeight(values: Record<string, unknown>): number {
  return Object.values(values).some((value) => typeof value === "string" && /[ÄÖÜ]/.test(value))
    ? UMLAUT_PT
    : LINE_PT;
}
/** Abstand zwischen zwei Positionen und vor den Summen. */
const GAP_PT = 6;
/** Platz zwischen oberem und unterem Rand (180 mm = 510 pt) mit etwas Luft,
 *  damit Excel nie von sich aus früher umbricht. */
const PAGE_PT = 500;
/** Zeile "Übertrag:" samt Abstand davor — muss unten auf jede volle Seite passen. */
const CARRY_PT = GAP_PT + CARRY_ROW_PT;

/** Vorgabe für neue Rechnungen; im Formular änderbar. */
const MWST_SATZ = 20;
const ZAHLUNGSZIEL = "45 Tage netto ohne Abzug";

/**
 * ExcelJS rechnet ein JS-Date über UTC in die Excel-Serienzahl um. Ein aus
 * 'YYYY-MM-DD' gebautes Date liegt auf UTC-Mitternacht und kippt dabei je
 * nach Zeitzone auf den Vortag. Mittags verankert übersteht das Datum jede
 * Verschiebung, ohne dass die Zelle ihren echten Datumstyp verliert.
 * (Gleiche Begründung wie in export-tank-entries.)
 */
function toExcelDate(isoDate: string | null): Date | null {
  if (!isoDate) return null;
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/**
 * Das heutige Datum in Österreich als 'YYYY-MM-DD'.
 *
 * Die Edge Function läuft auf einem Server in UTC — ein schlichtes
 * toISOString() würde die Rechnung an einem Sommerabend nach 22 Uhr auf den
 * Vortag datieren. Die Zeitzone hier explizit zu nennen, ist der einzige
 * Weg, der auch über die Sommerzeitumstellung hinweg stimmt.
 */
function heuteInOesterreich(): string {
  // 'en-CA' liefert genau das ISO-Format 'YYYY-MM-DD'.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vienna",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** "07.01.2026" — für Datumsangaben, die im Fließtext einer Zelle stehen. */
function toGermanDate(isoDate: string | null): string {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-");
  if (!y || !m || !d) return isoDate;
  return `${d}.${m}.${y}`;
}

/** numeric kommt aus PostgREST als String; leer bleibt leer, nicht 0. */
function toNumber(value: string | number | null): number | null {
  if (value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const roundCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Nettobetrag, Ust und Endbetrag: was der Chef eingetragen hat, sonst
 * ausgerechnet. Ein eingetragener Betrag rechnet nach unten weiter.
 * Dieselbe Rechnung wie lib/invoiceTotals.ts im Formular — bei einer
 * Änderung beide anpassen.
 */
function computeTotals({ invoice, items, freeItems = [] }: InvoiceWithItems) {
  // Je Position Preis plus Dieselzuschlag (positionTotal).
  const prices = [...items.map((item) => positionTotal(item)), ...freeItems.map(freeItemTotal)]
    .filter((price): price is number => price !== null);
  const ustSatz = toNumber(invoice.ust_satz);

  const netto = toNumber(invoice.netto_betrag) ??
    (prices.length > 0 ? roundCents(prices.reduce((a, b) => a + b, 0)) : null);
  const ust = toNumber(invoice.ust_betrag) ??
    (netto !== null && ustSatz !== null ? roundCents((netto * ustSatz) / 100) : null);
  const end = toNumber(invoice.end_betrag) ??
    (netto !== null ? roundCents(netto + (ust ?? 0)) : null);

  return { netto, ust, end };
}

/**
 * Die Adressen stehen als "Straße, AT-PLZ Ort" in der Datenbank (siehe
 * formatAddress in app/services/siteCompanyService.ts). Für den
 * Empfängerblock braucht es beide Teile untereinander, für die Zeilen
 * "lt. Weisung in ..." dagegen nur den Ort — genau so steht es auf der
 * bisherigen Rechnung ("lt. Weisung in A-8770 Musterdorf").
 *
 * Ohne Beistrich ist nicht zu erraten, wo die Straße aufhört; dann gilt der
 * ganze Text als Ortsangabe, statt ihn an einer geratenen Stelle zu
 * zerschneiden.
 */
function splitAddress(address: string): { street: string; town: string } {
  const trimmed = address.trim();
  const separator = trimmed.lastIndexOf(",");

  if (separator === -1) return { street: "", town: trimmed };

  return {
    street: trimmed.slice(0, separator).trim(),
    town: trimmed.slice(separator + 1).trim(),
  };
}

/**
 * "lt. Weisung in A-8700 Leoben / A-8605 Kapfenberg": der Ort der ersten
 * Stelle und die Orte aller weiteren (extra_loading_stops bzw.
 * extra_unloading_stops, 20261201110000_extra_stops.sql). Derselbe Ort
 * zweimal steht nur einmal da.
 */
function weisungText(firstAddress: string, extraStops: unknown): string {
  const extras = Array.isArray(extraStops)
    ? extraStops.map((stop) =>
      stop && typeof stop === "object" && typeof (stop as { address?: unknown }).address === "string"
        ? (stop as { address: string }).address
        : ""
    )
    : [];
  const towns = [firstAddress, ...extras]
    .map((address) => splitAddress(address).town)
    .filter(Boolean);
  const unique = [...new Set(towns)];
  return unique.length ? `lt. Weisung in ${unique.join(" / ")}` : "";
}

/**
 * Die Kundennummer ist die BMD-Kontonummer, so wie sie in
 * site_companies.bmd_kto_nr steht — ohne Länderkürzel davor (Vorgabe der
 * Firma, Dezember 2026). Ist die Spalte numerisch, liefert PostgREST eine
 * Zahl; String() fängt beide Fälle ab.
 */
function buildKundennummer(bmdKtoNr: unknown): string {
  return bmdKtoNr === null || bmdKtoNr === undefined ? "" : String(bmdKtoNr).trim();
}

/**
 * Ungefähre Breite eines Texts in Arial, in Punkt. Genau messen kann die
 * Function nicht (keine Schrift auf dem Server); die Breiten je Zeichen
 * sind die Arial-Werte in Tausendstel der Schriftgröße, gerundet. Reicht,
 * um zu entscheiden, ob eine Lade-/Entladestelle in eine Zeile passt.
 */
const ARIAL_WIDTHS: Record<string, number> = {
  " ": 278, ".": 278, ",": 278, ":": 278, ";": 278, "!": 278, "/": 278, "'": 191,
  "-": 333, "(": 333, ")": 333, "&": 667,
  i: 222, j: 222, l: 222, f: 278, t: 278, r: 333,
  c: 500, k: 500, s: 500, v: 500, x: 500, y: 500, z: 500,
  m: 833, w: 722,
  I: 278, J: 500, L: 556, F: 611, T: 611, Z: 611,
  C: 722, D: 722, H: 722, N: 722, R: 722, U: 722,
  G: 778, O: 778, Q: 778, M: 833, W: 944,
};
function arialWidthPt(text: string, size = 10): number {
  let units = 0;
  for (const char of text) {
    const plain = char.normalize("NFD")[0];
    units += ARIAL_WIDTHS[plain] ??
      (/[A-Z]/.test(plain) ? 667 : 556); // übrige Groß- bzw. Kleinbuchstaben, Ziffern
  }
  return (units / 1000) * size;
}

/**
 * Platz für Lade-/Entladestelle: ab Spalte C rund 78 mm (223 pt), etwas
 * Luft vor dem "€". Längeres liefe sonst in die Preisspalte.
 */
const PLACE_MAX_PT = 215;

/**
 * Lade-/Entladestelle auf zwei Zeilen, wie auf der Musterrechnung: Passt
 * "Firma, Ort" in eine Zeile, steht darunter "am <Datum>". Sonst wird nach
 * dem letzten Beistrich geteilt — "Firma," oben, "Ort am <Datum>" darunter.
 * Immer genau zwei Zeilen, damit die Seitenrechnung gleich bleibt.
 */
function placeLines(place: string | null, datum: string): [string, string] {
  const text = (place ?? "").trim();
  const am = datum ? `am ${datum}` : "";
  if (arialWidthPt(text) <= PLACE_MAX_PT) return [text, am];

  const comma = text.lastIndexOf(",");
  if (comma === -1) return [text, am];
  return [text.slice(0, comma + 1), [text.slice(comma + 1).trim(), am].filter(Boolean).join(" ")];
}

/**
 * Wie placeLines, aber auch für mehrere Stellen mit eigenem Datum
 * (stelleText): "… Dillenburg am 18.12.2026 und … Ennepetal am 21.12.2026"
 * wird vor jedem "und" umgebrochen, eine zu lange Stelle zusätzlich nach
 * dem letzten Beistrich. multi = mehrere Stellen, dann heißt es auf der
 * Rechnung "Entladestellen:".
 */
function placeBlock(place: string | null, datum: string): { lines: string[]; multi: boolean } {
  const text = (place ?? "").trim();
  // Nur nach einem Datum trennen — "und" kann auch im Firmennamen stehen.
  const segments = text.split(/(?<=\bam \d{1,2}\.\d{1,2}\.\d{4}) und /);
  if (segments.length < 2) return { lines: placeLines(place, datum), multi: false };

  const lines: string[] = [];
  segments.forEach((segment, i) => {
    const part = i === 0 ? segment : `und ${segment}`;
    const comma = part.lastIndexOf(",");
    if (arialWidthPt(part) <= PLACE_MAX_PT || comma === -1) lines.push(part);
    else lines.push(part.slice(0, comma + 1), part.slice(comma + 1).trim());
  });
  return { lines, multi: true };
}

/**
 * Die Bezeichnung der Position. Am liebsten das Ladegut aus dem Auftrag —
 * auf den Rechnungen der Firma steht genau das ("12 Stk. Europaletten
 * Kaltband, 24.400 kg"). Fehlt es, wie bisher "1 Ladung" bzw. "1 Ladung,
 * 13,6 Lademeter". Der Chef kann die Bezeichnung im Formular überschreiben.
 */
function buildDescription(cargoDescription: string | null, loadingMeters: string): string {
  const cargo = (cargoDescription ?? "").trim();
  if (cargo) return cargo;
  const meters = loadingMeters.trim();
  return meters ? `1 Ladung, ${meters} Lademeter` : "1 Ladung";
}

interface CustomerRow {
  bmd_kto_nr: string | number | null;
  uid_nummer: string | null;
  strasse: string | null;
  plz: string | null;
  ort: string | null;
  /** Zahlungsziel des Kunden in Tagen; null = Vorgabe (ZAHLUNGSZIEL). */
  zahlungsziel_tage: number | null;
}

/**
 * "Straße, AT-PLZ Ort" aus site_companies — dieselbe Schreibweise wie
 * formatCompanyAddress in app/services/companyAddress.ts, damit
 * splitAddress sie wieder in Straße und Ort zerlegen kann.
 */
function customerAddress(customer: CustomerRow | null): string {
  if (!customer) return "";
  const plz = customer.plz?.trim();
  // Wie withCountryCode in app/services/companyAddress.ts: Österreich "AT-".
  const postcode = !plz
    ? plz
    : /^A\s*-\s*\d{4}$/i.test(plz)
    ? `AT-${plz.replace(/^A\s*-\s*/i, "")}`
    : /^[A-Za-z]{1,3}\s*-/.test(plz) || !/^\d{4}$/.test(plz)
    ? plz
    : `AT-${plz}`;
  const town = [postcode, customer.ort?.trim()].filter(Boolean).join(" ");
  return [customer.strasse?.trim(), town].filter(Boolean).join(", ");
}

/**
 * Kundenstammdaten des Rechnungsempfängers (Auftraggeber, sonst
 * Ladestelle) aus site_companies — bmd_kto_nr ist die
 * Kundennummer, uid_nummer die UID.
 *
 * Verbunden wird über den Firmennamen, denn im Auftrag steht nur er als
 * Text. Zuerst exakt, dann ohne Rücksicht auf Groß-/Kleinschreibung: Der
 * Name kann aus dem Dropdown stammen (dann passt er genau) oder von Hand
 * getippt sein (dann vielleicht "voestalpin" statt "Voestalpin").
 *
 * Findet sich nichts, ist das kein Fehler, sondern ein leeres Feld auf der
 * Rechnung — aber einer, der im Function-Log stehen soll, sonst rätselt der
 * Chef, warum die zwei Zeilen leer bleiben. Nachtragen kann er sie im
 * Formular ohnehin.
 */
async function loadCustomer(
  adminClient: SupabaseClient,
  companyName: string,
): Promise<CustomerRow | null> {
  const name = companyName.trim();
  if (!name) return null;

  const columns = "bmd_kto_nr, uid_nummer, strasse, plz, ort, zahlungsziel_tage";

  // limit(1) statt maybeSingle(): Eine Firma mit mehreren Werken steht
  // mehrfach in site_companies, und maybeSingle() scheiterte dann an "mehr
  // als eine Zeile" — Kundennummer und UID blieben leer.
  const exact = await adminClient
    .from("site_companies")
    .select(columns)
    .eq("name", name)
    // Steht die Firma doppelt (einmal mit BMD-Daten, einmal leer als
    // Lade-/Entladestelle), gewinnt die Zeile mit Kundennummer.
    .order("bmd_kto_nr", { ascending: true, nullsFirst: false })
    .limit(1);

  if (exact.error) {
    console.warn("[export-invoice] Kundendaten nicht lesbar:", exact.error.message);
    return null;
  }
  if (exact.data?.[0]) return exact.data[0] as unknown as CustomerRow;

  // % und _ sind in ilike Platzhalter — in einem Firmennamen sind sie als
  // Zeichen gemeint und werden deshalb maskiert.
  const pattern = name.replace(/([\\%_])/g, "\\$1");

  const loose = await adminClient
    .from("site_companies")
    .select(columns)
    .ilike("name", pattern)
    .order("bmd_kto_nr", { ascending: true, nullsFirst: false })
    .limit(1);

  if (loose.error) {
    console.warn("[export-invoice] Kundendaten nicht lesbar:", loose.error.message);
    return null;
  }

  const found = loose.data?.[0] as CustomerRow | undefined;

  if (!found) {
    console.warn(
      `[export-invoice] Firma "${name}" steht nicht in site_companies — ` +
        "Kundennummer und UID-Nr. bleiben auf der Rechnung leer.",
    );
    return null;
  }

  return found;
}

/** Eigener Fehlertyp, damit der HTTP-Status bis zur Antwort durchkommt. */
class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * Die Aufträge zu den ids, aus beiden Tabellen: eigene Aufträge (orders)
 * und Fremdaufträge (external_orders). Beim Fremdauftrag fährt ein fremder
 * Frachtführer — verrechnet wird trotzdem die Firma, von der der Auftrag
 * kommt, genau wie beim eigenen. Die ids sind uuids, eine id steht also
 * höchstens in einer der beiden Tabellen.
 */
async function fetchOrders(adminClient: SupabaseClient, orderIds: string[]): Promise<OrderRow[]> {
  if (orderIds.length === 0) return [];

  const [own, external] = await Promise.all([
    adminClient.from("orders").select(ORDER_COLUMNS).in("id", orderIds),
    adminClient.from("external_orders").select(ORDER_COLUMNS).in("id", orderIds),
  ]);

  if (own.error) throw dbFailure(own.error);
  if (external.error) throw dbFailure(external.error);

  return [
    ...((own.data ?? []) as unknown as Omit<OrderRow, "external">[]).map((o) => ({ ...o, external: false })),
    ...((external.data ?? []) as unknown as Omit<OrderRow, "external">[]).map((o) => ({ ...o, external: true })),
  ];
}

/**
 * Die Aufträge zu den ids — geprüft, dass es sie gibt und dass sie erledigt
 * sind. Sortiert nach Ladedatum, damit eine Sammelrechnung die Fahrten in
 * der Reihenfolge aufführt, in der sie stattgefunden haben.
 */
async function loadCompletedOrders(
  adminClient: SupabaseClient,
  orderIds: string[],
): Promise<OrderRow[]> {
  const orders = await fetchOrders(adminClient, orderIds);
  if (orders.length !== orderIds.length) {
    throw new HttpError("Mindestens ein Auftrag wurde nicht gefunden.", 404);
  }

  // Abgerechnet wird, was gefahren wurde. Die Oberfläche bietet ohnehin nur
  // erledigte Aufträge an — die Regel gehört trotzdem hierher, damit sie
  // nicht allein an der Oberfläche hängt.
  const open = orders.find((order) => order.status !== "completed");
  if (open) {
    throw new HttpError(
      `Auftrag Nr. ${open.order_nr} ist noch nicht erledigt — verrechnet wird erst, was gefahren wurde.`,
      409,
    );
  }

  return orders.sort((a, b) =>
    (a.loading_date ?? a.unloading_date ?? "").localeCompare(
      b.loading_date ?? b.unloading_date ?? "",
    )
  );
}

/**
 * Position aus dem Auftrag vorbefüllt. Der Preis kommt aus order_prices bzw.
 * external_orders.customer_price; ohne Eintrag bleibt er leer.
 */
/**
 * Zusatzzeile über "pauschal": "10 Stk. Europaletten getauscht", wenn der
 * Fahrer welche getauscht hat. Bei "keine getauscht" oder ohne
 * Tauschpaletten bleibt sie leer: "", nicht null, denn
 * invoice_items.zusatztext ist not null. Im Formular wie bisher änderbar.
 */
function palletLine(order: OrderRow): string {
  const count = order.pallet_exchange ? Number(order.pallets_exchanged) : 0;
  return count > 0 ? `${count} Stk. Europaletten getauscht` : "";
}

/**
 * Rechnungsvorlage eines Kunden (public.invoice_templates): wie seine
 * Rechnungen aussehen sollen. Ohne Vorlage gilt DEFAULT_TEMPLATE, die genau
 * die bisherige Rechnung ergibt.
 */
interface InvoiceTemplate {
  empfaenger_zusatz: string;
  /** Zeilen unter der Bezeichnung, mit {transportnr}, {lieferung}, {cmr}. */
  nummernzeilen: string;
  /** Statt nummernzeilen bei Ladestelle in Österreich; leer = keine eigenen. */
  nummernzeilen_at: string;
  pauschal_text: string;
  /** Zeile über dem Dieselzuschlag, mit {prozent} und {kw}. */
  diesel_text: string;
  ladestelle_mit_firma: boolean;
  entladestelle_mit_firma: boolean;
}

const DEFAULT_TEMPLATE: InvoiceTemplate = {
  empfaenger_zusatz: "",
  nummernzeilen: "{transportnr}",
  nummernzeilen_at: "",
  pauschal_text: "pauschal",
  diesel_text: "Dieselzuschlag {prozent} %",
  ladestelle_mit_firma: false,
  entladestelle_mit_firma: false,
};

/**
 * Vergleichsschlüssel für Firmennamen: ohne Groß-/Kleinschreibung, Punkte,
 * Leerzeichen. In site_companies steht derselbe Kunde teils doppelt
 * ("Gülde GmbH & Co KG" / "Gülde GmbH & Co. KG") — beide sollen die
 * Vorlage bekommen.
 */
function templateKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Die Vorlage zum Rechnungsempfänger. Wenige Zeilen — alle laden und hier
 * vergleichen ist einfacher als ein Abgleich in SQL. Ist die Tabelle nicht
 * lesbar, gilt die Vorgabe: Eine Rechnung ohne Kundentexte ist besser als
 * gar keine.
 */
async function templateFor(adminClient: SupabaseClient, companyName: string): Promise<InvoiceTemplate> {
  const key = templateKey(companyName);
  if (!key) return DEFAULT_TEMPLATE;

  const { data, error } = await adminClient
    .from("invoice_templates")
    .select(
      "company_name, empfaenger_zusatz, nummernzeilen, nummernzeilen_at, pauschal_text, diesel_text, " +
        "ladestelle_mit_firma, entladestelle_mit_firma",
    );
  if (error) {
    console.warn("[export-invoice] Rechnungsvorlagen nicht lesbar:", error.message);
    return DEFAULT_TEMPLATE;
  }

  const found = ((data ?? []) as unknown as (InvoiceTemplate & { company_name: string })[])
    .find((row) => templateKey(row.company_name) === key);
  return found ? { ...DEFAULT_TEMPLATE, ...found } : DEFAULT_TEMPLATE;
}

/** Wer die Rechnung bekommt: der Auftraggeber, sonst die Ladestelle. */
function billToOf(order: OrderRow): string {
  return (order.client_company ?? "").trim() || order.loading_company;
}

/**
 * Die weiteren Stellen eines Auftrags (extra_loading_stops bzw.
 * extra_unloading_stops, 20261201110000_extra_stops.sql) mit Adresse,
 * jeweils mit ihrer eigenen Firma, sonst der der ersten Stelle.
 */
function extraStopList(
  extraStops: unknown,
  company: string,
): { company: string; address: string; date: string }[] {
  if (!Array.isArray(extraStops)) return [];
  return extraStops
    .map((stop) => {
      const s = (stop ?? {}) as { company?: unknown; address?: unknown; date?: unknown };
      return {
        company: (typeof s.company === "string" && s.company.trim()) || company,
        address: typeof s.address === "string" ? s.address : "",
        date: typeof s.date === "string" ? s.date : "",
      };
    })
    .filter((stop) => stop.address.trim() !== "");
}

/**
 * Lade- bzw. Entladestelle auf der Rechnung: "lt. Weisung in A-8704 Leoben"
 * oder, wenn die Vorlage es so will, mit Firma: "Gülde GmbH & Co KG,
 * D-59174 Kamen". Das Datum hängt der Export aus ladedatum bzw.
 * entladedatum an.
 *
 * Mehrere Stellen mit verschiedenen Orten oder Tagen stehen je mit ihrem
 * eigenen Datum da, wie auf den Rechnungen der Firma:
 *   "lt. Weisung in D-35683 Dillenburg am 18.12.2026 und D-58256 Ennepetal am 21.12.2026"
 * placeBlock erkennt das am Datum im Text und bricht vor jedem "und" um.
 */
function stelleText(
  company: string,
  firstAddress: string,
  firstDate: string | null,
  extraStops: unknown,
  withCompany: boolean,
): string {
  const stops = [
    { company, address: firstAddress, date: firstDate ?? "" },
    ...extraStopList(extraStops, company),
  ];
  const place = (stop: { company: string; address: string }) => {
    const town = splitAddress(stop.address).town;
    return withCompany ? [stop.company.trim(), town].filter(Boolean).join(", ") : town;
  };

  const dated = [
    ...new Set(
      stops
        .filter((stop) => place(stop))
        .map((stop) => [place(stop), stop.date ? `am ${toGermanDate(stop.date)}` : ""].filter(Boolean).join(" ")),
    ),
  ];
  if (dated.length > 1) {
    const text = dated.join(" und ");
    return withCompany ? text : `lt. Weisung in ${text}`;
  }

  // Eine Stelle (oder alle am selben Ort und Tag): wie bisher ohne Datum.
  if (!withCompany) return weisungText(firstAddress, extraStops);
  return [...new Set(stops.map(place).filter(Boolean))].join(" / ");
}

/**
 * Text der Zuschlagszeile für weitere Stellen: "2. Entladestelle",
 * "2. und 3. Entladestelle", "2. Ladestelle und 2. Entladestelle"; leer
 * ohne weitere Stelle. Den Betrag trägt der Chef im Formular ein — ohne
 * Betrag steht die Zeile nicht auf der Rechnung.
 */
function stoppText(order: OrderRow): string {
  const ordinals = (count: number) => {
    const numbers = Array.from({ length: count }, (_, i) => `${i + 2}.`);
    return numbers.length > 1
      ? `${numbers.slice(0, -1).join(", ")} und ${numbers[numbers.length - 1]}`
      : numbers[0];
  };
  const kinds: [number, string][] = [
    [extraStopList(order.extra_loading_stops, order.loading_company).length, "Ladestelle"],
    [extraStopList(order.extra_unloading_stops, order.unloading_company).length, "Entladestelle"],
  ];
  return kinds
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${ordinals(count)} ${word}`)
    .join(" und ");
}

/**
 * Getippte Kürzel in der Schreibweise der Rechnungen: Österreich "AT-"
 * (Vorgabe der Firma, 15.12.2026), die übrigen Länder wie in COUNTRY_NAMES
 * ("DE-59174" → "D-59174").
 */
const ISO_TO_PLATE: Record<string, string> = {
  A: "AT", DE: "D", IT: "I", SI: "SLO", HU: "H", FR: "F", BE: "B",
  LU: "L", SE: "S", ES: "E", PT: "P", LI: "FL", UK: "GB", EL: "GR",
};

/** PLZ mit Kürzel davor: "D-35683", "AT - 8605". */
const CODED_PLZ = /\b([A-Za-z]{1,3})\s*-\s*(\d{4,5})\b/g;
/** PLZ ohne Kürzel, gefolgt vom Ort: "35683 Dillenburg". */
const BARE_PLZ = /(^|[\s,/])(\d{4,5})(?=\s+\p{L})/gu;

/**
 * Vor jeder PLZ der Lade- und Entladestelle steht das Land, wie auf den
 * Rechnungen der Firma ("D-35683 Dillenburg", "AT-8605 Kapfenberg"):
 *
 *   * Ein vorhandenes Kürzel wird vereinheitlicht: "A-" → "AT-", "DE-" → "D-".
 *   * Fehlt es, kommt es aus der Firmenliste (site_companies): eine Firma
 *     mit derselben PLZ, deren PLZ dort ein Kürzel hat — seit
 *     20261119230000_fix_foreign_postcodes.sql auch bei ausländischen
 *     Kunden. Eine vierstellige PLZ ohne Kürzel ist dort österreichisch,
 *     wie formatCompanyAddress sie schreibt ("AT-").
 *   * Aus der PLZ allein wird das Land nicht geraten ("35683" könnte auch
 *     Italien sein). Findet sich nichts Eindeutiges, bleibt die PLZ, wie sie
 *     ist — der Chef kann sie im Formular ergänzen.
 */
async function addCountryCodes(adminClient: SupabaseClient, texts: string[]): Promise<string[]> {
  const normalized = texts.map((text) =>
    text.replace(CODED_PLZ, (_match, code: string, plz: string) => {
      const upper = code.toUpperCase();
      return `${ISO_TO_PLATE[upper] ?? upper}-${plz}`;
    })
  );

  const bare = [...new Set(normalized.flatMap((text) => [...text.matchAll(BARE_PLZ)].map((m) => m[2])))];
  if (bare.length === 0) return normalized;

  const codes = new Map<string, string>();
  await Promise.all(bare.map(async (plz) => {
    const { data, error } = await adminClient
      .from("site_companies")
      .select("plz")
      .like("plz", `%${plz}`)
      .limit(50);
    if (error) {
      console.warn("[export-invoice] Länderkürzel nicht lesbar:", error.message);
      return;
    }
    const found = new Set<string>();
    for (const row of (data ?? []) as { plz: string | null }[]) {
      const match = (row.plz ?? "").trim().match(/^(?:([A-Za-z]{1,3})\s*-\s*)?(\d{4,5})$/);
      if (!match || match[2] !== plz) continue;
      if (match[1]) found.add(ISO_TO_PLATE[match[1].toUpperCase()] ?? match[1].toUpperCase());
      else if (plz.length === 4) found.add("AT");
    }
    // Nur ein eindeutiges Land: Dieselbe PLZ in zwei Ländern wäre geraten.
    if (found.size === 1) codes.set(plz, [...found][0]);
  }));

  return normalized.map((text) =>
    text.replace(BARE_PLZ, (match, before: string, plz: string) =>
      codes.has(plz) ? `${before}${codes.get(plz)}-${plz}` : match
    )
  );
}

/** itemPrefill, dazu das Land vor jeder PLZ der Lade- und Entladestelle. */
async function itemPrefillWithCountries(
  adminClient: SupabaseClient,
  order: OrderRow,
  preis: string | number | null,
  template: InvoiceTemplate,
) {
  const prefill = itemPrefill(order, preis, template);
  const [ladestelle, entladestelle] = await addCountryCodes(adminClient, [
    prefill.ladestelle,
    prefill.entladestelle,
  ]);
  return { ...prefill, ladestelle, entladestelle };
}

function itemPrefill(
  order: OrderRow,
  preis: string | number | null,
  template: InvoiceTemplate,
) {
  return {
    zusatztext: palletLine(order),
    stopp_text: stoppText(order),
    position_datum: order.loading_date,
    bezeichnung: buildDescription(order.cargo_description, order.loading_meters),
    transportnr: order.order_nr,
    ladestelle: stelleText(
      order.loading_company,
      order.loading_address,
      order.loading_date,
      order.extra_loading_stops,
      template.ladestelle_mit_firma,
    ),
    ladedatum: order.loading_date,
    entladestelle: stelleText(
      order.unloading_company,
      order.unloading_address,
      order.unloading_date,
      order.extra_unloading_stops,
      template.entladestelle_mit_firma,
    ),
    entladedatum: order.unloading_date,
    preis,
  };
}

/** "14 Tage netto ohne Abzug" aus site_companies.zahlungsziel_tage, sonst die Vorgabe. */
function zahlungszielText(customer: CustomerRow | null): string {
  const tage = Number(customer?.zahlungsziel_tage);
  return Number.isInteger(tage) && tage > 0 ? `${tage} Tage netto ohne Abzug` : ZAHLUNGSZIEL;
}

/**
 * Füllt, was noch nie befüllt wurde: den Kopf (erkennbar an
 * empfaenger_name = null) aus dem Auftrag der ersten Position, jede
 * Position (bezeichnung = null) aus ihrem Auftrag. Was der Chef im
 * Formular geändert hat, überschreibt hier nichts — das Formular speichert
 * immer Strings, nie null.
 */
async function prefillInvoice(adminClient: SupabaseClient, invoiceId: string): Promise<void> {
  const { invoice, items } = await loadInvoiceById(adminClient, invoiceId);

  const emptyItems = items.filter((item) => item.bezeichnung === null);
  const needsHeader = invoice.empfaenger_name === null;
  if (!needsHeader && emptyItems.length === 0) return;

  const orderIds = [
    ...new Set([...emptyItems.map((item) => item.order_id), ...(needsHeader ? [items[0]?.order_id] : [])]),
  ].filter((id): id is string => Boolean(id));

  const orders = new Map(
    (await fetchOrders(adminClient, orderIds)).map((order) => [order.id, order]),
  );

  // Die Vorlage hängt am Empfänger: bei einer neuen Rechnung der
  // Auftraggeber der ersten Position, sonst der eingetragene Empfänger.
  const firstOrder = items[0] ? orders.get(items[0].order_id) : undefined;
  const template = await templateFor(
    adminClient,
    invoice.empfaenger_name ?? (firstOrder ? billToOf(firstOrder) : ""),
  );

  const emptyItemIds = emptyItems.map((item) => item.order_id);
  const [ownPrices, externalPrices] = await Promise.all([
    adminClient.from("order_prices").select("order_id, preis").in("order_id", emptyItemIds),
    adminClient.from("external_orders").select("id, customer_price").in("id", emptyItemIds),
  ]);
  if (ownPrices.error) throw dbFailure(ownPrices.error);
  if (externalPrices.error) throw dbFailure(externalPrices.error);
  const prices = new Map<string, string | number | null>([
    ...((ownPrices.data ?? []) as { order_id: string; preis: string | number | null }[])
      .map((row): [string, string | number | null] => [row.order_id, row.preis]),
    ...((externalPrices.data ?? []) as { id: string; customer_price: string | number | null }[])
      .map((row): [string, string | number | null] => [row.id, row.customer_price]),
  ]);

  for (const item of emptyItems) {
    const order = orders.get(item.order_id);
    if (!order) continue;
    const { error: itemError } = await adminClient
      .from("invoice_items")
      .update(await itemPrefillWithCountries(adminClient, order, prices.get(item.order_id) ?? null, template))
      .eq("id", item.id);
    if (itemError) throw dbFailure(itemError);
  }

  if (needsHeader && firstOrder) {
    // Die Rechnung bekommt der Auftraggeber — ist keiner eingetragen, wie
    // bisher die Ladestelle. Seine Anschrift kommt aus dem Auftrag (aus der
    // Firmenliste gewählt) oder, wenn er nur getippt wurde, über den Namen
    // aus site_companies.
    const client = (firstOrder.client_company ?? "").trim();
    const billTo = billToOf(firstOrder);
    const customer = await loadCustomer(adminClient, billTo);
    const recipient = splitAddress(
      client
        ? (firstOrder.client_address ?? "").trim() || customerAddress(customer)
        : firstOrder.loading_address,
    );

    // Firma außerhalb Österreichs: 0 % Ust, auf der Rechnung steht dann der
    // Reverse-Charge-Hinweis. Ausland erkannt wie beim Land im Empfänger —
    // am Kürzel vor der PLZ oder an der UID-Nummer (townAndCountry).
    const foreign = townAndCountry(recipient.town, customer?.uid_nummer ?? null)[1] !== "";

    const { error: headerError } = await adminClient
      .from("invoices")
      .update({
        rechnungsdatum: invoice.rechnungsdatum ?? heuteInOesterreich(),
        empfaenger_name: billTo,
        empfaenger_strasse: recipient.street,
        empfaenger_ort: recipient.town,
        kundennummer: buildKundennummer(customer?.bmd_kto_nr),
        uid_nummer: customer?.uid_nummer ?? "",
        ust_satz: invoice.ust_satz ?? (foreign ? 0 : MWST_SATZ),
        zahlungsziel: invoice.zahlungsziel ?? zahlungszielText(customer),
        empfaenger_zusatz: template.empfaenger_zusatz,
        nummernzeilen: template.nummernzeilen,
        nummernzeilen_at: template.nummernzeilen_at,
        pauschal_text: template.pauschal_text,
        diesel_text: template.diesel_text,
      })
      .eq("id", invoiceId);
    if (headerError) throw dbFailure(headerError);
  }
}

async function loadInvoiceById(
  adminClient: SupabaseClient,
  invoiceId: string,
): Promise<InvoiceWithItems> {
  const [invoiceResult, itemsResult] = await Promise.all([
    adminClient.from("invoices").select(INVOICE_COLUMNS).eq("id", invoiceId).maybeSingle(),
    adminClient
      .from("invoice_items")
      .select(ITEM_COLUMNS)
      .eq("invoice_id", invoiceId)
      .order("reihenfolge", { ascending: true }),
  ]);

  if (invoiceResult.error) throw dbFailure(invoiceResult.error);
  if (itemsResult.error) throw dbFailure(itemsResult.error);
  if (!invoiceResult.data) throw new HttpError("Rechnung nicht gefunden.", 404);

  const invoice = invoiceResult.data as unknown as InvoiceRow;
  let freeItems: FreeItemRow[] = [];
  if (invoice.ohne_auftrag) {
    const { data, error } = await adminClient
      .from("invoice_free_items")
      .select(FREE_ITEM_COLUMNS)
      .eq("invoice_id", invoiceId)
      .order("reihenfolge", { ascending: true });
    if (error) throw dbFailure(error);
    freeItems = (data ?? []) as unknown as FreeItemRow[];
  }

  // Die eingebettete Auftragsnummer flach machen — der Client soll nicht
  // wissen müssen, wie PostgREST Beziehungen verschachtelt. Dazu eigener
  // und Fremdauftrag in eine order_id zusammengelegt (siehe ItemRow).
  type RawItem = Omit<ItemRow, "order_id" | "external" | "order_nr"> & {
    order_id: string | null;
    external_order_id: string | null;
    orders?: { order_nr?: string } | null;
    external_orders?: { order_nr?: string } | null;
  };
  const items: ItemRow[] = ((itemsResult.data ?? []) as unknown as RawItem[]).map(
    ({ orders, external_orders, order_id, external_order_id, ...item }) => ({
      ...item,
      order_id: (order_id ?? external_order_id) as string,
      external: order_id === null,
      order_nr: orders?.order_nr ?? external_orders?.order_nr ?? "",
    }),
  );

  return { invoice, items, freeItems };
}

/** Prüft die ids aus dem Request-Body: nicht leer, keine Doppelten. */
function parseOrderIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError("orderIds fehlt.", 400);
  const ids = [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))];
  if (ids.length === 0) throw new HttpError("Keine Aufträge ausgewählt.", 400);
  return ids;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Einzelne Zeile oder unique-Verletzung — beides heißt: schon verrechnet. */
function alreadyBilled(message: string): boolean {
  return message.includes("bereits auf einer Rechnung") || message.includes("duplicate key");
}

async function handleLoad(adminClient: SupabaseClient, orderId: string) {
  // orderId kann ein eigener oder ein Fremdauftrag sein. Er landet als
  // Text im or()-Filter — deshalb vorher sicherstellen, dass er wirklich nur
  // eine uuid ist und keine Filtersyntax (Beistrich, Klammern) mitbringt.
  if (!UUID_PATTERN.test(orderId)) throw new HttpError("Ungültige Auftrags-id.", 400);

  const { data, error } = await adminClient
    .from("invoice_items")
    .select("invoice_id")
    .or(`order_id.eq.${orderId},external_order_id.eq.${orderId}`)
    .maybeSingle();

  if (error) throw dbFailure(error);
  if (!data) return { invoice: null, items: [] };

  const invoiceId = (data as { invoice_id: string }).invoice_id;
  // Rechnungen, die vor dieser Fassung angelegt wurden, können noch
  // unbefüllte Felder haben — beim Öffnen nachholen.
  await prefillInvoice(adminClient, invoiceId);
  return await loadInvoiceById(adminClient, invoiceId);
}

// Datenbankfehler nur ins Log, der Client bekommt eine allgemeine Meldung.
function dbFailure(cause: unknown): HttpError {
  console.error("[export-invoice]", cause);
  return new HttpError(INTERNAL_ERROR_MESSAGE, 500);
}

/**
 * Jahr der Belegnummer: späteste Entladung der Aufträge, ohne Entladedatum
 * das Ladedatum, ohne beides das Rechnungsdatum.
 */
function invoiceYear(orders: OrderRow[], rechnungsdatum: string): number {
  const latest = orders
    .map((order) => order.unloading_date ?? order.loading_date ?? "")
    .filter((date) => /^\d{4}-/.test(date))
    .sort()
    .pop();
  return Number((latest ?? rechnungsdatum).slice(0, 4));
}

async function handleCreate(adminClient: SupabaseClient, orderIds: string[]) {
  const orders = await loadCompletedOrders(adminClient, orderIds);

  // Belegnummer und Positionen in einer Transaktion (siehe create_invoice):
  // scheitert eine Position, ist auch die Nummer nicht verbraucht.
  // Die Nummer zählt im Jahr der Entladung, nicht im Jahr, in dem die
  // Rechnung geschrieben wird: Eine Fahrt vom 30.12., verrechnet am 05.01.,
  // bekommt noch eine Nummer des alten Jahres. Bei einer Sammelrechnung
  // entscheidet die späteste Entladung.
  const rechnungsdatum = heuteInOesterreich();
  const { data: invoiceId, error } = await adminClient.rpc("create_invoice", {
    p_order_ids: orders.map((order) => order.id),
    p_jahr: invoiceYear(orders, rechnungsdatum),
  });

  if (error) {
    throw new HttpError(
      alreadyBilled(error.message)
        ? "Mindestens einer der Aufträge steht bereits auf einer Rechnung."
        : dbFailure(error).message,
      409,
    );
  }

  await prefillInvoice(adminClient, invoiceId as string);
  return await loadInvoiceById(adminClient, invoiceId as string);
}

async function handleAddItems(
  adminClient: SupabaseClient,
  invoiceId: string,
  orderIds: string[],
) {
  const { invoice, items } = await loadInvoiceById(adminClient, invoiceId);
  const orders = await loadCompletedOrders(adminClient, orderIds);
  const template = await templateFor(adminClient, invoice.empfaenger_name ?? "");

  const start = items.reduce((max, item) => Math.max(max, item.reihenfolge), 0);
  const prefills = await Promise.all(
    orders.map((order) => itemPrefillWithCountries(adminClient, order, null, template)),
  );
  const { error } = await adminClient.from("invoice_items").insert(
    orders.map((order, index) => ({
      invoice_id: invoiceId,
      // Genau eine der beiden Spalten (CHECK in 20261005140000).
      order_id: order.external ? null : order.id,
      external_order_id: order.external ? order.id : null,
      reihenfolge: start + index + 1,
      ...prefills[index],
    })),
  );

  if (error) {
    throw new HttpError(
      alreadyBilled(error.message)
        ? "Mindestens einer der Aufträge steht bereits auf einer Rechnung."
        : dbFailure(error).message,
      409,
    );
  }

  return await loadInvoiceById(adminClient, invoiceId);
}

async function handleRemoveItem(
  adminClient: SupabaseClient,
  invoiceId: string,
  itemId: string,
) {
  const { items } = await loadInvoiceById(adminClient, invoiceId);

  if (!items.some((item) => item.id === itemId)) {
    throw new HttpError("Position nicht gefunden.", 404);
  }
  // Eine Rechnung ohne Position hätte trotzdem eine Belegnummer verbraucht —
  // und würde leer gedruckt. Die letzte Ladung bleibt deshalb stehen.
  if (items.length <= 1) {
    throw new HttpError("Die letzte Ladung einer Rechnung kann nicht entfernt werden.", 409);
  }

  const { error } = await adminClient.from("invoice_items").delete().eq("id", itemId);
  if (error) throw dbFailure(error);

  return await loadInvoiceById(adminClient, invoiceId);
}

/**
 * Dieselzuschlag einer Position in Euro. Ein von Hand eingetragener Betrag
 * gilt (z. B. Isabellenhütte), sonst Preis mal Prozentsatz, auf Cent
 * gerundet. null, wenn es keinen Zuschlag gibt. Gleiche Rechnung wie
 * dieselAmount in lib/invoiceTotals.ts.
 */
function dieselAmount(item: ItemRow): number | null {
  const betrag = toNumber(item.diesel_betrag);
  if (betrag !== null) return betrag === 0 ? null : roundCents(betrag);
  const preis = toNumber(item.preis);
  const prozent = toNumber(item.diesel_prozent);
  if (preis === null || prozent === null || prozent === 0) return null;
  return roundCents((preis * prozent) / 100);
}

/**
 * Was eine Position kostet: Preis, Zuschlag für weitere Stellen und
 * Dieselzuschlag; null ohne alles. Gleiche Rechnung wie positionTotal in
 * lib/invoiceTotals.ts.
 */
function positionTotal(item: ItemRow): number | null {
  const preis = toNumber(item.preis);
  const stopp = toNumber(item.stopp_betrag);
  const diesel = dieselAmount(item);
  if (preis === null && stopp === null && diesel === null) return null;
  return roundCents((preis ?? 0) + (stopp ?? 0) + (diesel ?? 0));
}

/** Kalenderwoche nach ISO 8601 ("47") zu 'YYYY-MM-DD'; leer ohne Datum. */
function isoWeek(isoDate: string | null): string {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return "";
  const date = new Date(Date.UTC(y, m - 1, d));
  // Auf den Donnerstag derselben Woche: Dessen Jahr ist das der Woche.
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return String(Math.ceil(((date.getTime() - yearStart) / 86400000 + 1) / 7));
}

/** Zeile über dem Dieselzuschlag: "Dieselzuschlag 7 %", "11 % Dieselzuschlag", "Dieselzuschlag KW 47". */
function dieselLabel(template: string | null, prozent: number | null, item: ItemRow): string {
  let label = (template ?? "").trim() || DEFAULT_TEMPLATE.diesel_text;
  // Fester Betrag statt Prozent: Aus "Dieselzuschlag {prozent} %" wird
  // "Dieselzuschlag", nicht "Dieselzuschlag  %".
  label = prozent === null
    ? label.replace(/\s*\{prozent\}\s*%?\s*/g, " ").replace(/\s+/g, " ").trim()
    : label.replaceAll("{prozent}", String(prozent).replace(".", ","));
  // Die KW des Zuschlags trägt der Chef ein, wenn sie nicht die der Ladung ist.
  const ownKw = (item.diesel_kw ?? "").trim();
  if (label.includes("{kw}")) {
    return label.replaceAll("{kw}", ownKw || isoWeek(item.ladedatum ?? item.position_datum));
  }
  // Text ohne {kw} (etwa eine Rechnung von vor der Kundenvorlage): Eine
  // eingetragene KW kommt trotzdem auf die Rechnung, sonst ginge sie verloren.
  return ownKw ? `${label} KW ${ownKw}` : label;
}

/**
 * Fett ist breiter als die Breiten in ARIAL_WIDTHS (normal) — rund 10 %.
 * Bezeichnung und Nummernzeilen stehen fett, die übrigen Zeilen passen
 * damit erst recht.
 */
const BOLD_FACTOR = 1.1;

/**
 * Platz für Text ab Spalte B bis vor die Spalte "Preis" (B bis E, rund
 * 108 mm = 305 pt). Etwas weniger, weil Excel Spalten schmaler druckt, als
 * es sie anzeigt.
 */
const TEXT_MAX_PT = 285;

/**
 * Bricht einen Text an Leerzeichen in Zeilen, die vor "Preis" enden — sonst
 * läuft eine lange Bezeichnung über den Betrag hinaus. Ein einzelnes Wort,
 * das allein zu lang ist, wird hart getrennt.
 */
function boldWidthPt(text: string): number {
  return arialWidthPt(text) * BOLD_FACTOR;
}

function wrapText(text: string, maxPt = TEXT_MAX_PT): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (boldWidthPt(candidate) <= maxPt) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (boldWidthPt(line) > maxPt) {
      let cut = line.length - 1;
      while (cut > 1 && boldWidthPt(line.slice(0, cut)) > maxPt) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

/**
 * Eine Bezeichnung, die im Auftrag schon vor der Nummer steht ("Tour Nr.
 * 0079586"). Steht in der Vorlage eine eigene davor, fällt sie weg — sonst
 * stünde "Tour Nr. Tour Nr. 0079586" auf der Rechnung.
 */
const NUMBER_LABEL = /^(tour\s*(nr\.?|nummer)|transport[\s-]*(nr\.?|nummer|order)|auftrags?[\s-]*(nr\.?|nummer))\s*:?\s*/i;

/**
 * Die fetten Zeilen unter der Bezeichnung, aus den Nummernzeilen der
 * Rechnung. Eine Zeile, deren Platzhalter alle leer sind ("CMR: {cmr}"
 * ohne CMR-Nr.), fällt weg; feste Zeilen bleiben.
 */
/** Ladestelle mit österreichischer PLZ ("AT-8605 Kapfenberg", alt "A-8605"). */
const AUSTRIAN_PLZ = /(^|[^\p{L}])(AT|A)\s*-\s*\d{4}(?!\d)/iu;

/**
 * Nummernzeilen einer Position: bei Ladestelle in Österreich die eigenen,
 * wenn die Rechnung welche hat (Isabellenhütte: "Ladeliste …"), sonst die
 * normalen.
 */
function nummernzeilenFor(invoice: InvoiceRow, item: ItemRow): string | null {
  const austria = (invoice.nummernzeilen_at ?? "").trim();
  return austria && AUSTRIAN_PLZ.test(item.ladestelle ?? "") ? austria : invoice.nummernzeilen;
}

function nummernLines(template: string | null, item: ItemRow): string[] {
  const transportnr = (item.transportnr ?? "").trim();
  const values: Record<string, string> = {
    lieferung: (item.lieferung ?? "").trim(),
    cmr: (item.cmr_nr ?? "").trim(),
    text1: (item.textzeile1 ?? "").trim(),
    text2: (item.textzeile2 ?? "").trim(),
  };

  // Steht {text1}/{text2} nicht in der Vorlage, kommen die Zeilen vor die
  // Nummernzeilen — sonst ginge ein eingetragener Text verloren.
  const lines = (template ?? DEFAULT_TEMPLATE.nummernzeilen).split(/\r?\n/);
  const extra = (["text2", "text1"] as const).filter((key) => !lines.some((line) => line.includes(`{${key}}`)));
  for (const key of extra) lines.unshift(`{${key}}`);

  return lines
    .map((line) => {
      const trimmed = line.trim();
      values.transportnr = trimmed.startsWith("{transportnr}")
        ? transportnr
        : transportnr.replace(NUMBER_LABEL, "");
      const used = [...trimmed.matchAll(/\{(transportnr|lieferung|cmr|text1|text2)\}/g)].map((m) => m[1]);
      if (used.length > 0 && used.every((key) => !values[key])) return "";
      return trimmed.replace(/\{(transportnr|lieferung|cmr|text1|text2)\}/g, (_, key: string) => values[key]).trim();
    })
    .filter(Boolean);
}

/**
 * Länder zu den Kürzeln vor der Postleitzahl ("D-59174 Kamen"). Auf der
 * Rechnung steht bei Auslandskunden der Ort ohne Kürzel und darunter das
 * Land — wie auf der Musterrechnung "59174 Kamen / Deutschland". Österreich
 * bekommt keine Landzeile. Ein unbekanntes Kürzel bleibt, wie es ist, statt
 * ein Land zu raten.
 */
const COUNTRY_NAMES: Record<string, string> = {
  D: "Deutschland",
  DE: "Deutschland",
  I: "Italien",
  IT: "Italien",
  CH: "Schweiz",
  FL: "Liechtenstein",
  LI: "Liechtenstein",
  SLO: "Slowenien",
  SI: "Slowenien",
  H: "Ungarn",
  HU: "Ungarn",
  CZ: "Tschechien",
  SK: "Slowakei",
  PL: "Polen",
  HR: "Kroatien",
  F: "Frankreich",
  FR: "Frankreich",
  NL: "Niederlande",
  B: "Belgien",
  BE: "Belgien",
  L: "Luxemburg",
  LU: "Luxemburg",
  DK: "Dänemark",
  S: "Schweden",
  SE: "Schweden",
  RO: "Rumänien",
  BG: "Bulgarien",
  E: "Spanien",
  ES: "Spanien",
  P: "Portugal",
  PT: "Portugal",
  GB: "Großbritannien",
  UK: "Großbritannien",
  GR: "Griechenland",
};

/**
 * Länderkennzeichen am Anfang der UID-Nummer ("DE 125231890") → Land.
 * Österreich (ATU…) steht absichtlich nicht drin: keine Landzeile.
 */
const UID_COUNTRIES: Record<string, string> = {
  DE: "Deutschland",
  IT: "Italien",
  CHE: "Schweiz",
  SI: "Slowenien",
  HU: "Ungarn",
  CZ: "Tschechien",
  SK: "Slowakei",
  PL: "Polen",
  HR: "Kroatien",
  FR: "Frankreich",
  NL: "Niederlande",
  BE: "Belgien",
  LU: "Luxemburg",
  DK: "Dänemark",
  SE: "Schweden",
  RO: "Rumänien",
  BG: "Bulgarien",
  ES: "Spanien",
  PT: "Portugal",
  GB: "Großbritannien",
  // Griechenland führt in der UID "EL", nicht "GR".
  EL: "Griechenland",
};

function countryFromUid(uid: string | null): string {
  const letters = (uid ?? "").trim().toUpperCase().match(/^[A-Z]+/)?.[0] ?? "";
  // "CHE…" vor "CH…" prüfen; sonst reichen die ersten zwei Buchstaben.
  return UID_COUNTRIES[letters.slice(0, 3)] ?? UID_COUNTRIES[letters.slice(0, 2)] ?? "";
}

/**
 * Ort und Land für den Empfängerblock, wie auf den Rechnungen der Firma:
 * "D-59174 Kamen" → ["59174 Kamen", "Deutschland"], das Land in einer
 * eigenen Zeile. Österreich ohne Landzeile und ohne "AT-".
 *
 * Das Land kommt aus dem Kürzel vor der PLZ, sonst aus der UID-Nummer: Fehlt
 * das Kürzel in der Firmenliste, setzt die App "AT-" davor (customerAddress),
 * und ohne UID-Abgleich stünde ein deutscher Kunde als österreichischer da.
 * Die UID ist verlässlicher und hat deshalb Vorrang vor einem "AT-".
 */
function townAndCountry(town: string, uid: string | null): [string, string] {
  const trimmed = town.trim();
  const match = trimmed.match(/^([A-Za-z]{1,3})-\s*(.+)$/);
  const code = match ? match[1].toUpperCase() : "";
  const rest = match ? match[2].trim() : trimmed;
  const austrian = code === "A" || code === "AT";

  const fromPrefix = match && !austrian ? COUNTRY_NAMES[code] : undefined;
  if (fromPrefix) return [rest, fromPrefix];
  // Unbekanntes Kürzel: lieber stehen lassen als ein Land raten.
  if (match && !austrian) return [trimmed, ""];

  return [rest, countryFromUid(uid)];
}

/** Hinweis bei 0 % USt — wie auf den Rechnungen an Auslandskunden. */
const REVERSE_CHARGE_TEXT = "Nach § 3a (6) UStG in Österreich nicht steuerbar. Reverse Charge";

/** Baut die .xlsx-Datei — ausschließlich aus dem gespeicherten Inhalt. */
async function buildWorkbook({ invoice, items, freeItems = [] }: InvoiceWithItems): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Rechnung", {
    pageSetup: PAGE_SETUP,
    properties: { defaultRowHeight: LINE_PT },
    // Ohne Blattansicht (<sheetViews>) in der Datei liest Excel jede
    // Zeilenhöhe um ein Fünftel zu niedrig ein — dann rutscht alles nach
    // oben und passt nicht mehr ins vorgedruckte Papier. Mit Ansicht stimmen
    // die Höhen auf den Punkt (in Excel nachgemessen).
    views: [{ state: "normal", showGridLines: false }],
  });

  // Arial 10 wie auf der Musterrechnung — ExcelJS' Standard wäre Calibri 11.
  const BASE_FONT = { name: "Arial", size: 10 };

  // Spalten so breit, dass alles dort steht, wo es auf der Musterrechnung
  // steht (Millimeter ab der linken Blattkante, Rand 19 mm):
  //   A 19–47: Datum, Beschriftungen unten
  //   B 47–70: Bezeichnung, "Ladestelle:", "pauschal"
  //   C 70–127: Ort und Datum der Lade-/Entladestelle
  //   D 127–133: rechter Kopfblock ("Belegnummer:"), läuft nach E hinein
  //   E 133–158: "€", rechtsbündig
  //   F 158–183: Betrag, rechtsbündig
  // E und F zusammen 5 cm: So lang sind die Striche unter den Beträgen
  // (underline). Der Kopfblock-Text in D steht über die leere Zelle E.
  // Excel misst Spaltenbreiten in Zeichen der Standardschrift; umgerechnet
  // mit 7 px je Zeichen plus 5 px Rand bei 96 dpi. Excel druckt Spalten aber
  // nicht ganz so breit, wie es sie anzeigt; die Werte unten sind deshalb an
  // einem echten Excel-PDF nachgemessen und korrigiert, nicht nur gerechnet.
  const mmToWidth = (mm: number) => Math.round(((mm / 0.2646 - 5) / 7) * 100) / 100;
  sheet.columns = [
    { key: "a", width: mmToWidth(27.1) },
    { key: "b", width: mmToWidth(23.0) },
    { key: "c", width: mmToWidth(53.8) },
    { key: "d", width: mmToWidth(4.75) },
    { key: "e", width: mmToWidth(26.2) },
    { key: "f", width: mmToWidth(26.2) },
  ];

  type Col = "a" | "b" | "c" | "d" | "e" | "f";
  let next = 1;
  let used = 0; // Punkt, die auf der aktuellen Seite schon belegt sind

  /** Schreibt die nächste Zeile mit fester Höhe und gibt sie zurück. */
  function addRow(height: number, values: Partial<Record<Col, unknown>> = {}) {
    const row = sheet.getRow(next++);
    row.height = height;
    row.font = BASE_FONT;
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== null && value !== "") {
        row.getCell(key).value = value as never;
      }
    }
    used += height;
    return row;
  }

  function money(row: ReturnType<typeof addRow>, amount: number | null) {
    row.getCell("e").value = "€";
    row.getCell("e").alignment = { horizontal: "right" };
    const cell = row.getCell("f");
    cell.value = amount;
    cell.numFmt = "#,##0.00";
    cell.alignment = { horizontal: "right" };
  }

  /** Strich unter "€" und Betrag, 5 cm (Spalten E und F). */
  function underline(row: ReturnType<typeof addRow>, style: "thin" | "double") {
    for (const key of ["e", "f"]) row.getCell(key).border = { bottom: { style } };
  }

  const name = invoice.empfaenger_name ?? "";
  const street = invoice.empfaenger_strasse ?? "";
  const [town, country] = townAndCountry(invoice.empfaenger_ort ?? "", invoice.uid_nummer);
  let page = 0;
  let itemsOnPage = 0;

  /**
   * Kopf jeder Seite: Empfänger links, Rechnungsblock rechts, Tabellenkopf.
   * Auf jeder Seite gleich, nur die Seitenzahl wächst — so ist jedes Blatt
   * für sich zuzuordnen, wie auf den bisherigen Sammelrechnungen.
   */
  function writeHeader() {
    page += 1;
    used = 0;
    itemsOnPage = 0;

    // Empfänger in Arial 12, rechter Block in Arial 11 — wie auf der
    // Musterrechnung angemerkt. Positionen und Summen bleiben Arial 10.
    const title = addRow(HEAD_PT.title, { a: name, d: "R e c h n u n g" });
    title.getCell("a").font = { ...BASE_FONT, size: 12 };
    title.getCell("d").font = { ...BASE_FONT, size: 13, bold: true };

    addRow(HEAD_PT.gap);
    const right: Array<[string, unknown]> = [
      ["Belegnummer:", invoice.belegnummer ?? ""],
      ["Datum:", toExcelDate(invoice.rechnungsdatum)],
      ["Seite:", page],
      ["Kundennummer:", invoice.kundennummer ?? ""],
      ["Ihre UID-Nr.:", invoice.uid_nummer ?? ""],
    ];
    // "Abteilung Kreditoren" o. Ä. direkt unter dem Namen, wie bei voestalpine Rail.
    const zusatzZeile = (invoice.empfaenger_zusatz ?? "").trim();
    const left = [...(zusatzZeile ? [zusatzZeile] : []), street, town, country, "", ""].slice(0, 5);
    right.forEach(([label, value], i) => {
      const row = addRow(HEAD_PT.line, { a: left[i], d: label, f: value });
      row.getCell("a").font = { ...BASE_FONT, size: 12 };
      row.getCell("d").font = { ...BASE_FONT, size: 11 };
      row.getCell("f").font = { ...BASE_FONT, size: 11 };
      row.getCell("f").alignment = { horizontal: "right" };
      if (i === 1) row.getCell("f").numFmt = "dd.mm.yyyy";
    });

    const head = addRow(HEAD_PT.tableHead, { a: "Datum", b: "Bezeichnung", f: "Preis" });
    head.font = { ...BASE_FONT, bold: true };
    addRow(HEAD_PT.afterTableHead);
  }

  /** "Übertrag:" mit der Summe bisher — am Ende einer Seite und oben auf der nächsten. */
  function writeCarry(amount: number) {
    // Unter "Bezeichnung", auf Höhe von "pauschal" — wie auf den
    // Sammelrechnungen der Firma.
    const row = addRow(CARRY_ROW_PT, { b: "Übertrag:" });
    row.getCell("b").font = { ...BASE_FONT, bold: true };
    money(row, amount);
    row.getCell("f").font = { ...BASE_FONT, bold: true };
    return row;
  }

  /** Seite voll: Übertrag unten, Umbruch, Kopf und Übertrag auf der neuen Seite. */
  function newPage(carried: number) {
    // Strich direkt unter dem letzten Betrag der Seite, wie auf den
    // Rechnungen der Firma — nicht mit Abstand über dem Übertrag.
    if (lastPriceRow) underline(lastPriceRow, "thin");
    addRow(GAP_PT);
    const carry = writeCarry(carried);
    carry.addPageBreak();
    writeHeader();
    writeCarry(carried);
    addRow(GAP_PT);
  }

  // --- Positionen ------------------------------------------------------------
  type Line = { height: number; write: () => ReturnType<typeof addRow> };

  /** Alle Zeilen einer Position, damit sich vorher ausrechnen lässt, ob sie passt. */
  function itemLines(item: ItemRow): Line[] {
    const lines: Line[] = [];
    const push = (values: Partial<Record<Col, unknown>>, after?: (row: ReturnType<typeof addRow>) => void) => {
      const height = lineHeight(values);
      lines.push({
        height,
        write: () => {
          const row = addRow(height, values);
          after?.(row);
          return row;
        },
      });
    };

    const bold = (row: ReturnType<typeof addRow>) => {
      row.getCell("b").font = { ...BASE_FONT, bold: true };
    };

    // Eine lange Bezeichnung bricht vor "Preis" um; das Datum steht nur in
    // der ersten Zeile.
    wrapText(item.bezeichnung ?? "").forEach((text, i) => {
      if (i > 0) return push({ b: text }, bold);
      push({ a: toExcelDate(item.position_datum), b: text }, (row) => {
        row.getCell("a").numFmt = "dd.mm.yyyy";
        // Excel stellt ein Datum sonst rechtsbündig; es gehört unter "Datum".
        row.getCell("a").alignment = { horizontal: "left" };
        bold(row);
      });
    });

    // Nummernzeilen nach der Vorlage des Kunden; ohne Vorlage nur die
    // Transportnummer, so wie sie im Auftrag steht.
    for (const line of nummernLines(nummernzeilenFor(invoice, item), item)) {
      for (const text of wrapText(line)) push({ b: text }, bold);
    }

    const ladeDatum = toGermanDate(item.ladedatum);
    const entladeDatum = toGermanDate(item.entladedatum);
    const placeRows = (label: string, place: string | null, datum: string) => {
      const { lines: placeTexts, multi } = placeBlock(place, datum);
      placeTexts.forEach((text, i) =>
        push(i === 0 ? { b: multi ? `${label}n:` : `${label}:`, c: text } : { c: text })
      );
    };
    placeRows("Ladestelle", item.ladestelle, ladeDatum);
    placeRows("Entladestelle", item.entladestelle, entladeDatum);

    const zusatz = (item.zusatztext ?? "").trim();
    if (zusatz) for (const text of wrapText(zusatz)) push({ b: text });

    const pauschal = (invoice.pauschal_text ?? "").trim() || DEFAULT_TEMPLATE.pauschal_text;
    push({ b: pauschal }, (row) => money(row, toNumber(item.preis)));

    // Zuschlag für weitere Lade-/Entladestellen, wie der Dieselzuschlag in
    // zwei Zeilen: "2. Entladestelle", darunter "pauschal" mit dem Betrag.
    // Ohne Betrag keine Zeile — der Zuschlag ist freiwillig.
    const stopp = toNumber(item.stopp_betrag);
    if (stopp !== null && stopp !== 0) {
      const stoppLabel = (item.stopp_text ?? "").trim() || "weitere Lade-/Entladestelle";
      for (const text of wrapText(stoppLabel)) push({ b: text });
      push({ b: "pauschal" }, (row) => money(row, stopp));
    }

    // Wie auf den Rechnungen der Firma zwei Zeilen: der Zuschlag als Text,
    // darunter "pauschal" mit dem Betrag.
    // Ein fester Betrag gilt ohne Prozentsatz (dieselAmount).
    const diesel = dieselAmount(item);
    if (diesel !== null) {
      const prozent = toNumber(item.diesel_betrag) === null ? toNumber(item.diesel_prozent) : null;
      for (const text of wrapText(dieselLabel(invoice.diesel_text, prozent, item))) push({ b: text });
      push({ b: "pauschal" }, (row) => money(row, diesel));
    }

    lines.push({ height: GAP_PT, write: () => addRow(GAP_PT) });
    return lines;
  }

  /**
   * Zeilen einer Position ohne Auftrag, wie auf den Rechnungen der Firma:
   * fett der Titel (mit Datum), darunter die Details, dann Stückzeilen mit
   * Betrag oder "pauschal" mit dem Preis.
   */
  function freeItemLines(item: FreeItemRow): Line[] {
    const lines: Line[] = [];
    const push = (values: Partial<Record<Col, unknown>>, after?: (row: ReturnType<typeof addRow>) => void) => {
      const height = lineHeight(values);
      lines.push({
        height,
        write: () => {
          const row = addRow(height, values);
          after?.(row);
          return row;
        },
      });
    };
    const bold = (row: ReturnType<typeof addRow>) => {
      row.getCell("b").font = { ...BASE_FONT, bold: true };
    };
    const textLines = (text: string | null) =>
      (text ?? "").split("\n").map((line) => line.trim()).filter(Boolean);

    let first = true;
    for (const line of textLines(item.titel)) {
      for (const text of wrapText(line)) {
        if (!first) {
          push({ b: text }, bold);
          continue;
        }
        first = false;
        push({ a: toExcelDate(item.position_datum), b: text }, (row) => {
          row.getCell("a").numFmt = "dd.mm.yyyy";
          row.getCell("a").alignment = { horizontal: "left" };
          bold(row);
        });
      }
    }
    // Ohne Titel steht das Datum trotzdem vorne, in der ersten Detailzeile.
    let dateLeft = first ? item.position_datum : null;
    const withDate = (values: Partial<Record<Col, unknown>>) => {
      if (!dateLeft) return { values };
      const date = toExcelDate(dateLeft);
      dateLeft = null;
      return {
        values: { a: date, ...values },
        after: (row: ReturnType<typeof addRow>) => {
          row.getCell("a").numFmt = "dd.mm.yyyy";
          row.getCell("a").alignment = { horizontal: "left" };
        },
      };
    };

    // "Ladestelle: Graz" wie bei den Aufträgen in zwei Spalten.
    for (const line of textLines(item.details)) {
      const place = /^(Ladestelle|Entladestelle):\s*(.*)$/i.exec(line);
      if (place) {
        const { values, after } = withDate({ b: `${place[1]}:`, c: place[2] });
        push(values, after);
        continue;
      }
      for (const text of wrapText(line)) {
        const { values, after } = withDate({ b: text });
        push(values, after);
      }
    }

    const zeilen = item.zeilen ?? [];
    for (const zeile of zeilen) {
      const menge = toNumber(zeile.menge ?? null);
      const einzel = toNumber(zeile.einzelpreis ?? null);
      const fmt = (value: number) =>
        value.toLocaleString("de-AT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const text = [
        menge !== null ? `${String(menge).replace(".", ",")} Stk.` : "",
        (zeile.text ?? "").trim(),
        menge !== null && einzel !== null ? `à € ${fmt(einzel)}` : "",
      ].filter(Boolean).join(" ");
      const { values, after } = withDate({ b: text });
      push(values, (row) => {
        after?.(row);
        money(row, toNumber(zeile.betrag ?? null));
      });
    }
    if (zeilen.length === 0) {
      const { values, after } = withDate({ b: (item.pauschal_text ?? "").trim() || "pauschal" });
      push(values, (row) => {
        after?.(row);
        money(row, toNumber(item.preis));
      });
    }

    lines.push({ height: GAP_PT, write: () => addRow(GAP_PT) });
    return lines;
  }

  writeHeader();
  let carried = 0;
  let lastPriceRow: ReturnType<typeof addRow> | null = null;

  for (const item of items) {
    const lines = itemLines(item);
    const height = lines.reduce((sum, line) => sum + line.height, 0);

    // Eine Position zerfällt nie auf zwei Blätter. Unten muss noch der
    // Übertrag Platz haben.
    if (used + height > PAGE_PT - CARRY_PT && itemsOnPage > 0) {
      newPage(carried);
    }

    for (const line of lines) {
      const row = line.write();
      if (row.getCell("f").value !== null && row.getCell("f").value !== undefined) lastPriceRow = row;
    }
    carried = roundCents(carried + (positionTotal(item) ?? 0));
    itemsOnPage += 1;
  }

  for (const item of freeItems) {
    const lines = freeItemLines(item);
    const height = lines.reduce((sum, line) => sum + line.height, 0);
    if (used + height > PAGE_PT - CARRY_PT && itemsOnPage > 0) {
      newPage(carried);
    }
    for (const line of lines) {
      const row = line.write();
      if (row.getCell("f").value !== null && row.getCell("f").value !== undefined) lastPriceRow = row;
    }
    carried = roundCents(carried + (freeItemTotal(item) ?? 0));
    itemsOnPage += 1;
  }

  // Strich unter dem letzten Betrag, über dem Nettobetrag.
  if (lastPriceRow) underline(lastPriceRow, "thin");

  // --- Summen ----------------------------------------------------------------
  // Feste Zahlen, keine Formeln: sie dürfen vom Chef überschrieben sein (z. B.
  // ein vereinbarter Gesamtpreis), und eine Formel würde das beim Öffnen
  // wieder zurückrechnen. Fehlt jeder Preis, bleiben die Zellen leer.
  const totals = computeTotals({ invoice, items, freeItems });
  const ustSatz = toNumber(invoice.ust_satz);
  // Reverse Charge nur bei einer Firma außerhalb Österreichs (Landzeile im
  // Empfänger) — eine österreichische Rechnung mit 0 % bekäme sonst einen
  // falschen Hinweis. Rechnungen ohne Auftrag (Pönale, Schadenersatz) sind
  // keine Leistung und bekommen ihn nie; dort steht der Schlusstext.
  const reverseCharge = ustSatz === 0 && country !== "" && !invoice.ohne_auftrag;
  const schlusstext = (invoice.schlusstext ?? "").trim();
  const totalsHeight =
    TOTAL_PT * 2 + LINE_PT + UMLAUT_PT + GAP_PT +
    (reverseCharge || schlusstext ? LINE_PT + CARRY_ROW_PT : 0);

  if (used + totalsHeight > PAGE_PT) newPage(carried);

  // Nur die Beschriftung fett, der Betrag nicht (anders als beim Endbetrag).
  const netto = addRow(TOTAL_PT, { a: "Nettobetrag gesamt:" });
  money(netto, totals.netto);
  netto.getCell("a").font = { ...BASE_FONT, bold: true };

  // "0 % Ust von EUR      4.704,11" — der Satz ist im Formular änderbar,
  // numeric kommt als "20.00" an.
  const ust = addRow(LINE_PT, {
    a: ustSatz === null ? "Ust von EUR" : `${String(ustSatz).replace(".", ",")} % Ust von EUR`,
    c: totals.netto,
  });
  ust.getCell("c").numFmt = "#,##0.00";
  // Linksbündig wie auf der Musterrechnung — Excel stellt Zahlen sonst rechts.
  ust.getCell("c").alignment = { horizontal: "left", indent: 2 };
  money(ust, totals.ust);
  underline(ust, "thin");

  const end = addRow(TOTAL_PT, { a: "Rechnungsendbetrag:" });
  end.font = { ...BASE_FONT, bold: true };
  money(end, totals.end);
  underline(end, "double");

  addRow(GAP_PT);
  if (invoice.gegenverrechnung) {
    // Wird mit der Rechnung des Frächters verrechnet, nicht überwiesen.
    const offset = addRow(UMLAUT_PT, { a: "Gegenverrechnung - bitte nicht einzahlen!" });
    offset.getCell("a").font = { ...BASE_FONT, bold: true };
  } else {
    const zielValues = { a: "Zahlungsziel:", b: invoice.zahlungsziel ?? "" };
    const ziel = addRow(lineHeight(zielValues), zielValues);
    ziel.getCell("a").font = { ...BASE_FONT, bold: true };
  }
  if (schlusstext) {
    addRow(LINE_PT);
    addRow(CARRY_ROW_PT, { a: schlusstext });
  }

  // Eine Leerzeile Abstand zum Zahlungsziel; die Zeile selbst höher, sonst
  // schneidet Excel die Punkte vom Ö in "Österreich" ab.
  if (reverseCharge) {
    addRow(LINE_PT);
    addRow(CARRY_ROW_PT, { a: REVERSE_CHARGE_TEXT });
  }

  return await workbook.xlsx.writeBuffer();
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

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) ?? {};
  } catch {
    // Kein oder kaputtes JSON — unten als fehlende Angaben behandelt.
  }

  const action = typeof body.action === "string" ? body.action : "export";
  const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
  const orderId = typeof body.orderId === "string" ? body.orderId : "";

  try {
    switch (action) {
      case "load":
        if (!orderId) throw new HttpError("orderId fehlt.", 400);
        return json(await handleLoad(adminClient, orderId));

      case "create":
        return json(await handleCreate(adminClient, parseOrderIds(body.orderIds)));

      case "addItems":
        if (!invoiceId) throw new HttpError("invoiceId fehlt.", 400);
        return json(await handleAddItems(adminClient, invoiceId, parseOrderIds(body.orderIds)));

      case "removeItem": {
        const itemId = typeof body.itemId === "string" ? body.itemId : "";
        if (!invoiceId || !itemId) throw new HttpError("invoiceId oder itemId fehlt.", 400);
        return json(await handleRemoveItem(adminClient, invoiceId, itemId));
      }

      case "export": {
        if (!invoiceId) throw new HttpError("invoiceId fehlt.", 400);
        const invoice = await loadInvoiceById(adminClient, invoiceId);
        const buffer = await buildWorkbook(invoice);
        // "810/2026" → "RN 810_2026.xlsx" (wie in invoiceService.ts).
        const fileName = `RN ${(invoice.invoice.belegnummer ?? "").replace(/\//g, "_")}.xlsx`;

        return new Response(buffer, {
          headers: {
            ...corsHeaders,
            // octet-stream, nicht der exakte xlsx-Typ: supabase-js entscheidet in
            // functions.invoke am Content-Type, wie der Body gelesen wird, und
            // macht aus allem Unbekannten UTF-8-Text — die Binärdatei wäre
            // zerstört. Den richtigen Typ setzt der Client beim Speichern.
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename="${fileName}"`,
          },
        });
      }

      default:
        return json({ error: `Unbekannte Aktion "${action}".` }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return internalError("export-invoice", e);
  }
});
