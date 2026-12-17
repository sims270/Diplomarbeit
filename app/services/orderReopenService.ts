import { supabase } from '@/lib/supabase';

/**
 * Der Chef öffnet einen erledigten Auftrag wieder, eigenen wie Fremdauftrag —
 * wenn ein Fahrer zu früh auf "Erledigt" getippt hat. Danach kann der Fahrer
 * ihn noch einmal abschließen. Verrechnete Aufträge bleiben erledigt.
 *
 * Datenbankfunktion: supabase/migrations/20261217110000_reopen_order.sql.
 */

/** Feste Kennungen der Datenbankfunktion; die Oberfläche übersetzt sie. */
export type ReopenErrorCode = 'ORDER_NOT_COMPLETED' | 'ORDER_ALREADY_BILLED' | 'REOPEN_FAILED';

export class ReopenOrderError extends Error {
  constructor(public readonly code: ReopenErrorCode) {
    super(code);
    this.name = 'ReopenOrderError';
  }
}

export async function reopenOrder(orderId: string): Promise<void> {
  const { error } = await supabase.rpc('reopen_order', { p_order_id: orderId });
  if (!error) return;

  // Rohe Datenbankfehler nicht anzeigen, nur die bekannten Kennungen.
  if (error.message.includes('ORDER_ALREADY_BILLED')) {
    throw new ReopenOrderError('ORDER_ALREADY_BILLED');
  }
  if (error.message.includes('ORDER_NOT_COMPLETED')) {
    throw new ReopenOrderError('ORDER_NOT_COMPLETED');
  }
  console.error('[reopenOrder]', error);
  throw new ReopenOrderError('REOPEN_FAILED');
}
