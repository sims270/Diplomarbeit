import { companyKey } from '@/app/services/companyDirectory';
import { formatCompanyAddress, type AddressRow } from '@/app/services/companyAddress';
import { parseAmount } from '@/app/services/invoiceService';
import { fetchAll } from '@/lib/fetchAll';
import { computeInvoiceTotals, type InvoiceTotals } from '@/lib/invoiceTotals';
import { supabase } from '@/lib/supabase';

/**
 * Rechnungen ohne Auftrag: Pönalen, Terminzuschläge, Mehrkosten,
 * Inkassogebühren, Material. Meist an einen Frächter und zur
 * Gegenverrechnung mit seiner Rechnung ("bitte nicht einzahlen").
 *
 * Sie stehen in invoices (gleiche Nummernreihe wie alle Rechnungen), ihre
 * Positionen in invoice_free_items. Angelegt und gespeichert wird über die
 * Datenbankfunktionen create_free_invoice und save_free_invoice, die
 * Excel-Datei kommt wie bei allen Rechnungen aus der Edge Function
 * export-invoice. Tabellen: supabase/migrations/20261221100000_free_invoices.sql
 */

/** Stückzeile: "12 Stk. Antirutschmatten à € 2,50 = € 30,00". Alles als Text, wie getippt. */
export interface FreeLine {
  menge: string;
  text: string;
  einzelpreis: string;
  /** Leer = Menge mal Einzelpreis. */
  betrag: string;
}

export interface FreeItem {
  /** Nur in der App, für React-Keys; die Datenbank schreibt die Positionen jedes Mal neu. */
  key: string;
  positionDatum: string;
  /** Fette Zeilen. */
  titel: string;
  /** Zeilen darunter; "Ladestelle: …" steht im Excel in zwei Spalten. */
  details: string;
  pauschalText: string;
  /** Betrag ohne Stückzeilen. */
  preis: string;
  zeilen: FreeLine[];
}

export interface FreeInvoice {
  /** Leer = noch nicht gespeichert, dann gibt es auch noch keine Nummer. */
  id: string;
  belegnummer: string;
  rechnungsdatum: string;
  empfaengerName: string;
  empfaengerZusatz: string;
  empfaengerStrasse: string;
  empfaengerOrt: string;
  kundennummer: string;
  uidNummer: string;
  ustSatz: string;
  zahlungsziel: string;
  gegenverrechnung: boolean;
  schlusstext: string;
  items: FreeItem[];
}

let keyCounter = 0;
export function newItemKey(): string {
  keyCounter += 1;
  return `item-${Date.now()}-${keyCounter}`;
}

export function emptyFreeLine(): FreeLine {
  return { menge: '', text: '', einzelpreis: '', betrag: '' };
}

export function emptyFreeItem(datum: string): FreeItem {
  return {
    key: newItemKey(),
    positionDatum: datum,
    titel: '',
    details: '',
    pauschalText: 'pauschal',
    preis: '',
    zeilen: [],
  };
}

const roundCents = (value: number) => Math.round(value * 100) / 100;

/** Betrag einer Stückzeile: eingetragen, sonst Menge mal Einzelpreis. */
export function freeLineTotal(line: FreeLine): number | null {
  const betrag = parseAmount(line.betrag);
  if (betrag !== null) return betrag;
  const menge = parseAmount(line.menge);
  const einzel = parseAmount(line.einzelpreis);
  return menge !== null && einzel !== null ? roundCents(menge * einzel) : null;
}

/**
 * Betrag einer Position: Summe der Stückzeilen, ohne Stückzeilen der Preis.
 * Gleiche Rechnung wie freeItemTotal in der Edge Function export-invoice.
 */
export function freeItemTotal(item: FreeItem): number | null {
  if (item.zeilen.length === 0) return parseAmount(item.preis);
  return roundCents(item.zeilen.reduce((sum, line) => sum + (freeLineTotal(line) ?? 0), 0));
}

