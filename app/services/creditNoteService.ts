import { parseAmount } from '@/app/services/invoiceService';
import { saveOrderPrice } from '@/app/services/orderPriceService';
import { supabase } from '@/lib/supabase';

/**
 * Gutschriften: Manche Kunden bekommen keine Rechnung, sondern schicken
 * selbst eine Gutschrift. Ob ein Auftrag so abgerechnet wird, steht in
 * orders.credit_note bzw. external_orders.credit_note; die eingegangene
 * Gutschrift (Nummer, Datum) in public.credit_notes — nur für den Chef,
 * deshalb nicht in orders, das die eigenen Fahrer lesen.
 * Siehe supabase/migrations/20261201120000_credit_notes.sql.
 */
export interface CreditNote {
  nummer: string;
  /** ISO 'YYYY-MM-DD'. */
  datum: string;
}

const orderColumn = (external: boolean) => (external ? 'external_order_id' : 'order_id');

/** Die eingetragene Gutschrift eines Auftrags; null = noch keine. */
export async function getCreditNote(orderId: string, external: boolean): Promise<CreditNote | null> {
  const { data, error } = await supabase
    .from('credit_notes')
    .select('nummer, datum')
    .eq(orderColumn(external), orderId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data ? { nummer: data.nummer ?? '', datum: data.datum ?? '' } : null;
}

/**
 * Gutschrift eintragen oder ändern. Der Betrag wird zum Preis des Auftrags
 * (order_prices bzw. external_orders.customer_price): Dort holen ihn
 * Umsatzliste, Wochenumsatz und Gewinnliste, wenn es keine Rechnung gibt.
 * Leer lässt den Preis unverändert.
 */
export async function saveCreditNote(
  orderId: string,
  external: boolean,
  note: CreditNote,
  betrag: string
): Promise<void> {
  const column = orderColumn(external);
  const { data, error } = await supabase
    .from('credit_notes')
    .upsert(
      {
        [column]: orderId,
        nummer: note.nummer.trim(),
        datum: note.datum,
        updated_at: new Date().toISOString(),
      },
      { onConflict: column }
    )
    .select('id');

  if (error) throw new Error(error.message);
  // RLS verwirft Schreibzugriffe ohne Fehler — dann käme keine Zeile zurück.
  if (!data || data.length === 0) throw new Error('Gutschrift wurde nicht gespeichert.');

  if (!betrag.trim()) return;

  if (external) {
    const { data: updated, error: priceError } = await supabase
      .from('external_orders')
      .update({ customer_price: parseAmount(betrag), updated_at: new Date().toISOString() })
      .eq('id', orderId)
      .select('id');
    if (priceError) throw new Error(priceError.message);
    if (!updated || updated.length === 0) throw new Error('Betrag wurde nicht gespeichert.');
  } else {
    await saveOrderPrice(orderId, betrag);
  }
}

/**
 * Häkchen "Schickt Gutschrift" beim Kunden (alle Standorte mit diesem Namen)
 * und seine noch nicht verrechneten Aufträge gleich mit umstellen.
 */
export async function setCompanyCreditNote(company: string, value: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_company_credit_note', {
    p_company: company,
    p_value: value,
  });
  if (error) throw new Error(error.message);
}
