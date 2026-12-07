import { supabase } from '@/lib/supabase';

/**
 * Offene Aufträge zwischen "eigen" und "fremd" umziehen, wenn sich die
 * Disposition ändert. Die Id bleibt, die Transportnummer kommt neu aus der
 * Zählung der anderen Liste (20261207120000_separate_order_numbers.sql).
 */
export async function convertExternalToOwnOrder(orderId: string): Promise<void> {
  const { error } = await supabase.rpc('convert_external_to_own_order', { p_order_id: orderId });
  if (error) throw new Error(error.message);
}

export async function convertOwnToExternalOrder(orderId: string): Promise<void> {
  const { error } = await supabase.rpc('convert_own_to_external_order', { p_order_id: orderId });
  if (error) throw new Error(error.message);
}
