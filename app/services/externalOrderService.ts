import { parseAmount } from '@/app/services/invoiceService';
import { deleteOrderWithDocuments } from '@/app/services/orderDeletionService';
import { cleanStops, type ExtraStop, parseStops } from '@/lib/extraStops';
import { fetchAll } from '@/lib/fetchAll';
import { formatAmount } from '@/lib/invoiceTotals';
import { supabase } from '@/lib/supabase';

/**
 * Orders dispatched to external/subcontracted carriers ("fremde LKW"),
 * as opposed to the plain `orderService` orders which go to the company's
 * own fleet/drivers. Each of these renders into a formal "Transportauftrag"
 * PDF — see lib/transportauftragPdf.ts.
 *
 * Persisted in Supabase (table: external_orders, see
 * supabase/migrations/20260907140000_create_external_orders.sql) so a boss
 * can come back and edit one after creating it.
 */
export interface ExternalOrder {
  id: string;
  orderNr: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;

  recipientCompany: string;
  recipientContact: string;
  /** Vollständige Anschrift des Empfängers, mehrzeilig auf dem Transportauftrag unter der Firma. */
  recipientAddress: string;

  loadingDate: string;
  /** Letzter Ladetag bei einem Zeitraum; leer = nur loadingDate (20261207100000_order_date_ranges.sql). */
  loadingDateUntil: string;
  loadingTimeFrom: string;
  loadingTimeUntil: string;
  loadingCompany: string;
  loadingAddress: string;
  loadingNumber: string;
  cargoDescription: string;
  loadingMeters: string;

  unloadingDate: string;
  /** Letzter Entladetag bei einem Zeitraum; leer = nur unloadingDate. */
  unloadingDateUntil: string;
  unloadingTimeFrom: string;
  unloadingTimeUntil: string;
  unloadingCompany: string;
  unloadingAddress: string;

  /** Weitere Ladestellen nach der ersten (lib/extraStops.ts); meist leer. */
  extraLoadingStops: ExtraStop[];
  /** Weitere Entladestellen nach der ersten; meist leer. */
  extraUnloadingStops: ExtraStop[];

  freightRate: string;
  deadlineSurcharge: string;
  paymentTerms: string;

  vehicleType: string;
  notes: string;

  licensePlate?: string;
  driverName?: string;

  /**
   * Auftraggeber — bekommt die Rechnung. Leer = die Ladestelle ist der
   * Auftraggeber. Nicht zu verwechseln mit recipientCompany, dem fremden
   * Frachtführer. Steht auf keinem PDF und nicht in der App des fremden
   * Fahrers (siehe 20261005150000_add_client_to_orders.sql).
   */
  clientCompany: string;
  /** Anschrift des Auftraggebers, aus der Firmenliste mitgenommen; leer, wenn getippt. */
  clientAddress: string;
  /**
   * true = der Kunde schickt eine Gutschrift statt einer Rechnung
   * (20261201120000_credit_notes.sql). Dann verlangt die App keine Rechnung.
   */
  creditNote: boolean;

  /**
   * 'pending' bis zum Abschluss, dann 'completed' — wie bei den eigenen
   * Aufträgen (Spalte aus 20260915130000_external_driver_access.sql).
   * Abschließen kann ihn der fremde Fahrer in seiner App oder der Chef
   * (markExternalOrderCompleted). Erst dann lässt er sich verrechnen.
   */
  status: string;
  completedAt: string | null;
  /**
   * Was der Kunde zahlt, im Format "1.395,00"; leer = noch nicht eingetragen.
   * Nicht zu verwechseln mit freightRate, dem Preis für den Frachtführer. Steht
   * auf keinem PDF und nicht in der App des fremden Fahrers.
   */
  customerPrice: string;
  /** Zugang des fremden Fahrers; null = noch niemandem zugewiesen. */
  assignedExternalUserId: string | null;
  /**
   * Bestätigung des Transportauftrags
   * (20261119190000_external_order_confirmation.sql). null = noch nicht
   * bestätigt. Setzen nur die Datenbankfunktionen, nie das Formular.
   */
  confirmedAt: string | null;
  /** 'app' = der Frächter in seiner App, 'boss' = vom Chef eingetragen (Telefon/Mail). */
  confirmedVia: 'app' | 'boss' | null;
  /** Gesetzt, wenn der Frächter zurückgetreten ist und noch niemand Neues zugewiesen wurde. */
  withdrawnAt: string | null;
  /** Name des Zugangs, der zurückgetreten ist. */
  withdrawnByLabel: string;
  /**
   * Wann der Chef eingetragen hat, dass der CMR per E-Mail kam, statt über
   * die App (20261210130000_cmr_by_email.sql); null = nicht per E-Mail.
   * Setzt nur der Chef, unabhängig vom Formular (setExternalOrderCmrByEmail).
   */
  cmrByEmailAt: string | null;
  /**
   * Haken des Chefs: Werden Europaletten getauscht? Dann trägt der Fahrer
   * die Anzahl ein (20261210140000_pallet_exchange.sql).
   */
  palletExchange: boolean;
  /**
   * Getauschte Europaletten: 0 = keine getauscht, null = noch nicht
   * eingetragen. Gesetzt nur über set_order_pallets / set_external_order_pallets,
   * nie über das Formular.
   */
  palletsExchanged: number | null;
}

