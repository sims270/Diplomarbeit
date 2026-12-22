import { fetchAll } from '@/lib/fetchAll';
import { supabase } from '@/lib/supabase';
import { Platform } from 'react-native';
import { computeInvoiceTotals, positionTotal } from '@/lib/invoiceTotals';
import { INVOICE_FOLDER_KEY, saveFileToFolder, type SavedFile } from '@/lib/folderSave';

/**
 * Rechnungen zu erledigten Aufträgen: als Einzelrechnung (eine Ladung) oder
 * als Sammelrechnung (mehrere Ladungen auf einer Rechnung — große Kunden
 * wollen nicht jede Fahrt einzeln verrechnet haben). Bearbeitbar im
 * Chef-Dashboard, herunterladbar als Excel-Datei.
 *
 * Angelegt, vorbefüllt und um Ladungen erweitert wird serverseitig von der
 * Edge Function export-invoice (dort wird auch die Belegnummer vergeben) —
 * dieselbe Aufteilung wie beim Tanklisten-Export in
 * app/services/tankEntryService.ts: exceljs ist keine Abhängigkeit der App,
 * und die Function prüft zugleich, dass wirklich ein Chef-Account fragt.
 *
 * Geändert wird danach über die Datenbankfunktion save_invoice, die Kopf und
 * Positionen in einer Transaktion schreibt (20261119140000).
 * Tabellen: supabase/migrations/20260914130000_add_collective_invoices.sql
 */
export interface InvoiceHeader {
  id: string;
  belegnummer: string;
  /** ISO 'YYYY-MM-DD', wie überall im Projekt (siehe lib/dateFormat.ts) */
  rechnungsdatum: string;
  empfaengerName: string;
  empfaengerStrasse: string;
  empfaengerOrt: string;
  kundennummer: string;
  uidNummer: string;
  ustSatz: string;
  zahlungsziel: string;
  /**
   * Die Beträge unter den Positionen. null = automatisch aus Preisen und
   * Ust-Satz berechnet (lib/invoiceTotals.ts); ein String = vom Chef
   * eingetragen, auch während er gerade leer getippt ist.
   */
  nettoBetrag: string | null;
  ustBetrag: string | null;
  endBetrag: string | null;
  /**
   * Texte aus der Rechnungsvorlage des Kunden (20261214120000), beim Anlegen
   * kopiert und je Rechnung änderbar. Zeile unter dem Empfängernamen, z. B.
   * "Abteilung Kreditoren"; leer = keine.
   */
  empfaengerZusatz: string;
  /** Fette Zeilen unter der Bezeichnung, mit {transportnr}, {lieferung}, {cmr}. */
  nummernzeilen: string;
  /** Statt nummernzeilen bei Ladestelle in Österreich; leer = keine eigenen. */
  nummernzeilenAt: string;
  /** Text vor dem Preis, z. B. "pauschal inkl. Dieselzuschlag". */
  pauschalText: string;
  /** Zeile über dem Dieselzuschlag, mit {prozent} und {kw}. */
  dieselText: string;
}

/** Eine Position = eine verrechnete Ladung (ein Auftrag). */
export interface InvoiceItem {
  id: string;
  /** Eigener Auftrag oder Fremdauftrag — die Edge Function legt beide in ein Feld zusammen. */
  orderId: string;
  /** true = Fremdauftrag (fremder Frachtführer, verrechnet wird trotzdem der Auftraggeber). */
  external: boolean;
  /** Nur zur Anzeige — auf der Rechnung steht die bearbeitbare transportnr. */
  orderNr: string;
  positionDatum: string;
  bezeichnung: string;
  transportnr: string;
  ladestelle: string;
  ladedatum: string;
  entladestelle: string;
  entladedatum: string;
  /** Leer, solange kein Preis vereinbart ist — dann bleibt die Zelle leer. */
  preis: string;
  /** Freie Zeile über "pauschal", z. B. "12 Stk. Europaletten getauscht"; leer = keine. */
  zusatztext: string;
  /** Dieselzuschlag in Prozent vom Preis, z. B. "7"; leer = keiner. */
  dieselProzent: string;
  /** Dieselzuschlag als fester Betrag in Euro, gilt statt des Prozentsatzes; leer = keiner. */
  dieselBetrag: string;
  /** Kalenderwoche des Dieselzuschlags für {kw}; leer = KW des Ladedatums. */
  dieselKw: string;
  /** Von Hand eingetragen, steht über {lieferung} in den Nummernzeilen. */
  lieferung: string;
  /** Von Hand eingetragen, steht über {cmr} in den Nummernzeilen. */
  cmrNr: string;
  /** Freie fette Zeilen über den Nummernzeilen, z. B. "Sondertransport"; leer = keine. */
  textzeile1: string;
  textzeile2: string;
  /** Text der Zuschlagszeile für weitere Stellen, z. B. "2. Entladestelle". */
  stoppText: string;
  /** Zuschlag für weitere Lade-/Entladestellen in Euro; leer = keiner, dann keine Zeile. */
  stoppBetrag: string;
}

