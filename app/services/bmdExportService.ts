import {
  type BmdBuildResult,
  type BmdInvoice,
  type BmdRevenueAccounts,
  bmdPlateKey,
  buildBmdRows,
  encodeAnsi,
  toBmdCsv,
} from '@/lib/bmdExport';
import { fetchAll } from '@/lib/fetchAll';
import { saveFileToFolder, type SavedFile } from '@/lib/folderSave';
import { computeInvoiceTotals, positionTotal } from '@/lib/invoiceTotals';
import { supabase } from '@/lib/supabase';
import { Platform } from 'react-native';

/**
 * BMD-Export der Ausgangsrechnungen: Daten laden, Datei bauen
 * (lib/bmdExport.ts), Exporte bestätigen oder verwerfen.
 * Tabellen und Funktionen: supabase/migrations/20261230120000_bmd_export.sql.
 *
 * Herunterladen legt nur einen offenen Export an. Erst decideExport(id, true)
 * markiert die Rechnungen als gebucht — so geht keine Buchung verloren, wenn
 * eine Datei nie in BMD eingespielt wird.
 */

/** Ordner auf dem Laptop für die BMD-Dateien (lib/folderSave.ts). */
const BMD_FOLDER_KEY = 'bmd-csv';

export type BmdExportStatus = 'offen' | 'eingespielt' | 'verworfen' | 'zurueckgenommen';

export interface BmdExport {
  id: string;
  createdAt: string;
  invoiceCount: number;
  status: BmdExportStatus;
}

export interface BmdPlateAccount {
  /** bmdPlateKey; '' = allgemein. */
  key: string;
  /** Wie in der LKW-Verwaltung; leer beim allgemeinen Konto. */
  label: string;
  inland: string;
  eu: string;
}

export interface BmdOverview {
  /** Was in die nächste Datei käme, und was nicht (mit Grund). */
  result: BmdBuildResult;
  /** Heruntergeladen, aber noch nicht beantwortet, ob eingespielt. */
  pending: BmdExport | null;
  exports: BmdExport[];
  startDatum: string;
  accounts: BmdPlateAccount[];
}

/** Erwartete Fehler der Datenbankfunktionen — die Oberfläche übersetzt sie. */
export const BMD_ERROR_CODES = [
  'BMD_EXPORT_PENDING',
  'BMD_EXPORT_EMPTY',
  'BMD_ALREADY_BOOKED',
  'BMD_EXPORT_NOT_OPEN',
  'BMD_EXPORT_NOT_CONFIRMED',
] as const;

export type BmdErrorCode = (typeof BMD_ERROR_CODES)[number];

export class BmdError extends Error {
  constructor(public code: BmdErrorCode | null, message: string) {
    super(message);
  }
}

function rpcError(error: { message: string }): BmdError {
  const code = BMD_ERROR_CODES.find((c) => error.message.includes(c)) ?? null;
  return new BmdError(code, error.message);
}

type Nullable = string | number | null | undefined;
const toNumber = (value: Nullable): number | null =>
  value === null || value === undefined || value === '' ? null : Number(value);

interface InvoiceRow {
  id: string;
  belegnummer: string | null;
  rechnungsdatum: string | null;
  empfaenger_name: string | null;
  kundennummer: string | null;
  uid_nummer: string | null;
  ust_satz: Nullable;
  zahlungsziel: string | null;
  gegenverrechnung: boolean | null;
  netto_betrag: Nullable;
  ust_betrag: Nullable;
  end_betrag: Nullable;
}

interface ItemRow {
  invoice_id: string;
  order_id: string | null;
  external_order_id: string | null;
  preis: Nullable;
  diesel_prozent: Nullable;
  diesel_betrag: Nullable;
  stopp_betrag: Nullable;
  orders: { license_plate: string | null } | null;
}

