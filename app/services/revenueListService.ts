import { fetchAll } from '@/lib/fetchAll';
import { supabase } from '@/lib/supabase';
import type { CargoType } from './orderService';

/**
 * Die Umsatzliste des Chefs: je LKW jede erledigte Fahrt mit Datum,
 * Kilometern, Preis und Richtung, die Beilader-Beträge gelb daneben.
 *
 * Fast alles steht schon woanders — Kilometer am Auftrag (vom Fahrer),
 * Preis in der Rechnung (vom Chef). Neu ist nur die Richtung ("hin", "her",
 * "FR - DE"), die der Chef hier nachträgt, und das Kennzeichen, das beim
 * Erledigen am Auftrag festgehalten wird.
 * Siehe supabase/migrations/20260914120000_add_revenue_list.sql.
 */
export interface RevenueTrip {
  orderId: string;
  orderNr: string;
  cargoType: CargoType;
  /** ISO 'YYYY-MM-DD' — Ladedatum, sonst Entladedatum; leer, wenn beides fehlt. */
  date: string;
  licensePlate: string | null;
  freightKm: number | null;
  emptyKm: number | null;
  /**
   * Aus der Rechnung, sonst der Preis am Auftrag (order_prices) — wie im
   * Wochenumsatz (export-weekly-revenue). null, wenn beides fehlt.
   */
  price: number | null;
  /** Der Kunde schickt eine Gutschrift statt einer Rechnung. */
  creditNote: boolean;
  direction: string;
}

/** Vorschläge unter dem Richtungsfeld — die häufigsten Einträge der bisherigen Liste. */
export const DIRECTION_SUGGESTIONS = ['hin', 'her', 'hin - her'];

interface RevenueOrderRow {
  id: string;
  order_nr: string;
  cargo_type: string | null;
  loading_date: string | null;
  unloading_date: string | null;
  license_plate: string | null;
  empty_km: number | null;
  freight_km: number | null;
  direction: string | null;
  credit_note: boolean | null;
}

export async function getRevenueTrips(): Promise<RevenueTrip[]> {
  const [orders, invoiceItems, orderPrices] = await Promise.all([
    fetchAll<RevenueOrderRow>((from, to) =>
      supabase
        .from('orders')
        .select(
          'id, order_nr, cargo_type, loading_date, unloading_date, license_plate, empty_km, freight_km, direction, credit_note'
        )
        .eq('status', 'completed')
        .order('loading_date', { ascending: false, nullsFirst: false })
        .order('id')
        .range(from, to)
    ),
    fetchAll<{ order_id: string | null; preis: string | number | null }>((from, to) =>
      supabase.from('invoice_items').select('order_id, preis').order('id').range(from, to)
    ),
    fetchAll<{ order_id: string; preis: string | number | null }>((from, to) =>
      supabase.from('order_prices').select('order_id, preis').order('order_id').range(from, to)
    ),
  ]);

  // numeric kommt aus PostgREST als String.
  const prices = new Map<string, number | null>(
    invoiceItems.map((row) => [
      row.order_id as string,
      row.preis === null ? null : Number(row.preis),
    ])
  );

  const orderPriceById = new Map(
    orderPrices.map((row) => [row.order_id, row.preis === null ? null : Number(row.preis)])
  );

  return orders.map((row) => ({
    orderId: row.id,
    orderNr: row.order_nr,
    cargoType: (row.cargo_type as CargoType | null) ?? 'komplett',
    date: row.loading_date ?? row.unloading_date ?? '',
    licensePlate: row.license_plate ?? null,
    freightKm: row.freight_km ?? null,
    emptyKm: row.empty_km ?? null,
    // Die Rechnung gilt vor dem Auftrag: Dort hat der Chef den Preis zuletzt
    // bearbeitet. Ohne Rechnung (noch nicht verrechnet, oder Gutschrift) der
    // Preis am Auftrag.
    price: prices.get(row.id) ?? orderPriceById.get(row.id) ?? null,
    creditNote: row.credit_note === true,
    direction: row.direction ?? '',
  }));
}

/**
 * Direkt auf orders — "Boss can edit orders" erlaubt das. Leer wird zu
 * null, damit "noch nicht eingetragen" eindeutig bleibt.
 */
export async function setOrderDirection(orderId: string, direction: string): Promise<void> {
  const { error } = await supabase
    .from('orders')
    .update({ direction: direction.trim() || null })
    .eq('id', orderId);

  if (error) throw new Error(error.message);
}