export interface Invoice {
  header: InvoiceHeader;
  items: InvoiceItem[];
}

/** Ein erledigter Auftrag, der noch auf keiner Rechnung steht. */
export interface BillableOrder {
  id: string;
  /** true = Fremdauftrag. */
  external: boolean;
  orderNr: string;
  /**
   * Referenznummer des Kunden (orders.reference_number bzw.
   * external_orders.loading_number), damit der Chef in der Liste erkennt,
   * welche Ladung es war. '' = keine.
   */
  referenceNumber: string;
  /** Wer die Rechnung bekommt: der Auftraggeber, sonst die Ladestelle. */
  billingCompany: string;
  loadingCompany: string;
  unloadingCompany: string;
  /** ISO 'YYYY-MM-DD' — Ladedatum, sonst Entladedatum; leer, wenn beides fehlt. */
  date: string;
}

type Nullable = string | number | null | undefined;

interface InvoiceResponse {
  invoice: Record<string, Nullable> | null;
  items: Record<string, Nullable>[];
}

// Im Formular ist jedes Feld ein Textfeld — null aus der Datenbank wird
// deshalb zum leeren String, nicht zu "null" im Eingabefeld.
function text(value: Nullable): string {
  return value === null || value === undefined ? '' : String(value);
}

// Ein gespeicherter Betrag ist einer, den der Chef eingetragen hat — im
// Formular mit Komma ("1395,5"), so wie er ihn tippt.
function manualAmount(value: Nullable): string | null {
  return value === null || value === undefined ? null : String(value).replace('.', ',');
}

function toInvoice(response: InvoiceResponse): Invoice | null {
  const row = response.invoice;
  if (!row) return null;

  return {
    header: {
      id: text(row.id),
      belegnummer: text(row.belegnummer),
      rechnungsdatum: text(row.rechnungsdatum),
      empfaengerName: text(row.empfaenger_name),
      empfaengerStrasse: text(row.empfaenger_strasse),
      empfaengerOrt: text(row.empfaenger_ort),
      kundennummer: text(row.kundennummer),
      uidNummer: text(row.uid_nummer),
      ustSatz: text(row.ust_satz),
      zahlungsziel: text(row.zahlungsziel),
      nettoBetrag: manualAmount(row.netto_betrag),
      ustBetrag: manualAmount(row.ust_betrag),
      endBetrag: manualAmount(row.end_betrag),
      empfaengerZusatz: text(row.empfaenger_zusatz),
      nummernzeilen: text(row.nummernzeilen),
      nummernzeilenAt: text(row.nummernzeilen_at),
      pauschalText: text(row.pauschal_text),
      dieselText: text(row.diesel_text),
    },
    items: (response.items ?? []).map((item) => ({
      id: text(item.id),
      orderId: text(item.order_id),
      external: Boolean(item.external),
      orderNr: text(item.order_nr),
      positionDatum: text(item.position_datum),
      bezeichnung: text(item.bezeichnung),
      transportnr: text(item.transportnr),
      ladestelle: text(item.ladestelle),
      ladedatum: text(item.ladedatum),
      entladestelle: text(item.entladestelle),
      entladedatum: text(item.entladedatum),
      preis: text(item.preis),
      zusatztext: text(item.zusatztext),
      dieselProzent: text(item.diesel_prozent).replace('.', ','),
      dieselBetrag: text(item.diesel_betrag).replace('.', ','),
      dieselKw: text(item.diesel_kw),
      lieferung: text(item.lieferung),
      cmrNr: text(item.cmr_nr),
      textzeile1: text(item.textzeile1),
      textzeile2: text(item.textzeile2),
      stoppText: text(item.stopp_text),
      stoppBetrag: text(item.stopp_betrag).replace('.', ','),
    })),
  };
}