async function loadInvoices(startDatum: string): Promise<BmdInvoice[]> {
  const [invoices, items] = await Promise.all([
    fetchAll<InvoiceRow>((from, to) => {
      let query = supabase
        .from('invoices')
        .select(
          'id, belegnummer, rechnungsdatum, empfaenger_name, kundennummer, uid_nummer, ust_satz, ' +
            'zahlungsziel, gegenverrechnung, netto_betrag, ust_betrag, end_betrag'
        )
        .eq('ohne_auftrag', false)
        .is('bmd_booked_at', null);
      if (startDatum) query = query.gte('rechnungsdatum', startDatum);
      return query.order('id').range(from, to);
    }),
    fetchAll<ItemRow>((from, to) =>
      supabase
        .from('invoice_items')
        .select(
          'invoice_id, order_id, external_order_id, preis, diesel_prozent, diesel_betrag, stopp_betrag, ' +
            'orders(license_plate)'
        )
        .order('id')
        .range(from, to)
    ),
  ]);

  const itemsByInvoice = new Map<string, ItemRow[]>();
  for (const item of items) {
    itemsByInvoice.set(item.invoice_id, [...(itemsByInvoice.get(item.invoice_id) ?? []), item]);
  }

  return invoices
    .map((row): BmdInvoice => {
      const rows = itemsByInvoice.get(row.id) ?? [];
      const totals = rows.map((item) =>
        positionTotal(
          toNumber(item.preis),
          toNumber(item.diesel_prozent),
          toNumber(item.diesel_betrag),
          toNumber(item.stopp_betrag)
        )
      );
      // Dieselbe Rechnung wie auf der Rechnung selbst: eingetragene Beträge gelten.
      const { netto, ust, end } = computeInvoiceTotals(totals, toNumber(row.ust_satz), {
        netto: toNumber(row.netto_betrag),
        ust: toNumber(row.ust_betrag),
        end: toNumber(row.end_betrag),
      });
      return {
        id: row.id,
        belegnummer: row.belegnummer ?? '',
        rechnungsdatum: row.rechnungsdatum ?? '',
        empfaengerName: row.empfaenger_name ?? '',
        kundennummer: row.kundennummer ?? '',
        uidNummer: row.uid_nummer ?? '',
        ustSatz: toNumber(row.ust_satz),
        zahlungsziel: row.zahlungsziel ?? '',
        gegenverrechnung: row.gegenverrechnung === true,
        netto,
        ust,
        end,
        items: rows.map((item, index) => ({
          total: totals[index],
          plate: item.orders?.license_plate ?? null,
          external: item.order_id === null,
        })),
      };
    })
    .sort((a, b) => a.belegnummer.localeCompare(b.belegnummer, 'de', { numeric: true }));
}