export function freeInvoiceTotals(invoice: FreeInvoice): InvoiceTotals {
  return computeInvoiceTotals(invoice.items.map(freeItemTotal), parseAmount(invoice.ustSatz), {
    netto: null,
    ust: null,
    end: null,
  });
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const amountText = (value: unknown) => text(value).replace('.', ',');

export async function loadFreeInvoice(id: string): Promise<FreeInvoice | null> {
  const [head, items] = await Promise.all([
    supabase.from('invoices').select('*').eq('id', id).eq('ohne_auftrag', true).maybeSingle(),
    supabase
      .from('invoice_free_items')
      .select('*')
      .eq('invoice_id', id)
      .order('reihenfolge')
      .order('id'),
  ]);
  if (head.error) throw new Error(head.error.message);
  if (items.error) throw new Error(items.error.message);
  const row = head.data;
  if (!row) return null;

  return {
    id: row.id,
    belegnummer: text(row.belegnummer),
    rechnungsdatum: text(row.rechnungsdatum),
    empfaengerName: text(row.empfaenger_name),
    empfaengerZusatz: text(row.empfaenger_zusatz),
    empfaengerStrasse: text(row.empfaenger_strasse),
    empfaengerOrt: text(row.empfaenger_ort),
    kundennummer: text(row.kundennummer),
    uidNummer: text(row.uid_nummer),
    // "20.00" aus numeric → "20", damit die Auswahl 20 % / 0 % passt.
    ustSatz: row.ust_satz === null ? '' : String(Number(row.ust_satz)).replace('.', ','),
    zahlungsziel: text(row.zahlungsziel),
    gegenverrechnung: row.gegenverrechnung === true,
    schlusstext: text(row.schlusstext),
    items: (items.data ?? []).map((item) => ({
      key: newItemKey(),
      positionDatum: text(item.position_datum),
      titel: text(item.titel),
      details: text(item.details),
      pauschalText: text(item.pauschal_text),
      preis: amountText(item.preis),
      zeilen: ((item.zeilen ?? []) as Record<string, unknown>[]).map((line) => ({
        menge: amountText(line.menge),
        text: text(line.text),
        einzelpreis: amountText(line.einzelpreis),
        betrag: amountText(line.betrag),
      })),
    })),
  };
}

function headerPayload(invoice: FreeInvoice) {
  return {
    rechnungsdatum: invoice.rechnungsdatum.trim() || null,
    empfaenger_name: invoice.empfaengerName.trim(),
    empfaenger_zusatz: invoice.empfaengerZusatz.trim(),
    empfaenger_strasse: invoice.empfaengerStrasse.trim(),
    empfaenger_ort: invoice.empfaengerOrt.trim(),
    kundennummer: invoice.kundennummer.trim(),
    uid_nummer: invoice.uidNummer.trim(),
    ust_satz: parseAmount(invoice.ustSatz),
    zahlungsziel: invoice.zahlungsziel.trim(),
    gegenverrechnung: invoice.gegenverrechnung,
    schlusstext: invoice.schlusstext.trim(),
  };
}

// Der Betrag jeder Stückzeile wird ausgerechnet mitgeschickt: Der Export
// soll dieselbe Zahl drucken, die der Chef im Formular gesehen hat.
function itemsPayload(invoice: FreeInvoice) {
  return invoice.items.map((item) => ({
    position_datum: item.positionDatum.trim() || null,
    titel: item.titel.trim(),
    details: item.details.trim(),
    pauschal_text: item.pauschalText.trim() || 'pauschal',
    preis: item.zeilen.length === 0 ? parseAmount(item.preis) : null,
    zeilen: item.zeilen.map((line) => ({
      menge: parseAmount(line.menge),
      text: line.text.trim(),
      einzelpreis: parseAmount(line.einzelpreis),
      betrag: freeLineTotal(line),
    })),
  }));
}

/**
 * Fehler als feste Kennung; die Seite übersetzt sie
 * (app/chef/free-invoice.tsx).
 */
function toError(error: { code?: string; message: string }): Error {
  if (error.code === '23505') return new Error('INVOICE_NUMBER_TAKEN');
  for (const code of ['FREE_INVOICE_NO_ITEMS', 'FREE_INVOICE_NO_DATE', 'FREE_INVOICE_NO_NUMBER', 'FREE_INVOICE_NOT_FOUND']) {
    if (error.message.includes(code)) return new Error(code);
  }
  return new Error('FREE_INVOICE_SAVE_FAILED');
}

/** Legt die Rechnung an (vergibt die Belegnummer) oder speichert sie; liefert die id. */
export async function saveFreeInvoice(invoice: FreeInvoice): Promise<string> {
  if (!invoice.id) {
    const { data, error } = await supabase.rpc('create_free_invoice', {
      p_header: headerPayload(invoice),
      p_items: itemsPayload(invoice),
    });
    if (error) throw toError(error);
    return data as string;
  }
  const { error } = await supabase.rpc('save_free_invoice', {
    p_invoice_id: invoice.id,
    p_belegnummer: invoice.belegnummer,
    p_header: headerPayload(invoice),
    p_items: itemsPayload(invoice),
  });
  if (error) throw toError(error);
  return invoice.id;
}

/** Empfänger aus den Stammdaten: Frächter und Kunden. */
export interface FreeInvoiceRecipient {
  /** Text in der Auswahlliste; bei gleichem Namen mit Anschrift. */
  label: string;
  name: string;
  strasse: string;
  ort: string;
  uidNummer: string;
  kundennummer: string;
}

/**
 * select('*'), damit eine Spalte, die es in einem Projekt nicht gibt
 * (uid_nummer haben die Frächter nicht), die Liste nicht leer macht. Fehler
 * nur ins Log: Der Empfänger lässt sich immer auch eintippen.
 */
export async function getFreeInvoiceRecipients(): Promise<FreeInvoiceRecipient[]> {
  const [carriers, sites] = await Promise.all([
    supabase.from('carrier_companies').select('*').order('name'),
    supabase.from('site_companies').select('*').order('name'),
  ]);
  if (carriers.error) console.warn('[freeInvoiceService] carriers:', carriers.error.message);
  if (sites.error) console.warn('[freeInvoiceService] sites:', sites.error.message);

  const all = [...(carriers.data ?? []), ...(sites.data ?? [])].map((row) => {
    const address = formatCompanyAddress(row as AddressRow);
    const comma = address.lastIndexOf(',');
    return {
      name: text(row.name).trim(),
      address,
      strasse: comma === -1 ? '' : address.slice(0, comma).trim(),
      ort: comma === -1 ? address : address.slice(comma + 1).trim(),
      uidNummer: text(row.uid_nummer).trim(),
      kundennummer: text(row.bmd_kto_nr).trim(),
    };
  });

  const seen = new Set<string>();
  const unique = all.filter((r) => {
    const key = `${companyKey(r.name)}|${companyKey(r.address)}`;
    if (!r.name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const nameCount = new Map<string, number>();
  for (const r of unique) nameCount.set(companyKey(r.name), (nameCount.get(companyKey(r.name)) ?? 0) + 1);

  return unique
    .map(({ address, ...r }) => ({
      ...r,
      label: (nameCount.get(companyKey(r.name)) ?? 0) > 1 && address ? `${r.name} (${address})` : r.name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Fremdauftrag, auf den sich die Rechnung bezieht (füllt Nr., Datum, Lade-/Entladestelle). */
export interface FreeInvoiceOrder {
  id: string;
  label: string;
  orderNr: string;
  /** ISO; Datum des Transportauftrags. */
  datum: string;
  ladestelle: string;
  entladestelle: string;
  recipient: string;
}

function placeText(company: unknown, address: unknown): string {
  const comma = text(address).lastIndexOf(',');
  const town = comma === -1 ? text(address).trim() : text(address).slice(comma + 1).trim();
  return [text(company).trim(), town].filter(Boolean).join(', ');
}

export async function getFreeInvoiceOrders(): Promise<FreeInvoiceOrder[]> {
  const rows = await fetchAll<Record<string, unknown>>((from, to) =>
    supabase
      .from('external_orders')
      .select('id, order_nr, created_at, recipient_company, loading_company, loading_address, unloading_company, unloading_address')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
  );
  return rows
    .filter((row) => text(row.order_nr))
    .map((row) => {
      const ladestelle = placeText(row.loading_company, row.loading_address);
      const entladestelle = placeText(row.unloading_company, row.unloading_address);
      return {
        id: text(row.id),
        orderNr: text(row.order_nr),
        datum: text(row.created_at).slice(0, 10),
        ladestelle,
        entladestelle,
        recipient: text(row.recipient_company).trim(),
        label: `Nr. ${text(row.order_nr)} · ${text(row.recipient_company).trim() || '—'} · ${text(row.loading_company).trim() || '—'} → ${text(row.unloading_company).trim() || '—'}`,
      };
    });
}
