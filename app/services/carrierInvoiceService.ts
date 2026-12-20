import { toStorageName, toUploadBody } from '@/app/services/orderDocumentService';
import type { useTranslation } from '@/hooks/use-translation';
import { fetchAll } from '@/lib/fetchAll';
import type { PickedFile } from '@/lib/filePickerShared';
import { parseGermanAmount } from '@/lib/germanAmount';
import { supabase } from '@/lib/supabase';

/**
 * Rechnungen der fremden Frächter: hochladen (Frächter in der App, Chef bei
 * Rechnungen per E-Mail), prüfen, freigeben, bezahlen.
 *
 * Regeln und Rechte stehen in
 * supabase/migrations/20261220130000_carrier_invoices.sql. Nicht zu
 * verwechseln mit invoiceService, das sind die Rechnungen an unsere Kunden.
 */
const BUCKET = 'carrier-invoices';

export type CarrierInvoiceStatus = 'submitted' | 'approved' | 'rejected' | 'paid';

/** Ein Auftrag, der auf einer Frächter-Rechnung stehen kann oder steht. */
export interface CarrierOrder {
  id: string;
  orderNr: string;
  loadingDate: string;
  unloadingDate: string;
  loadingCompany: string;
  unloadingCompany: string;
  /** Frachtsatz plus Terminzuschlag; null = kein oder kein lesbarer Satz. */
  agreed: number | null;
  /** CMR hochgeladen oder vom Chef als "per E-Mail erhalten" vermerkt. */
  hasDocuments: boolean;
}

/** Derselbe Auftrag auf der Chef-Seite, dort nach Frächter gruppiert. */
export interface BossCarrierOrder extends CarrierOrder {
  carrier: string;
}

export interface MyCarrierInvoice {
  id: string;
  uploadedAt: string;
  status: CarrierInvoiceStatus;
  rejectionReason: string;
  orderNrs: string[];
}

export interface CarrierInvoice {
  id: string;
  carrier: string;
  uploadedAt: string;
  filePath: string;
  status: CarrierInvoiceStatus;
  rejectionReason: string;
  paidAt: string;
  orders: CarrierOrder[];
}

const ERROR_KEYS = {
  CARRIER_NO_ACCESS: 'errorNoAccess',
  CARRIER_NO_ORDERS: 'errorNoOrders',
  CARRIER_FILE_MISSING: 'errorUpload',
  CARRIER_ORDER_NOT_ALLOWED: 'errorOrderNotAllowed',
  CARRIER_ORDER_ALREADY_INVOICED: 'errorOrderInvoiced',
  CARRIER_INVOICE_STATUS: 'errorStatus',
  CARRIER_REASON_MISSING: 'errorReasonMissing',
  UPLOAD_FAILED: 'errorUpload',
} as const;

type Translate = ReturnType<typeof useTranslation>['t'];

/** Verständlicher Text zu den Kennungen der Datenbank, nie die rohe Meldung. */
export function carrierInvoiceErrorText(error: unknown, t: Translate): string {
  const message = error instanceof Error ? error.message : '';
  const code = (Object.keys(ERROR_KEYS) as (keyof typeof ERROR_KEYS)[]).find((key) =>
    message.includes(key)
  );
  return t('carrierInvoices', code ? ERROR_KEYS[code] : 'errorGeneric');
}

/** Vereinbarter Betrag. Ein leerer Frachtsatz ist "unbekannt", nicht 0 Euro. */
function agreedAmount(freightRate: string | null, surcharge: string | null): number | null {
  const rate = parseGermanAmount(freightRate);
  const extra = parseGermanAmount(surcharge);
  if (!rate || extra === null) return null;
  return Math.round((rate + extra) * 100) / 100;
}

/** Summe der vereinbarten Beträge; null, sobald einer fehlt. */
export function sumAgreed(orders: CarrierOrder[]): number | null {
  let sum = 0;
  for (const order of orders) {
    if (order.agreed === null) return null;
    sum += order.agreed;
  }
  return Math.round(sum * 100) / 100;
}

const ORDER_COLUMNS =
  'id, order_nr, loading_date, unloading_date, loading_company, unloading_company, freight_rate, deadline_surcharge, cmr, cmr_by_email_at, recipient_company';

function rowToOrder(row: any): CarrierOrder {
  return {
    id: row.id,
    orderNr: row.order_nr ?? '',
    loadingDate: row.loading_date ?? '',
    unloadingDate: row.unloading_date ?? '',
    loadingCompany: row.loading_company ?? '',
    unloadingCompany: row.unloading_company ?? '',
    agreed: agreedAmount(row.freight_rate, row.deadline_surcharge),
    // Der Frächter bekommt nur has_documents, der Chef liest die Spalten.
    hasDocuments: row.has_documents ?? ((row.cmr?.length ?? 0) > 0 || !!row.cmr_by_email_at),
  };
}

// --- Frächter ----------------------------------------------------------------

export async function getMyOpenCarrierOrders(): Promise<CarrierOrder[]> {
  const { data, error } = await supabase.rpc('get_my_open_carrier_orders');
  if (error) throw new Error(error.message);
  return ((data ?? []) as any[]).map(rowToOrder);
}

