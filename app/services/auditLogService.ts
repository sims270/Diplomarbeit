/**
 * Änderungsprotokoll: wer hat wann einen Auftrag, Fremdauftrag oder eine
 * Rechnung angelegt, geändert oder gelöscht.
 *
 * Tabelle und Trigger: supabase/migrations/20261210120000_audit_log.sql.
 * Nur Chefs dürfen lesen, schreiben kann niemand über die API.
 */
import { supabase } from '@/lib/supabase';

export type AuditTable = 'orders' | 'external_orders' | 'invoices' | 'invoice_items' | 'credit_notes';
export type AuditAction = 'insert' | 'update' | 'delete';
/** Filter der Ansicht: Rechnungen umfasst auch Positionen und Gutschriften. */
export type AuditArea = 'all' | 'orders' | 'external_orders' | 'invoices';

export interface AuditEntry {
  id: number;
  at: string;
  actorName: string | null;
  table: AuditTable;
  rowId: string | null;
  action: AuditAction;
  label: string | null;
  /** update: { spalte: [alt, neu] }, delete: die alte Zeile, insert: null. */
  changes: Record<string, unknown> | null;
}

export const AUDIT_PAGE_SIZE = 50;

const AREA_TABLES: Record<Exclude<AuditArea, 'all'>, AuditTable[]> = {
  orders: ['orders'],
  external_orders: ['external_orders'],
  invoices: ['invoices', 'invoice_items', 'credit_notes'],
};

/**
 * Eine Seite Einträge, neueste zuerst. Weitergeblättert wird über die id
 * (beforeId = kleinste id der vorigen Seite) statt über range(): So rutscht
 * nichts doppelt oder gar nicht in die Liste, wenn gerade neue Einträge
 * dazukommen, und PostgREST' 1000-Zeilen-Grenze spielt keine Rolle.
 */
export async function getAuditLogPage(
  area: AuditArea,
  beforeId?: number
): Promise<AuditEntry[]> {
  let query = supabase
    .from('audit_log')
    .select('id, at, actor_name, table_name, row_id, action, label, changes')
    .order('id', { ascending: false })
    .limit(AUDIT_PAGE_SIZE);

  if (area !== 'all') {
    query = query.in('table_name', AREA_TABLES[area]);
  }
  if (beforeId !== undefined) {
    query = query.lt('id', beforeId);
  }

  const { data, error } = await query;
  if (error) throw new Error('audit_log_load_failed');

  return (data ?? []).map((row) => ({
    id: row.id as number,
    at: row.at as string,
    actorName: (row.actor_name as string | null) ?? null,
    table: row.table_name as AuditTable,
    rowId: (row.row_id as string | null) ?? null,
    action: row.action as AuditAction,
    label: (row.label as string | null) ?? null,
    changes: (row.changes as Record<string, unknown> | null) ?? null,
  }));
}