/**
 * Beträge, wie sie hier getippt werden: "1395", "1.395,00", "1395.5". Ein
 * reines Number() ergäbe aus den ersten beiden NaN. Gleiche Regel wie bei
 * den Litern in tankEntryService: das Komma entscheidet — steht eines drin,
 * ist es das Dezimaltrennzeichen und Punkte sind Tausenderpunkte.
 */
export function parseAmount(input: string): number | null {
  const cleaned = input.trim().replace(/\s/g, '');
  if (!cleaned) return null;

  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

// date-Spalten vertragen keinen leeren String — leer heißt hier null.
function toDateColumn(value: string): string | null {
  return value.trim() ? value : null;
}

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Rohtexte aus supabase-js sind für den Chef im Dashboard wertlos:
 * FunctionsHttpError meldet nur "non-2xx status code" — die Begründung
 * steht im JSON-Body der Antwort. FunctionsFetchError heißt in der Praxis
 * fast immer, dass die Function noch nicht deployt ist: das Gateway
 * antwortet dann ohne CORS-Header, und der Browser verwirft die Antwort,
 * bevor supabase-js den Status überhaupt sieht.
 */
async function describeFunctionError(error: { name?: string; message?: string }): Promise<string> {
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
      'Die Edge Function "export-invoice" ist nicht erreichbar. ' +
      'Sie muss einmalig deployt werden:\n\n' +
      'supabase functions deploy export-invoice'
    );
  }

  return error.message ?? 'Rechnung konnte nicht geladen werden.';
}

/** Ruft eine JSON-Aktion der Function auf und liefert die Rechnung zurück. */
async function invokeInvoiceAction(body: Record<string, unknown>): Promise<Invoice | null> {
  const { data, error } = await supabase.functions.invoke('export-invoice', {
    method: 'POST',
    body,
  });

  if (error) {
    throw new Error(await describeFunctionError(error));
  }

  if (!data || typeof data !== 'object' || !('invoice' in data)) {
    throw new Error('Unerwartete Antwort vom Server.');
  }

  return toInvoice(data as InvoiceResponse);
}

/**
 * Die Rechnung, auf der der Auftrag steht — oder null, wenn er noch nicht
 * verrechnet ist. Angelegt wird hier bewusst nichts: ob Einzel- oder
 * Sammelrechnung, entscheidet der Chef.
 */
export async function loadInvoiceForOrder(orderId: string): Promise<Invoice | null> {
  return invokeInvoiceAction({ action: 'load', orderId });
}

/**
 * Legt eine Rechnung über die Aufträge an: einer ergibt die
 * Einzelrechnung, mehrere die Sammelrechnung. Vergibt die Belegnummer und
 * füllt alles aus den Aufträgen vor.
 */
export async function createInvoice(orderIds: string[]): Promise<Invoice> {
  const invoice = await invokeInvoiceAction({ action: 'create', orderIds });
  if (!invoice) throw new Error('Rechnung konnte nicht angelegt werden.');
  return invoice;
}

/** Nimmt weitere Ladungen auf eine bestehende Rechnung. */
export async function addInvoiceItems(invoiceId: string, orderIds: string[]): Promise<Invoice> {
  const invoice = await invokeInvoiceAction({ action: 'addItems', invoiceId, orderIds });
  if (!invoice) throw new Error('Ladungen konnten nicht hinzugefügt werden.');
  return invoice;
}

/** Nimmt eine Ladung wieder von der Rechnung — die letzte bleibt immer stehen. */
export async function removeInvoiceItem(invoiceId: string, itemId: string): Promise<Invoice> {
  const invoice = await invokeInvoiceAction({ action: 'removeItem', invoiceId, itemId });
  if (!invoice) throw new Error('Ladung konnte nicht entfernt werden.');
  return invoice;
}

const BILLABLE_COLUMNS =
  'id, order_nr, client_company, loading_company, unloading_company, loading_date, unloading_date, credit_note';

/**
 * Wer die Rechnung zu einem Auftrag bekommt: der eingetragene Auftraggeber,
 * sonst die Ladestelle — dieselbe Regel wie in der Edge Function.
 */
export function billingCompanyOf(order: { clientCompany: string; loadingCompany: string }): string {
  return order.clientCompany.trim() || order.loadingCompany;
}