/**
 * Unter welcher Kachel des Chefs ein Fremdauftrag steht. Die Spalte status
 * kennt nur 'pending' und 'completed' — "zugewiesen" ergibt sich daraus, dass
 * ein fremder Fahrer eingetragen ist.
 */
export function externalOrderTileStatus(order: ExternalOrder): 'pending' | 'assigned' | 'completed' {
  if (order.status === 'completed') return 'completed';
  return order.assignedExternalUserId ? 'assigned' : 'pending';
}

// orderNr: Leer lassen heißt, die Datenbank vergibt die nächste Nummer der
// Fremdaufträge (external_order_nr_seq, getrennt von den eigenen seit
// 20261207120000_separate_order_numbers.sql) erst beim Zuweisen eines
// Zugangs bzw. spätestens beim Erledigen
// (20261210150000_order_nr_on_assign.sql). Bis dahin ist orderNr ''. Eine
// eingetippte Nummer gilt sofort.
// Status und Abschluss gehören nicht ins Formular — die setzt das Erledigen.
export type ExternalOrderFields = Omit<
  ExternalOrder,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'status'
  | 'completedAt'
  | 'assignedExternalUserId'
  | 'confirmedAt'
  | 'confirmedVia'
  | 'withdrawnAt'
  | 'withdrawnByLabel'
  | 'cmrByEmailAt'
  | 'palletsExchanged'
>;

// external_orders.loading_date/unloading_date are real `date` columns —
// an empty string isn't a valid date, so store that as null instead.
function toDateColumn(value: string): string | null {
  return value.trim() ? value : null;
}

function fromDateColumn(value: string | null): string {
  return value ?? '';
}

// "bis" gleich "von" ist ein einzelner Tag. Entwürfe von vor dem Zeitraum
// kennen das Feld nicht, deshalb ?? ''.
function toUntilColumn(from: string, until: string | undefined): string | null {
  const value = (until ?? '').trim();
  return value && value !== from.trim() ? value : null;
}

/** Auch für externalDriverAccessService.assignOrder. */
export function rowToExternalOrder(row: any): ExternalOrder {
  return {
    id: row.id,
    // Leer, solange noch kein Zugang zugewiesen ist.
    orderNr: row.order_nr ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by ?? '',
    recipientCompany: row.recipient_company,
    recipientContact: row.recipient_contact,
    recipientAddress: row.recipient_address ?? '',
    loadingDate: fromDateColumn(row.loading_date),
    loadingDateUntil: fromDateColumn(row.loading_date_until ?? null),
    loadingTimeFrom: row.loading_time_from,
    loadingTimeUntil: row.loading_time_until,
    loadingCompany: row.loading_company,
    loadingAddress: row.loading_address,
    loadingNumber: row.loading_number,
    cargoDescription: row.cargo_description,
    loadingMeters: row.loading_meters,
    unloadingDate: fromDateColumn(row.unloading_date),
    unloadingDateUntil: fromDateColumn(row.unloading_date_until ?? null),
    unloadingTimeFrom: row.unloading_time_from,
    unloadingTimeUntil: row.unloading_time_until,
    unloadingCompany: row.unloading_company,
    unloadingAddress: row.unloading_address,
    extraLoadingStops: parseStops(row.extra_loading_stops),
    extraUnloadingStops: parseStops(row.extra_unloading_stops),
    freightRate: row.freight_rate,
    deadlineSurcharge: row.deadline_surcharge,
    paymentTerms: row.payment_terms,
    vehicleType: row.vehicle_type,
    notes: row.notes,
    licensePlate: row.license_plate ?? '',
    driverName: row.driver_name ?? '',
    clientCompany: row.client_company ?? '',
    clientAddress: row.client_address ?? '',
    creditNote: row.credit_note === true,
    status: row.status ?? 'pending',
    completedAt: row.completed_at ?? null,
    customerPrice: row.customer_price == null ? '' : formatAmount(Number(row.customer_price)),
    assignedExternalUserId: row.assigned_external_user_id ?? null,
    confirmedAt: row.confirmed_at ?? null,
    confirmedVia: row.confirmed_via ?? null,
    withdrawnAt: row.withdrawn_at ?? null,
    withdrawnByLabel: row.withdrawn_by_label ?? '',
    cmrByEmailAt: row.cmr_by_email_at ?? null,
    palletExchange: row.pallet_exchange === true,
    palletsExchanged: row.pallets_exchanged ?? null,
  };
}

