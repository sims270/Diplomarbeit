import { deleteOrderWithDocuments } from '@/app/services/orderDeletionService';
import { cleanStops, type ExtraStop, parseStops } from '@/lib/extraStops';
import { fetchAll } from '@/lib/fetchAll';
import { compareOrderNr } from '@/lib/orderNr';
import { supabase } from '@/lib/supabase';

/**
 * "Eigene Aufträge" — internal transport jobs assigned to the company's own
 * drivers, as opposed to `externalOrderService`'s orders which go to
 * subcontracted carriers. Same Transportauftrag-style PDF layout (see
 * lib/ownOrderPdf.ts), just without the recipient-company/legal-terms
 * pages that only apply once a job leaves the company.
 *
 * Persisted in Supabase (table: orders, see
 * supabase/migrations/20260907150000_create_orders.sql).
 */
export type CargoType = 'komplett' | 'beilader';

export interface Order {
  id: string;
  orderNr: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;

  assignedTo: string | null;
  status: string;
  // Gesetzt, sobald der Fahrer den Auftrag als erledigt markiert hat.
  completedAt: string | null;

  /**
   * Komplettladung oder Beilader — der Chef legt das beim Auftrag fest.
   * Daran hängt, ob der Fahrer beim Erledigen Kilometer eintragen muss:
   * Bei einer Komplettladung sind sie Pflicht, beim Beilader lassen sie
   * sich dieser Ladung gar nicht zuordnen und werden nicht abgefragt.
   */
  cargoType: CargoType;
  /** Anfahrt zur Ladestelle. Nur bei Komplettladung, aus den Kilometerständen errechnet. */
  emptyKm: number | null;
  /** Ladestelle bis Entladestelle. Nur bei Komplettladung, aus den Kilometerständen errechnet. */
  freightKm: number | null;
  /** Kilometerstände des LKW — nur bei Komplettladung, vom Fahrer erfasst. */
  startOdometer: number | null;
  loadingOdometer: number | null;
  unloadingOdometer: number | null;
  /** Kennzeichen des LKW, beim Erledigen festgehalten; vorher leer. */
  licensePlate: string;

  loadingDate: string;
  /** Letzter Ladetag bei einem Zeitraum; leer = nur loadingDate (20261207100000_order_date_ranges.sql). */
  loadingDateUntil: string;
  loadingTimeFrom: string;
  loadingTimeUntil: string;
  loadingCompany: string;
  loadingAddress: string;
  /** Was geladen wird (20261119200000_add_cargo_description_to_orders.sql). */
  cargoDescription: string;
  /**
   * Lademeter, z. B. "13,6 Ldm". Im Formular durch die Referenznummer
   * ersetzt; bleibt für Altaufträge erhalten und wird beim Speichern
   * unverändert zurückgeschrieben.
   */
  loadingMeters: string;
  /** Referenznummer (20261120100000_add_reference_number_to_orders.sql). */
  referenceNumber: string;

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