async function loadAccounts(): Promise<BmdPlateAccount[]> {
  const [accountsResult, platesResult] = await Promise.all([
    supabase.from('bmd_erloeskonten').select('plate_key, inland, eu'),
    supabase
      .from('license_plates')
      .select('name, retired_at')
      .order('created_at', { ascending: true }),
  ]);
  if (accountsResult.error) throw new Error(accountsResult.error.message);
  if (platesResult.error) throw new Error(platesResult.error.message);

  const stored = new Map(
    (accountsResult.data ?? []).map((row) => [row.plate_key as string, row])
  );
  const account = (key: string, label: string): BmdPlateAccount => ({
    key,
    label,
    inland: (stored.get(key)?.inland as string | undefined) ?? '',
    eu: (stored.get(key)?.eu as string | undefined) ?? '',
  });

  // Alle aktiven LKW, auch ohne Konto — sonst sähe der Chef nicht, wo eins fehlt.
  const plates = ((platesResult.data ?? []) as { name: string; retired_at: string | null }[])
    .filter((plate) => !plate.retired_at);
  const seen = new Set<string>();
  const list = [account('', '')];
  for (const plate of plates) {
    const key = bmdPlateKey(plate.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(account(key, plate.name));
  }
  return list;
}

function toExport(row: {
  id: string;
  created_at: string;
  invoice_ids: string[] | null;
  status: string;
}): BmdExport {
  return {
    id: row.id,
    createdAt: row.created_at,
    invoiceCount: row.invoice_ids?.length ?? 0,
    status: row.status as BmdExportStatus,
  };
}

export async function getBmdOverview(): Promise<BmdOverview> {
  const [settingsResult, exportsResult, accounts] = await Promise.all([
    supabase.from('bmd_settings').select('start_datum').eq('id', 1).maybeSingle(),
    supabase
      .from('bmd_exports')
      .select('id, created_at, invoice_ids, status')
      .order('created_at', { ascending: false })
      .limit(30),
    loadAccounts(),
  ]);
  if (settingsResult.error) throw new Error(settingsResult.error.message);
  if (exportsResult.error) throw new Error(exportsResult.error.message);

  const startDatum = (settingsResult.data?.start_datum as string | null) ?? '';
  const invoices = await loadInvoices(startDatum);

  const accountMap: BmdRevenueAccounts = new Map(
    accounts.map((a) => [a.key, { inland: a.inland, eu: a.eu }])
  );
  const exports = (exportsResult.data ?? []).map(toExport);

  return {
    result: buildBmdRows(invoices, accountMap),
    pending: exports.find((e) => e.status === 'offen') ?? null,
    exports,
    startDatum,
    accounts,
  };
}

export async function saveStartDatum(startDatum: string): Promise<void> {
  const { data, error } = await supabase
    .from('bmd_settings')
    .update({ start_datum: startDatum || null, updated_at: new Date().toISOString() })
    .eq('id', 1)
    .select('id');
  if (error) throw new Error(error.message);
  // RLS verwirft ohne Fehler — dann wurde nichts gespeichert.
  if (!data || data.length === 0) throw new Error('Nicht gespeichert.');
}

export async function saveAccounts(accounts: BmdPlateAccount[]): Promise<void> {
  const { data, error } = await supabase
    .from('bmd_erloeskonten')
    .upsert(
      accounts.map((a) => ({
        plate_key: a.key,
        inland: a.inland.trim(),
        eu: a.eu.trim(),
        updated_at: new Date().toISOString(),
      })),
      { onConflict: 'plate_key' }
    )
    .select('plate_key');
  if (error) throw new Error(error.message);
  if (!data || data.length !== accounts.length) throw new Error('Nicht gespeichert.');
}

/**
 * Datei für BMD bauen und speichern. Muss direkt aus dem Klick heraus
 * aufgerufen werden (Ordner-Dialog, lib/folderSave.ts). Der Export wird erst
 * angelegt, wenn feststeht, wohin die Datei geht.
 */
export async function downloadBmdFile(
  result: BmdBuildResult
): Promise<{ saved: SavedFile; exportId: string }> {
  if (Platform.OS !== 'web') {
    throw new Error('Der BMD-Export steht im Web-Dashboard zur Verfügung.');
  }
  const ids = result.included.map(({ invoice }) => invoice.id);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const fileName =
    `BMD_Ausgangsrechnungen_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}.csv`;

  let exportId = '';
  const saved = await saveFileToFolder({
    key: BMD_FOLDER_KEY,
    fileName,
    subfolder: String(now.getFullYear()),
    produce: async () => {
      const { data, error } = await supabase.rpc('create_bmd_export', { p_invoice_ids: ids });
      if (error) throw rpcError(error);
      exportId = data as string;
      // Als ArrayBuffer kopiert: Blob erwartet einen eigenen Puffer.
      const bytes = encodeAnsi(toBmdCsv(result));
      return new Blob([bytes.slice().buffer], { type: 'text/csv;charset=windows-1252' });
    },
  });
  return { saved, exportId };
}

export async function decideExport(exportId: string, imported: boolean): Promise<void> {
  const { error } = await supabase.rpc('decide_bmd_export', {
    p_export_id: exportId,
    p_imported: imported,
  });
  if (error) throw rpcError(error);
}

export async function undoExport(exportId: string): Promise<void> {
  const { error } = await supabase.rpc('undo_bmd_export', { p_export_id: exportId });
  if (error) throw rpcError(error);
}