// Leaves order_nr out of the row entirely when blank: Beim Anlegen bleibt
// sie leer, bis ein Zugang zugewiesen wird, beim Ändern bleibt die
// vorhandene stehen statt mit einem leeren Text überschrieben zu werden.
function fieldsToRow(data: ExternalOrderFields): Record<string, unknown> {
  const row: Record<string, unknown> = {
    recipient_company: data.recipientCompany,
    recipient_contact: data.recipientContact,
    recipient_address: data.recipientAddress,
    loading_date: toDateColumn(data.loadingDate),
    loading_date_until: toUntilColumn(data.loadingDate, data.loadingDateUntil),
    loading_time_from: data.loadingTimeFrom,
    loading_time_until: data.loadingTimeUntil,
    loading_company: data.loadingCompany,
    loading_address: data.loadingAddress,
    loading_number: data.loadingNumber,
    cargo_description: data.cargoDescription,
    loading_meters: data.loadingMeters,
    unloading_date: toDateColumn(data.unloadingDate),
    unloading_date_until: toUntilColumn(data.unloadingDate, data.unloadingDateUntil),
    unloading_time_from: data.unloadingTimeFrom,
    unloading_time_until: data.unloadingTimeUntil,
    unloading_company: data.unloadingCompany,
    unloading_address: data.unloadingAddress,
    extra_loading_stops: cleanStops(data.extraLoadingStops),
    extra_unloading_stops: cleanStops(data.extraUnloadingStops),
    freight_rate: data.freightRate,
    deadline_surcharge: data.deadlineSurcharge,
    payment_terms: data.paymentTerms,
    vehicle_type: data.vehicleType,
    notes: data.notes,
    license_plate: data.licensePlate || null,
    driver_name: data.driverName || null,
    client_company: data.clientCompany.trim(),
    // Ohne Auftraggeber auch keine Anschrift — sonst bliebe eine alte stehen.
    client_address: data.clientCompany.trim() ? data.clientAddress.trim() : '',
    credit_note: data.creditNote,
    customer_price: parseAmount(data.customerPrice),
    pallet_exchange: data.palletExchange,
  };
  // Ohne Tauschpaletten auch keine Anzahl (wie in orderService.fieldsToRow).
  if (!data.palletExchange) row.pallets_exchanged = null;

  if (data.orderNr.trim()) {
    row.order_nr = data.orderNr.trim();
  }

  return row;
}

// Postgres' unique_violation code — thrown when a manually typed order
// number collides with one that already exists.
const UNIQUE_VIOLATION = '23505';

function toFriendlyError(error: { code?: string; message: string }): Error {
  if (error.code === UNIQUE_VIOLATION) {
    return new Error('Diese Auftragsnummer ist bereits vergeben. Bitte eine andere wählen.');
  }
  if (error.message.includes('ORDER_NR_CANCELLED')) {
    return new Error('Diese Auftragsnummer ist storniert und wird nicht mehr vergeben. Bitte eine andere wählen.');
  }
  return new Error(error.message);
}

export async function getAllExternalOrders(): Promise<ExternalOrder[]> {
  const rows = await fetchAll<unknown>((from, to) =>
    supabase
      .from('external_orders')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
  );

  return rows.map(rowToExternalOrder);
}

export async function getExternalOrderById(id: string): Promise<ExternalOrder | undefined> {
  const { data, error } = await supabase
    .from('external_orders')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data ? rowToExternalOrder(data) : undefined;
}

export async function addExternalOrder(data: ExternalOrderFields): Promise<ExternalOrder> {
  const { data: row, error } = await supabase
    .from('external_orders')
    .insert(fieldsToRow(data))
    .select('*')
    .single();

  if (error) throw toFriendlyError(error);
  return rowToExternalOrder(row);
}

/**
 * Der Chef schließt einen Fremdauftrag selbst ab — für Frachtführer ohne
 * Zugang zur App, die ihn sonst nie erledigen könnten. Danach lässt er sich
 * verrechnen. Die Policy "Boss can edit external orders" erlaubt das.
 *
 * Nur, solange er noch offen ist: ein schon erledigter behält seinen
 * ursprünglichen Abschlusszeitpunkt.
 */
