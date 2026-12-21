import { supabase } from '@/lib/supabase';

/**
 * Rechnungsvorlagen je Kunde: wie die Rechnungen eines Hauptkunden aussehen
 * sollen (Nummernzeilen, Text vor dem Preis, Dieselzuschlag, Lade-/
 * Entladestelle mit Firma, Zusatzzeile im Empfänger). Beim Anlegen einer
 * Rechnung kopiert export-invoice die Texte in die Rechnung; zugeordnet wird
 * über den Firmennamen, ohne Rücksicht auf Groß-/Kleinschreibung, Punkte und
 * Leerzeichen.
 *
 * Tabelle: supabase/migrations/20261214120000_invoice_templates.sql
 */
export interface InvoiceTemplate {
  /** '' = noch nicht gespeichert. */
  id: string;
  companyName: string;
  empfaengerZusatz: string;
  /** Eine Zeile je Zeilenumbruch, mit {transportnr}, {lieferung}, {cmr}. */
  nummernzeilen: string;
  /** Statt nummernzeilen bei Ladestelle in Österreich; leer = keine eigenen. */
  nummernzeilenAt: string;
  pauschalText: string;
  /** Mit {prozent} und {kw}. */
  dieselText: string;
  ladestelleMitFirma: boolean;
  entladestelleMitFirma: boolean;
}

/** Dieselben Vorgaben wie in der Migration — ergeben die bisherige Rechnung. */
export const emptyTemplate = (): InvoiceTemplate => ({
  id: '',
  companyName: '',
  empfaengerZusatz: '',
  nummernzeilen: '{transportnr}',
  nummernzeilenAt: '',
  pauschalText: 'pauschal',
  dieselText: 'Dieselzuschlag {prozent} %',
  ladestelleMitFirma: false,
  entladestelleMitFirma: false,
});

const COLUMNS =
  'id, company_name, empfaenger_zusatz, nummernzeilen, nummernzeilen_at, pauschal_text, diesel_text, ' +
  'ladestelle_mit_firma, entladestelle_mit_firma';

type Row = {
  id: string;
  company_name: string;
  empfaenger_zusatz: string;
  nummernzeilen: string;
  nummernzeilen_at: string;
  pauschal_text: string;
  diesel_text: string;
  ladestelle_mit_firma: boolean;
  entladestelle_mit_firma: boolean;
};

export async function getInvoiceTemplates(): Promise<InvoiceTemplate[]> {
  // Wenige Zeilen (eine je Hauptkunde) — fetchAll ist hier nicht nötig.
  const { data, error } = await supabase
    .from('invoice_templates')
    .select(COLUMNS)
    .order('company_name')
    .order('id');
  if (error) throw new Error(error.message);

  return ((data ?? []) as unknown as Row[]).map((row) => ({
    id: row.id,
    companyName: row.company_name,
    empfaengerZusatz: row.empfaenger_zusatz,
    nummernzeilen: row.nummernzeilen,
    nummernzeilenAt: row.nummernzeilen_at ?? '',
    pauschalText: row.pauschal_text,
    dieselText: row.diesel_text,
    ladestelleMitFirma: row.ladestelle_mit_firma,
    entladestelleMitFirma: row.entladestelle_mit_firma,
  }));
}

/**
 * Legt die Vorlage an oder speichert sie. Fehler als feste Kennung, die
 * Seite übersetzt sie: TEMPLATE_EXISTS (Firma hat schon eine Vorlage),
 * NOT_SAVED (RLS hat die Zeile stillschweigend verworfen).
 */
export async function saveInvoiceTemplate(template: InvoiceTemplate): Promise<void> {
  const values = {
    company_name: template.companyName.trim(),
    empfaenger_zusatz: template.empfaengerZusatz.trim(),
    nummernzeilen: template.nummernzeilen.trim(),
    nummernzeilen_at: template.nummernzeilenAt.trim(),
    pauschal_text: template.pauschalText.trim(),
    diesel_text: template.dieselText.trim(),
    ladestelle_mit_firma: template.ladestelleMitFirma,
    entladestelle_mit_firma: template.entladestelleMitFirma,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = template.id
    ? await supabase.from('invoice_templates').update(values).eq('id', template.id).select('id')
    : await supabase.from('invoice_templates').insert(values).select('id');

  if (error) throw new Error(error.code === '23505' ? 'TEMPLATE_EXISTS' : error.message);
  if (!data || data.length === 0) throw new Error('NOT_SAVED');
}

export async function deleteInvoiceTemplate(id: string): Promise<void> {
  const { data, error } = await supabase.from('invoice_templates').delete().eq('id', id).select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error('NOT_SAVED');
}