/**
 * Erledigte Aufträge, die noch auf keiner Rechnung stehen — die Auswahl für
 * die Sammelrechnung. Eigene Aufträge und Fremdaufträge gemeinsam: Auch
 * beim Fremdauftrag wird die Firma verrechnet, von der er kommt (den
 * fremden Frachtführer bezahlt die Firma, der bekommt keine Rechnung).
 * Direkt aus der Datenbank, die RLS-Policies des Chefs erlauben das Lesen
 * aller drei Tabellen.
 */
export async function getBillableOrders(): Promise<BillableOrder[]> {
  return (await getUnbilledOrders()).filter((order) => !order.creditNote);
}

/**
 * Erledigte Gutschrift-Aufträge, deren Gutschrift noch nicht eingetragen ist
 * (app/chef/invoices.tsx, Reiter "Gutschrift ausstehend").
 */
export async function getPendingCreditNoteOrders(): Promise<BillableOrder[]> {
  const [orders, received] = await Promise.all([
    getUnbilledOrders(),
    fetchAll<{ order_id: string | null; external_order_id: string | null }>((from, to) =>
      supabase.from('credit_notes').select('order_id, external_order_id').order('id').range(from, to)
    ),
  ]);
  const done = new Set(received.map((row) => (row.order_id ?? row.external_order_id) as string));
  return orders.filter((order) => order.creditNote && !done.has(order.id));
}

/** Eine eingegangene Gutschrift für die Übersicht (app/chef/invoices.tsx). */
export interface ReceivedCreditNote {
  id: string;
  nummer: string;
  /** Datum der Gutschrift, ISO 'YYYY-MM-DD'. */
  datum: string;
  company: string;
  orderNr: string;
  /** Preis des Auftrags — dort landet der Betrag der Gutschrift; null = keiner. */
  amount: number | null;
  order: { id: string; external: boolean };
}

/**
 * Alle eingetragenen Gutschriften, neueste zuerst. Je Auftrag eine Zeile:
 * So speichert sie auch credit_notes.
 */
export async function getReceivedCreditNotes(): Promise<ReceivedCreditNote[]> {
  type OrderRow = {
    order_nr: string | null;
    client_company: string | null;
    loading_company: string | null;
  };
  type Row = {
    id: string;
    nummer: string | null;
    datum: string;
    order_id: string | null;
    external_order_id: string | null;
    orders: OrderRow | null;
    external_orders: (OrderRow & { customer_price: string | number | null }) | null;
  };

  const [notes, prices] = await Promise.all([
    fetchAll<Row>((from, to) =>
      supabase
        .from('credit_notes')
        .select(
          'id, nummer, datum, order_id, external_order_id, orders(order_nr, client_company, loading_company), external_orders(order_nr, client_company, loading_company, customer_price)'
        )
        .order('id')
        .range(from, to)
    ),
    fetchAll<{ order_id: string; preis: string | number }>((from, to) =>
      supabase.from('order_prices').select('order_id, preis').order('order_id').range(from, to)
    ),
  ]);
  const priceByOrder = new Map(prices.map((row) => [row.order_id, Number(row.preis)]));

  return notes
    .map((row) => {
      const external = row.external_order_id !== null;
      const order = external ? row.external_orders : row.orders;
      const orderId = (row.order_id ?? row.external_order_id) as string;
      const externalPrice = row.external_orders?.customer_price ?? null;
      return {
        id: row.id,
        nummer: row.nummer ?? '',
        datum: row.datum,
        company: billingCompanyOf({
          clientCompany: order?.client_company ?? '',
          loadingCompany: order?.loading_company ?? '',
        }),
        orderNr: order?.order_nr ?? '',
        amount: external
          ? externalPrice === null
            ? null
            : Number(externalPrice)
          : priceByOrder.get(orderId) ?? null,
        order: { id: orderId, external },
      };
    })
    .sort(
      (a, b) =>
        b.datum.localeCompare(a.datum) ||
        b.nummer.localeCompare(a.nummer, undefined, { numeric: true })
    );
}