export async function markExternalOrderCompleted(id: string): Promise<ExternalOrder> {
  const now = new Date().toISOString();
  const { data: row, error } = await supabase
    .from('external_orders')
    .update({ status: 'completed', completed_at: now, updated_at: now })
    .eq('id', id)
    .neq('status', 'completed')
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (row) return rowToExternalOrder(row);

  // Schon erledigt (etwa vom fremden Fahrer gerade eben) — den aktuellen Stand zurückgeben.
  const current = await getExternalOrderById(id);
  if (!current) throw new Error('Fremdauftrag nicht gefunden.');
  return current;
}

/**
 * Getauschte Europaletten eintragen (0 = keine) — für Chef und fremden
 * Fahrer dieselbe Funktion; wer was darf, prüft die Datenbank.
 */
export async function setExternalOrderPallets(id: string, count: number): Promise<void> {
  const { error } = await supabase.rpc('set_external_order_pallets', {
    order_id: id,
    p_count: count,
  });
  if (error) throw new Error(error.message);
}

/** Vermerk "CMR per E-Mail erhalten" eintragen (jetzt) oder zurücknehmen. */
export async function setExternalOrderCmrByEmail(
  id: string,
  received: boolean
): Promise<ExternalOrder> {
  const now = new Date().toISOString();
  const { data: row, error } = await supabase
    .from('external_orders')
    .update({ cmr_by_email_at: received ? now : null, updated_at: now })
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  // Verweigert RLS das Update, kommt kein Fehler, nur keine Zeile zurück.
  if (!row) throw new Error('Fremdauftrag nicht gefunden.');
  return rowToExternalOrder(row);
}

export async function updateExternalOrder(
  id: string,
  data: ExternalOrderFields
): Promise<ExternalOrder> {
  const { data: row, error } = await supabase
    .from('external_orders')
    .update({ ...fieldsToRow(data), updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single();

  if (error) throw toFriendlyError(error);
  return rowToExternalOrder(row);
}

/**
 * Vergibt die Nummer schon vor dem Zuweisen — nur für "Neuen Zugang anlegen":
 * Das Anlegen über die Edge Function dauert zu lange, als dass der Browser
 * danach noch den Ordner-Dialog für das PDF zeigt. Hat der Auftrag schon
 * eine Nummer, bleibt sie (20261210150000_order_nr_on_assign.sql).
 */
export async function reserveExternalOrderNr(id: string): Promise<string> {
  const { data, error } = await supabase.rpc('reserve_external_order_nr', { p_order_id: id });
  if (error) throw new Error(error.message);
  return String(data);
}

export async function deleteExternalOrder(id: string): Promise<void> {
  await deleteOrderWithDocuments(id, true);
}

/**
 * Trägt ein, dass der Frächter telefonisch oder per Mail bestätigt hat —
 * für Frächter ohne App-Zugang. Gibt den neuen Stand zurück.
 */
export async function bossConfirmExternalOrder(id: string): Promise<ExternalOrder> {
  const { error } = await supabase.rpc('boss_confirm_external_order', { order_id: id });
  if (error) throw new Error(error.message);
  const updated = await getExternalOrderById(id);
  if (!updated) throw new Error('Auftrag nicht gefunden');
  return updated;
}

/** Nimmt eine vom Chef eingetragene Bestätigung zurück (etwa nach einem Fehlklick). */
export async function bossResetExternalOrderConfirmation(id: string): Promise<ExternalOrder> {
  const { error } = await supabase.rpc('boss_reset_external_order_confirmation', { order_id: id });
  if (error) throw new Error(error.message);
  const updated = await getExternalOrderById(id);
  if (!updated) throw new Error('Auftrag nicht gefunden');
  return updated;
}

export interface WithdrawnExternalOrder {
  id: string;
  orderNr: string;
  recipientCompany: string;
  withdrawnAt: string;
  withdrawnByLabel: string;
}

/**
 * Fremdaufträge, von denen der Frächter zurückgetreten ist und die noch
 * niemand Neues hat — für die Erinnerungen des Chefs. Sobald er neu
 * zuweist, löscht die Datenbank den Vermerk, und die Erinnerung ist weg.
 */
export async function getWithdrawnExternalOrders(): Promise<WithdrawnExternalOrder[]> {
  const { data, error } = await supabase
    .from('external_orders')
    .select('id, order_nr, recipient_company, withdrawn_at, withdrawn_by_label')
    .not('withdrawn_at', 'is', null)
    .is('assigned_external_user_id', null)
    .neq('status', 'completed')
    .order('withdrawn_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: row.id,
    orderNr: row.order_nr,
    recipientCompany: row.recipient_company ?? '',
    withdrawnAt: row.withdrawn_at,
    withdrawnByLabel: row.withdrawn_by_label ?? '',
  }));
}