  /**
   * Auftraggeber — bekommt die Rechnung. Leer = die Ladestelle ist der
   * Auftraggeber. Nur für die Rechnung: steht auf keinem PDF und nicht in
   * der Fahreransicht (siehe 20261005150000_add_client_to_orders.sql).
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

// orderNr: Leer lassen heißt, die Datenbank vergibt die nächste Nummer der
// eigenen Aufträge (order_nr_seq) erst beim Zuweisen eines Fahrers bzw.
// spätestens beim Erledigen (20261210150000_order_nr_on_assign.sql). Bis
// dahin ist orderNr ''. Fremdaufträge zählen seit
// 20261207120000_separate_order_numbers.sql getrennt, dieselbe Nummer kann
// also in beiden Listen vorkommen. Eine eingetippte Nummer gilt sofort.
// Kilometer und Kilometerstände sind hier bewusst nicht dabei: Die trägt
// der Fahrer beim Erledigen ein, nicht der Chef beim Anlegen — geschrieben
// werden sie ausschließlich über complete_order.
export type OrderFields = Omit<
  Order,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'assignedTo'
  | 'status'
  | 'completedAt'
  | 'emptyKm'
  | 'freightKm'
  | 'startOdometer'
  | 'loadingOdometer'
  | 'unloadingOdometer'
  | 'licensePlate'
  | 'palletsExchanged'
>;

// orders.loading_date/unloading_date are real `date` columns — an empty
// string isn't a valid date, so store that as null instead.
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

function rowToOrder(row: any): Order {
  return {
    id: row.id,
    // Leer, solange noch kein Fahrer zugewiesen ist.
    orderNr: row.order_nr ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by ?? '',
    assignedTo: row.assigned_to,
    status: row.status,
    completedAt: row.completed_at ?? null,
    cargoType: (row.cargo_type as CargoType | null) ?? 'komplett',
    emptyKm: row.empty_km ?? null,
    freightKm: row.freight_km ?? null,
    startOdometer: row.start_odometer ?? null,
    loadingOdometer: row.loading_odometer ?? null,
    unloadingOdometer: row.unloading_odometer ?? null,
    licensePlate: row.license_plate ?? '',
    loadingDate: fromDateColumn(row.loading_date),
    loadingDateUntil: fromDateColumn(row.loading_date_until ?? null),
    loadingTimeFrom: row.loading_time_from,
    loadingTimeUntil: row.loading_time_until,
    loadingCompany: row.loading_company,
    loadingAddress: row.loading_address,
    cargoDescription: row.cargo_description ?? '',
    loadingMeters: row.loading_meters,
    referenceNumber: row.reference_number ?? '',
    unloadingDate: fromDateColumn(row.unloading_date),
    unloadingDateUntil: fromDateColumn(row.unloading_date_until ?? null),
    unloadingTimeFrom: row.unloading_time_from,
    unloadingTimeUntil: row.unloading_time_until,
    unloadingCompany: row.unloading_company,
    unloadingAddress: row.unloading_address,
    extraLoadingStops: parseStops(row.extra_loading_stops),
    extraUnloadingStops: parseStops(row.extra_unloading_stops),
    clientCompany: row.client_company ?? '',
    clientAddress: row.client_address ?? '',
    creditNote: row.credit_note === true,
    palletExchange: row.pallet_exchange === true,
    palletsExchanged: row.pallets_exchanged ?? null,
  };
}

// Leaves order_nr out of the row entirely when blank: Beim Anlegen bleibt
// sie leer, bis ein Fahrer zugewiesen wird, beim Ändern bleibt die
// vorhandene stehen statt mit einem leeren Text überschrieben zu werden.
function fieldsToRow(data: OrderFields): Record<string, unknown> {
  const row: Record<string, unknown> = {
    cargo_type: data.cargoType,
    loading_date: toDateColumn(data.loadingDate),
    loading_date_until: toUntilColumn(data.loadingDate, data.loadingDateUntil),
    loading_time_from: data.loadingTimeFrom,
    loading_time_until: data.loadingTimeUntil,
    loading_company: data.loadingCompany,
    loading_address: data.loadingAddress,
    cargo_description: data.cargoDescription,
    loading_meters: data.loadingMeters,
    reference_number: data.referenceNumber.trim(),
    unloading_date: toDateColumn(data.unloadingDate),
    unloading_date_until: toUntilColumn(data.unloadingDate, data.unloadingDateUntil),
    unloading_time_from: data.unloadingTimeFrom,
    unloading_time_until: data.unloadingTimeUntil,
    unloading_company: data.unloadingCompany,
    unloading_address: data.unloadingAddress,
    extra_loading_stops: cleanStops(data.extraLoadingStops),
    extra_unloading_stops: cleanStops(data.extraUnloadingStops),
    client_company: data.clientCompany.trim(),
    // Ohne Auftraggeber auch keine Anschrift — sonst bliebe eine alte stehen.
    client_address: data.clientCompany.trim() ? data.clientAddress.trim() : '',
    credit_note: data.creditNote,
    pallet_exchange: data.palletExchange,
  };
  // Ohne Tauschpaletten auch keine Anzahl — sonst stünde nach erneutem
  // Anhaken eine alte Zahl da, und die Rechnung bekäme sie.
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
    return new Error('Diese Transportnummer ist bereits vergeben. Bitte eine andere wählen.');
  }
  if (error.message.includes('ORDER_NR_CANCELLED')) {
    return new Error('Diese Transportnummer ist storniert und wird nicht mehr vergeben. Bitte eine andere wählen.');
  }
  return new Error(error.message);
}

export async function getAllOrders(): Promise<Order[]> {
  const rows = await fetchAll<unknown>((from, to) =>
    supabase
      .from('orders')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
  );

  return rows.map(rowToOrder);
}

export async function getOrderById(id: string): Promise<Order | undefined> {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data ? rowToOrder(data) : undefined;
}

export async function getOrdersByDriver(driverId: string): Promise<Order[]> {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .eq('assigned_to', driverId)
    .order('loading_date', { ascending: true });

  if (error) throw new Error(error.message);
  return data.map(rowToOrder).sort(compareByDate);
}

/**
 * Der Fahrer arbeitet seine Aufträge nach Datum ab, nicht nach Nummer: Der
 * 1.12. steht vor dem 12.12., auch wenn der eine niedrigere Nummer hat.
 * Datum ist das Ladedatum, sonst das Entladedatum (wie im Dashboard); am
 * selben Tag entscheidet die Uhrzeit, dann die Nummer. Ohne Datum ans Ende.
 */
function compareByDate(a: Order, b: Order): number {
  const dateA = a.loadingDate || a.unloadingDate;
  const dateB = b.loadingDate || b.unloadingDate;
  if (!dateA !== !dateB) return dateA ? -1 : 1;
  const timeA = (a.loadingDate ? a.loadingTimeFrom : a.unloadingTimeFrom) || '99';
  const timeB = (b.loadingDate ? b.loadingTimeFrom : b.unloadingTimeFrom) || '99';
  return (
    dateA.localeCompare(dateB) ||
    timeA.localeCompare(timeB) ||
    compareOrderNr(String(a.orderNr), String(b.orderNr))
  );
}

export async function addOrder(data: OrderFields): Promise<Order> {
  const { data: row, error } = await supabase
    .from('orders')
    .insert({ ...fieldsToRow(data), status: 'pending' })
    .select('*')
    .single();

  if (error) throw toFriendlyError(error);
  return rowToOrder(row);
}

export async function updateOrder(id: string, data: OrderFields): Promise<Order> {
  const { data: row, error } = await supabase
    .from('orders')
    .update({ ...fieldsToRow(data), updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single();

  if (error) throw toFriendlyError(error);
  return rowToOrder(row);
}

/**
 * In welcher Dashboard-Kachel ein eigener Auftrag zählt. "Unterwegs" gilt als
 * zugewiesen, sonst stünde er in keiner Kachel. Stornierte in keiner (null).
 * Gegenstück für Fremdaufträge: externalOrderTileStatus.
 */
export function ownOrderTileStatus(order: Order): 'pending' | 'assigned' | 'completed' | null {
  switch (order.status) {
    case 'pending':
      return 'pending';
    case 'assigned':
    case 'in_progress':
      return 'assigned';
    case 'completed':
      return 'completed';
    default:
      return null;
  }
}

export async function deleteOrder(id: string): Promise<void> {
  await deleteOrderWithDocuments(id, false);
}

/**
 * Gibt den Auftrag zurück: Beim ersten Zuweisen vergibt die Datenbank die
 * Transportnummer (20261210150000_order_nr_on_assign.sql), und mit ihr
 * entsteht gleich danach das PDF.
 */
export async function assignOrderToDriver(orderId: string, driverId: string): Promise<Order> {
  const { data, error } = await supabase
    .from('orders')
    .update({ assigned_to: driverId, status: 'assigned', updated_at: new Date().toISOString() })
    .eq('id', orderId)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  // Verweigert RLS das Update, kommt kein Fehler, nur keine Zeile zurück.
  if (!data) throw new Error('Auftrag konnte nicht zugewiesen werden.');
  return rowToOrder(data);
}

// Der einzige Schreibzugriff, den ein Fahrer auf orders hat. Läuft über
// die RPC-Funktion complete_order (siehe
// supabase/migrations/20260908110000_driver_complete_order.sql), die den
// Status setzt und dabei selbst prüft, dass der Auftrag dem angemeldeten
// Fahrer gehört — die orders-Policies erlauben Fahrern kein UPDATE.
// Die Kilometerstände gehen hier mit durch: Bei einer Komplettladung
// besteht die Funktion selbst darauf und errechnet daraus Leer- und
// Frachtkilometer (siehe 20260930110000), beim Beilader verwirft sie sie.
export type OdometerReadings = {
  startOdometer: number | null;
  loadingOdometer: number | null;
  unloadingOdometer: number | null;
};

export async function completeOrder(
  orderId: string,
  odometer: OdometerReadings = {
    startOdometer: null,
    loadingOdometer: null,
    unloadingOdometer: null,
  }
): Promise<Order> {
  const { data, error } = await supabase.rpc('complete_order', {
    order_id: orderId,
    start_odometer: odometer.startOdometer,
    loading_odometer: odometer.loadingOdometer,
    unloading_odometer: odometer.unloadingOdometer,
  });

  if (error) throw new Error(error.message);
  return rowToOrder(data);
}

/**
 * Getauschte Europaletten eintragen (0 = keine). Der Fahrer bei seinem
 * offenen Auftrag, der Chef jederzeit. Fehler als feste Kennung
 * (PALLETS_INVALID, PALLETS_NOT_ALLOWED).
 */
export async function setOrderPallets(orderId: string, count: number): Promise<Order> {
  const { data, error } = await supabase.rpc('set_order_pallets', {
    order_id: orderId,
    p_count: count,
  });

  if (error) throw new Error(error.message);
  return rowToOrder(data);
}

// Zwischenstand der Kilometerstände eines offenen Auftrags, damit sie beim
// Verlassen der Seite nicht verloren gehen (20261126100000). Fehlende
// Stände als null; abgeschlossen wird weiter mit completeOrder.
export async function saveOrderOdometer(orderId: string, odometer: OdometerReadings): Promise<Order> {
  const { data, error } = await supabase.rpc('save_order_odometer', {
    order_id: orderId,
    start_odometer: odometer.startOdometer,
    loading_odometer: odometer.loadingOdometer,
    unloading_odometer: odometer.unloadingOdometer,
  });

  if (error) throw new Error(error.message);
  return rowToOrder(data);
}

// Abladestand des letzten erledigten Auftrags mit dem LKW des angemeldeten
// Fahrers — oder null, wenn es noch keinen gibt.
export async function getSuggestedStartOdometer(): Promise<number | null> {
  const { data, error } = await supabase.rpc('get_suggested_start_odometer');
  if (error) throw new Error(error.message);
  return typeof data === 'number' ? data : null;
}

export async function getOrderStats(): Promise<{
  total: number;
  pending: number;
  assigned: number;
  inProgress: number;
  completed: number;
}> {
  const orders = await getAllOrders();
  return {
    total: orders.length,
    pending: orders.filter((o) => o.status === 'pending').length,
    assigned: orders.filter((o) => o.status === 'assigned').length,
    inProgress: orders.filter((o) => o.status === 'in_progress').length,
    completed: orders.filter((o) => o.status === 'completed').length,
  };
}