/** Erledigt und auf keiner Rechnung — mit und ohne Gutschrift. */
async function getUnbilledOrders(): Promise<(BillableOrder & { creditNote: boolean })[]> {
  type Row = Record<'id' | 'order_nr' | 'client_company' | 'loading_company' | 'unloading_company' | 'loading_date' | 'unloading_date', string | null> & {
    credit_note: boolean | null;
    reference_number?: string | null;
    loading_number?: string | null;
  };

  const [orders, externalOrders, items] = await Promise.all([
    fetchAll<Row>((from, to) =>
      supabase.from('orders').select(`${BILLABLE_COLUMNS}, reference_number`).eq('status', 'completed').order('id').range(from, to)
    ),
    fetchAll<Row>((from, to) =>
      supabase.from('external_orders').select(`${BILLABLE_COLUMNS}, loading_number`).eq('status', 'completed').order('id').range(from, to)
    ),
    fetchAll<{ order_id: string | null; external_order_id: string | null }>((from, to) =>
      supabase.from('invoice_items').select('order_id, external_order_id').order('id').range(from, to)
    ),
  ]);

  const billed = new Set(items.map((row) => (row.order_id ?? row.external_order_id) as string));

  const toBillable = (external: boolean) => (row: Row) => ({
    id: row.id as string,
    external,
    orderNr: row.order_nr ?? '',
    // Dieselbe Angabe, in den beiden Tabellen nur verschieden benannt.
    referenceNumber: ((external ? row.loading_number : row.reference_number) ?? '').trim(),
    billingCompany: billingCompanyOf({
      clientCompany: row.client_company ?? '',
      loadingCompany: row.loading_company ?? '',
    }),
    loadingCompany: row.loading_company ?? '',
    unloadingCompany: row.unloading_company ?? '',
    date: row.loading_date ?? row.unloading_date ?? '',
    creditNote: row.credit_note === true,
  });

  // Neueste zuerst, eigene und Fremdaufträge gemischt; ohne Datum ans Ende.
  return [
    ...orders.map(toBillable(false)),
    ...externalOrders.map(toBillable(true)),
  ]
    .filter((order) => !billed.has(order.id))
    .sort((a, b) => (b.date || '0000').localeCompare(a.date || '0000'));
}

/** Eine erstellte Rechnung für die Übersicht (app/chef/invoices.tsx). */
export interface InvoiceSummary {
  id: string;
  belegnummer: string;
  /** ISO 'YYYY-MM-DD'; leer, wenn keins eingetragen ist. */
  rechnungsdatum: string;
  empfaengerName: string;
  /** Wie viele Ladungen auf der Rechnung stehen. */
  itemCount: number;
  /** Rechnungsendbetrag — eingetragen oder ausgerechnet; null ohne Preise. */
  total: number | null;
  /**
   * Bearbeitet wird eine Rechnung im Auftrag, der auf ihr steht — die
   * Übersicht öffnet den ersten. null bei einer Rechnung ohne Positionen.
   */
  firstOrder: { id: string; external: boolean } | null;
  /** Rechnung ohne Auftrag (Pönale, Material …): öffnet app/chef/free-invoice.tsx. */
  ohneAuftrag: boolean;
}

/**
 * Alle Rechnungen, neueste zuerst. Direkt aus den Tabellen — die
 * RLS-Policies des Chefs erlauben das Lesen von invoices und invoice_items.
 */