export async function getMyCarrierInvoices(): Promise<MyCarrierInvoice[]> {
  const { data, error } = await supabase.rpc('get_my_carrier_invoices');
  if (error) throw new Error(error.message);
  return ((data ?? []) as any[]).map((row) => ({
    id: row.id,
    uploadedAt: row.created_at,
    status: row.status,
    rejectionReason: row.rejection_reason ?? '',
    orderNrs: row.order_nrs ?? [],
  }));
}

// --- Beide -------------------------------------------------------------------

/** uploader bestimmt den Ordner; die Datenbank prüft, dass er zur Rolle passt. */
export async function createCarrierInvoice(
  file: PickedFile,
  orderIds: string[],
  uploader: 'carrier' | 'boss'
): Promise<void> {
  let folder = 'boss';
  if (uploader === 'carrier') {
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw new Error('CARRIER_NO_ACCESS');
    folder = data.session.user.id;
  }
  const path = `${folder}/${Date.now()}-${toStorageName(file.name)}`;

  const { error: uploadError } = await supabase.storage
    .from(BUCKET)
    .upload(path, await toUploadBody(file), {
      contentType: 'application/pdf',
      upsert: false,
    });
  if (uploadError) throw new Error('UPLOAD_FAILED');

  const { error } = await supabase.rpc('create_carrier_invoice', {
    p_file_path: path,
    p_order_ids: orderIds,
  });
  if (error) {
    // Ohne Rechnung wäre die Datei unauffindbar. Ging die Rechnung doch durch
    // (nur die Antwort kam nicht an), verhindert die Policy das Löschen.
    await supabase.storage.from(BUCKET).remove([path]);
    throw new Error(error.message);
  }
}

// --- Chef --------------------------------------------------------------------

export interface CarrierInvoiceOverview {
  invoices: CarrierInvoice[];
  /** Erledigte Fremdaufträge ohne gültige Rechnung. */
  missing: BossCarrierOrder[];
  /** Vom Chef abgehakt: Es kommt keine Rechnung mehr über die App. */
  notNeeded: BossCarrierOrder[];
}

export async function getCarrierInvoiceOverview(): Promise<CarrierInvoiceOverview> {
  const [invoiceRows, orderRows] = await Promise.all([
    fetchAll<any>((from, to) =>
      supabase
        .from('carrier_invoices')
        .select(`*, carrier_invoice_orders(active, external_orders(${ORDER_COLUMNS}))`)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    fetchAll<any>((from, to) =>
      supabase
        .from('external_orders')
        .select(`${ORDER_COLUMNS}, carrier_invoice_not_needed`)
        .eq('status', 'completed')
        .order('unloading_date', { ascending: true })
        .order('id')
        .range(from, to)
    ),
  ]);

  const invoiced = new Set<string>();
  const invoices = invoiceRows.map((row): CarrierInvoice => {
    const links = ((row.carrier_invoice_orders ?? []) as any[]).filter(
      (link) => link.external_orders
    );
    for (const link of links) {
      if (link.active) invoiced.add(link.external_orders.id);
    }
    return {
      id: row.id,
      carrier: row.carrier_label ?? '',
      uploadedAt: row.created_at,
      filePath: row.file_path,
      status: row.status,
      rejectionReason: row.rejection_reason ?? '',
      paidAt: row.paid_at ?? '',
      orders: links
        .map((link) => rowToOrder(link.external_orders))
        .sort((a, b) => a.orderNr.localeCompare(b.orderNr, undefined, { numeric: true })),
    };
  });

  const missing: BossCarrierOrder[] = [];
  const notNeeded: BossCarrierOrder[] = [];
  for (const row of orderRows) {
    if (invoiced.has(row.id)) continue;
    const order = { ...rowToOrder(row), carrier: (row.recipient_company ?? '').trim() };
    (row.carrier_invoice_not_needed ? notNeeded : missing).push(order);
  }
  return { invoices, missing, notNeeded };
}

/** Für die Zahl am Dashboard-Knopf. */
export async function countCarrierInvoicesToReview(): Promise<number> {
  const { count, error } = await supabase
    .from('carrier_invoices')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'submitted');
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function setCarrierInvoiceStatus(
  invoiceId: string,
  status: CarrierInvoiceStatus,
  reason = ''
): Promise<void> {
  const { error } = await supabase.rpc('set_carrier_invoice_status', {
    p_invoice_id: invoiceId,
    p_status: status,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}

/** "Keine Rechnung mehr erwartet" setzen oder zurücknehmen. */
export async function setCarrierInvoiceNotNeeded(
  orderIds: string[],
  value: boolean
): Promise<void> {
  // In Paketen: Die ids stehen in der URL, und die hat eine Höchstlänge.
  for (let start = 0; start < orderIds.length; start += 100) {
    const ids = orderIds.slice(start, start + 100);
    const { data, error } = await supabase
      .from('external_orders')
      .update({ carrier_invoice_not_needed: value })
      .in('id', ids)
      .select('id');
    if (error) throw new Error(error.message);
    // RLS lehnt still ab: ohne Fehler, aber auch ohne Zeilen.
    if ((data ?? []).length !== ids.length) throw new Error('NOT_UPDATED');
  }
}

/** Fünf Minuten gültig, lädt die Datei herunter (wie getOrderDocumentDownloadUrl). */
export async function getCarrierInvoiceFileUrl(invoice: CarrierInvoice): Promise<string> {
  const fileName = (invoice.filePath.split('/').pop() ?? '').replace(/^\d+-/, '');
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(invoice.filePath, 300, { download: fileName || true });
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
