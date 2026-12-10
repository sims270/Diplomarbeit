// Stornierte Transportnummern: Nummern gelöschter oder umgewandelter
// Aufträge. Die Datenbank trägt sie selbst ein und vergibt sie nie wieder
// (supabase/migrations/20261210150000_order_nr_on_assign.sql). Die App liest
// sie nur, für die grauen Storno-Zeilen in den Auftragslisten.
import { fetchAll } from '@/lib/fetchAll';
import { supabase } from '@/lib/supabase';

export type OrderKind = 'own' | 'external';

export interface CancelledOrderNumber {
  id: string;
  kind: OrderKind;
  orderNr: string;
  reason: 'deleted' | 'converted';
  /**
   * Nur bei reason 'converted': die Nummer, die der Auftrag in der anderen
   * Liste hat. '' = dort noch keine (nicht zugewiesen) oder er ist dort
   * nicht mehr (wieder umgewandelt oder gelöscht).
   */
  convertedToNr: string;
  /** Wann der Auftrag angelegt wurde — für die Sortierung in der Liste. */
  createdAt: string;
  cancelledAt: string;
  loadingDate: string;
  loadingDateUntil: string;
  unloadingDate: string;
  unloadingDateUntil: string;
  loadingCompany: string;
  unloadingCompany: string;
}

/** Zum Unterscheiden von Aufträgen in gemischten Listen. */
export function isCancelledOrderNumber(item: object): item is CancelledOrderNumber {
  return 'cancelledAt' in item && 'reason' in item;
}

export async function getCancelledOrderNumbers(kind: OrderKind): Promise<CancelledOrderNumber[]> {
  const rows = await fetchAll<any>((from, to) =>
    supabase
      .from('cancelled_order_numbers')
      .select('*')
      .eq('kind', kind)
      .order('cancelled_at', { ascending: false })
      .order('id')
      .range(from, to)
  );

  // Neue Nummer der umgewandelten Aufträge: Die id bleibt beim Umwandeln
  // gleich, der Auftrag steht jetzt in der anderen Tabelle.
  const convertedIds = rows.filter((row) => row.reason === 'converted').map((row) => row.order_id);
  const newNumbers = new Map<string, string>();
  const otherTable = kind === 'own' ? 'external_orders' : 'orders';
  // In Stücken, damit die URL der Abfrage nicht zu lang wird.
  for (let i = 0; i < convertedIds.length; i += 100) {
    const { data, error } = await supabase
      .from(otherTable)
      .select('id, order_nr')
      .in('id', convertedIds.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const row of data ?? []) newNumbers.set(row.id, row.order_nr ?? '');
  }

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    orderNr: row.order_nr,
    reason: row.reason,
    convertedToNr: newNumbers.get(row.order_id) ?? '',
    createdAt: row.order_created_at ?? row.cancelled_at,
    cancelledAt: row.cancelled_at,
    loadingDate: row.loading_date ?? '',
    loadingDateUntil: row.loading_date_until ?? '',
    unloadingDate: row.unloading_date ?? '',
    unloadingDateUntil: row.unloading_date_until ?? '',
    loadingCompany: row.loading_company ?? '',
    unloadingCompany: row.unloading_company ?? '',
  }));
}