export async function getInvoiceSummaries(): Promise<InvoiceSummary[]> {
  type Row = Record<string, Nullable>;

  const [invoices, freeItems, items] = await Promise.all([
    fetchAll<Row>((from, to) =>
      supabase
        .from('invoices')
        .select('id, belegnummer, rechnungsdatum, empfaenger_name, ust_satz, netto_betrag, ust_betrag, end_betrag, ohne_auftrag')
        .order('id')
        .range(from, to)
    ),
    // Positionen der Rechnungen ohne Auftrag (20261221100000_free_invoices.sql).
    fetchAll<{ id: string; invoice_id: string; preis: Nullable; zeilen: { betrag?: Nullable }[] | null }>(
      (from, to) =>
        supabase.from('invoice_free_items').select('id, invoice_id, preis, zeilen').order('id').range(from, to)
    ),
    fetchAll<Row>((from, to) =>
      supabase
        .from('invoice_items')
        .select('invoice_id, order_id, external_order_id, preis, diesel_prozent, diesel_betrag, stopp_betrag, reihenfolge')
        .order('reihenfolge')
        .order('id')
        .range(from, to)
    ),
  ]);

  const itemsByInvoice = new Map<string, Row[]>();
  for (const item of items) {
    const list = itemsByInvoice.get(item.invoice_id as string);
    if (list) list.push(item);
    else itemsByInvoice.set(item.invoice_id as string, [item]);
  }

  const toNumber = (value: Nullable): number | null =>
    value === null || value === undefined || value === '' ? null : Number(value);

  // Je Position ohne Auftrag: Summe der Stückzeilen, sonst der Preis
  // (gleich wie freeItemTotal in freeInvoiceService.ts).
  const freePrices = new Map<string, (number | null)[]>();
  for (const item of freeItems) {
    const zeilen = item.zeilen ?? [];
    const price =
      zeilen.length > 0
        ? Math.round(zeilen.reduce((sum, line) => sum + (toNumber(line.betrag ?? null) ?? 0), 0) * 100) / 100
        : toNumber(item.preis);
    freePrices.set(item.invoice_id, [...(freePrices.get(item.invoice_id) ?? []), price]);
  }

  return invoices
    .map((row) => {
      const invoiceItems = itemsByInvoice.get(row.id as string) ?? [];
      const first = invoiceItems[0];
      const ohneAuftrag = (row.ohne_auftrag as unknown) === true;
      // Dieselbe Rechnung wie im Formular und im Export: ein eingetragener
      // Betrag gilt, sonst aus den Preisen und dem Ust-Satz.
      const totals = computeInvoiceTotals(
        ohneAuftrag
          ? freePrices.get(row.id as string) ?? []
          : invoiceItems.map((item) =>
              positionTotal(
                toNumber(item.preis),
                toNumber(item.diesel_prozent),
                toNumber(item.diesel_betrag),
                toNumber(item.stopp_betrag)
              )
            ),
        toNumber(row.ust_satz),
        {
          netto: toNumber(row.netto_betrag),
          ust: toNumber(row.ust_betrag),
          end: toNumber(row.end_betrag),
        }
      );
      return {
        id: row.id as string,
        belegnummer: text(row.belegnummer),
        rechnungsdatum: text(row.rechnungsdatum),
        empfaengerName: text(row.empfaenger_name),
        itemCount: ohneAuftrag ? (freePrices.get(row.id as string) ?? []).length : invoiceItems.length,
        total: totals.end,
        ohneAuftrag,
        firstOrder: first
          ? first.order_id
            ? { id: first.order_id as string, external: false }
            : { id: first.external_order_id as string, external: true }
          : null,
      };
    })
    .sort(
      (a, b) =>
        (b.rechnungsdatum || '0000').localeCompare(a.rechnungsdatum || '0000') ||
        b.belegnummer.localeCompare(a.belegnummer, undefined, { numeric: true })
    );
}

/**
 * Speichert die Änderungen des Chefs — Kopf und alle Positionen. Die
 * Belegnummer wird mitgeschrieben: vergeben wird sie zwar automatisch,
 * korrigieren darf er sie trotzdem — etwa wenn in der Buchhaltung schon eine
 * andere Nummer vergeben wurde.
 */
export async function saveInvoice(invoice: Invoice): Promise<void> {
  const { header, items } = invoice;

  const { error } = await supabase.rpc('save_invoice', {
    p_invoice_id: header.id,
    p_header: {
      belegnummer: header.belegnummer.trim(),
      rechnungsdatum: toDateColumn(header.rechnungsdatum),
      empfaenger_name: header.empfaengerName.trim(),
      empfaenger_strasse: header.empfaengerStrasse.trim(),
      empfaenger_ort: header.empfaengerOrt.trim(),
      kundennummer: header.kundennummer.trim(),
      uid_nummer: header.uidNummer.trim(),
      ust_satz: parseAmount(header.ustSatz),
      zahlungsziel: header.zahlungsziel.trim(),
      // Ein leer gelassener Betrag heißt wieder: ausrechnen.
      netto_betrag: header.nettoBetrag === null ? null : parseAmount(header.nettoBetrag),
      ust_betrag: header.ustBetrag === null ? null : parseAmount(header.ustBetrag),
      end_betrag: header.endBetrag === null ? null : parseAmount(header.endBetrag),
      empfaenger_zusatz: header.empfaengerZusatz.trim(),
      // Zeilenumbrüche bleiben: jede Zeile wird eine eigene auf der Rechnung.
      nummernzeilen: header.nummernzeilen.trim(),
      nummernzeilen_at: header.nummernzeilenAt.trim(),
      pauschal_text: header.pauschalText.trim(),
      diesel_text: header.dieselText.trim(),
    },
    p_items: items.map((item) => ({
      id: item.id,
      position_datum: toDateColumn(item.positionDatum),
      bezeichnung: item.bezeichnung.trim(),
      transportnr: item.transportnr.trim(),
      ladestelle: item.ladestelle.trim(),
      ladedatum: toDateColumn(item.ladedatum),
      entladestelle: item.entladestelle.trim(),
      entladedatum: toDateColumn(item.entladedatum),
      preis: parseAmount(item.preis),
      zusatztext: item.zusatztext.trim(),
      diesel_prozent: item.dieselProzent.trim() ? parseAmount(item.dieselProzent) : null,
      diesel_betrag: item.dieselBetrag.trim() ? parseAmount(item.dieselBetrag) : null,
      diesel_kw: item.dieselKw.trim(),
      lieferung: item.lieferung.trim(),
      cmr_nr: item.cmrNr.trim(),
      textzeile1: item.textzeile1.trim(),
      textzeile2: item.textzeile2.trim(),
      stopp_text: item.stoppText.trim(),
      stopp_betrag: item.stoppBetrag.trim() ? parseAmount(item.stoppBetrag) : null,
    })),
  });

  if (error) {
    // components/InvoiceForm.tsx übersetzt diese Kennung.
    throw new Error(error.code === '23505' ? 'INVOICE_NUMBER_TAKEN' : error.message);
  }
}

/**
 * Speichert die Rechnung als Excel-Datei: in Edge und Chrome in den
 * Rechnungsordner dieses Laptops, Unterordner des Jahres aus der
 * Belegnummer ("Rechnungen/2027/RN 05_2027.xlsx"), sonst als Download
 * (lib/folderSave.ts).
 *
 * Nur für Web: das Chef-Dashboard läuft im Browser (Vercel). Nativ gäbe es
 * keinen Ort, an den ein Browser-Download gehen könnte, deshalb hier ein
 * klarer Hinweis statt eines Buttons, der nichts tut.
 */
export async function saveInvoiceXlsx(invoice: {
  header: Pick<InvoiceHeader, 'id' | 'belegnummer'>;
}): Promise<SavedFile> {
  if (Platform.OS !== 'web') {
    throw new Error(
      'Die Rechnung steht im Web-Dashboard zur Verfügung. Bitte dort herunterladen.'
    );
  }

  // Einzel- wie Sammelrechnung heißen nach der Belegnummer, wie es die Firma
  // ablegt: "810/2026" wird zu "RN 810_2026.xlsx", "05/2026" zu
  // "RN 05_2026.xlsx" (ein Schrägstrich ist im Dateinamen nicht erlaubt).
  const belegnummer = invoice.header.belegnummer;
  const fileName = `RN ${belegnummer.replace(/\//g, '_')}.xlsx`;
  const year = /\/(\d{4})$/.exec(belegnummer.trim())?.[1] ?? String(new Date().getFullYear());

  return saveFileToFolder({
    key: INVOICE_FOLDER_KEY,
    fileName,
    subfolder: year,
    produce: () => fetchInvoiceXlsx(invoice.header.id),
  });
}

async function fetchInvoiceXlsx(invoiceId: string): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke('export-invoice', {
    method: 'POST',
    body: { action: 'export', invoiceId },
  });

  if (error) {
    throw new Error(await describeFunctionError(error));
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
 * Ids aller verrechneten Aufträge, eigene und fremde gemischt: auf einer
 * Rechnung (invoice_items) oder mit eingetragener Gutschrift (credit_notes).
 * Für das Abzeichen "Verrechnet" in der Auftragsliste.
 */
export async function getBilledOrderIds(): Promise<Set<string>> {
  type Row = { order_id: string | null; external_order_id: string | null };
  const [items, creditNotes] = await Promise.all([
    fetchAll<Row>((from, to) =>
      supabase.from('invoice_items').select('order_id, external_order_id').order('id').range(from, to)
    ),
    fetchAll<Row>((from, to) =>
      supabase.from('credit_notes').select('order_id, external_order_id').order('id').range(from, to)
    ),
  ]);
  return new Set(
    [...items, ...creditNotes]
      .map((row) => row.order_id ?? row.external_order_id)
      .filter((id): id is string => Boolean(id))
  );
}
