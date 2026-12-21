-- Zweite Nummernzeile je Kundenvorlage für Ladungen ab Österreich.
--
-- Isabellenhütte will je Richtung einen anderen Text unter der Bezeichnung:
--   * Ladestelle in Österreich (Kapfenberg → Deutschland):
--     "Ladeliste: {transportnr}, Verfügungsnr.: {lieferung}"
--   * Ladestelle im Ausland (Deutschland → Österreich), wie bisher:
--     "Transport-Nr.: {transportnr}, Lieferung: {lieferung}"
--
-- 1. invoice_templates.nummernzeilen_at und invoices.nummernzeilen_at:
--    leer = für alle Positionen gelten die normalen Nummernzeilen (alle
--    anderen Kunden). Sonst nimmt export-invoice sie für jede Position,
--    deren Ladestelle ein AT-Kürzel vor der PLZ hat; so stimmt es auch auf
--    einer Sammelrechnung mit beiden Richtungen. Wie die übrigen Texte wird
--    der Wert beim Anlegen einer Rechnung aus der Vorlage kopiert.
-- 2. Vorlage Isabellenhütte: nur gesetzt, wenn dort noch nichts steht.
--    Bereits angelegte Rechnungen bleiben unverändert; dort lässt sich der
--    Text im Rechnungsformular eintragen.
-- 3. save_invoice schreibt das Feld mit; gleiche Signatur.
--    Fassung aus 20261221110000_invoice_item_text_lines.sql, nur ergänzt.
--
-- Nach 20261221110000_invoice_item_text_lines.sql und vor der neuen
-- Fassung von export-invoice und der App einspielen. Mehrfach ausführbar.

-- --- 1. Spalten ----------------------------------------------------------------
alter table public.invoice_templates
  add column if not exists nummernzeilen_at text not null default '';

alter table public.invoices
  add column if not exists nummernzeilen_at text not null default '';

-- --- 2. Isabellenhütte ---------------------------------------------------------
-- Über den Namen ohne Punkte, Leerzeichen und Groß-/Kleinschreibung, wie
-- export-invoice (templateKey) die Vorlage zuordnet.
update public.invoice_templates
   set nummernzeilen_at = 'Ladeliste: {transportnr}, Verfügungsnr.: {lieferung}',
       updated_at = now()
 where lower(regexp_replace(company_name, '[^[:alnum:]]', '', 'g')) like 'isabellenh%tteheusler%'
   and nummernzeilen_at = '';

-- --- 3. Speichern --------------------------------------------------------------
create or replace function public.save_invoice(
  p_invoice_id uuid,
  p_header jsonb,
  p_items jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_item jsonb;
begin
  update public.invoices
     set belegnummer = p_header ->> 'belegnummer',
         rechnungsdatum = (p_header ->> 'rechnungsdatum')::date,
         empfaenger_name = p_header ->> 'empfaenger_name',
         empfaenger_strasse = p_header ->> 'empfaenger_strasse',
         empfaenger_ort = p_header ->> 'empfaenger_ort',
         kundennummer = p_header ->> 'kundennummer',
         uid_nummer = p_header ->> 'uid_nummer',
         ust_satz = (p_header ->> 'ust_satz')::numeric,
         zahlungsziel = p_header ->> 'zahlungsziel',
         netto_betrag = (p_header ->> 'netto_betrag')::numeric,
         ust_betrag = (p_header ->> 'ust_betrag')::numeric,
         end_betrag = (p_header ->> 'end_betrag')::numeric,
         -- coalesce: Eine ältere App-Fassung schickt die Felder nicht mit
         -- und soll sie dann auch nicht leeren.
         empfaenger_zusatz = coalesce(p_header ->> 'empfaenger_zusatz', empfaenger_zusatz),
         nummernzeilen = coalesce(p_header ->> 'nummernzeilen', nummernzeilen),
         pauschal_text = coalesce(p_header ->> 'pauschal_text', pauschal_text),
         diesel_text = coalesce(p_header ->> 'diesel_text', diesel_text),
         nummernzeilen_at = coalesce(p_header ->> 'nummernzeilen_at', nummernzeilen_at),
         updated_at = now()
   where id = p_invoice_id;

  if not found then
    raise exception 'Rechnung nicht gefunden' using errcode = 'no_data_found';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    update public.invoice_items
       set position_datum = (v_item ->> 'position_datum')::date,
           bezeichnung = v_item ->> 'bezeichnung',
           transportnr = v_item ->> 'transportnr',
           ladestelle = v_item ->> 'ladestelle',
           ladedatum = (v_item ->> 'ladedatum')::date,
           entladestelle = v_item ->> 'entladestelle',
           entladedatum = (v_item ->> 'entladedatum')::date,
           preis = (v_item ->> 'preis')::numeric,
           zusatztext = coalesce(v_item ->> 'zusatztext', ''),
           diesel_prozent = (v_item ->> 'diesel_prozent')::numeric,
           lieferung = coalesce(v_item ->> 'lieferung', lieferung),
           cmr_nr = coalesce(v_item ->> 'cmr_nr', cmr_nr),
           -- Nicht coalesce: Die App schickt null, wenn der Chef den Betrag
           -- wieder löscht. Nur ein fehlendes Feld (ältere App) lässt ihn stehen.
           diesel_betrag = case when v_item ? 'diesel_betrag'
                                then (v_item ->> 'diesel_betrag')::numeric
                                else diesel_betrag end,
           diesel_kw = coalesce(v_item ->> 'diesel_kw', diesel_kw),
           textzeile1 = coalesce(v_item ->> 'textzeile1', textzeile1),
           textzeile2 = coalesce(v_item ->> 'textzeile2', textzeile2)
     where id = (v_item ->> 'id')::uuid
       and invoice_id = p_invoice_id;

    if not found then
      raise exception 'Rechnungsposition nicht gefunden' using errcode = 'no_data_found';
    end if;
  end loop;
end;
$$;

revoke all on function public.save_invoice(uuid, jsonb, jsonb) from public;
revoke all on function public.save_invoice(uuid, jsonb, jsonb) from anon;
grant execute on function public.save_invoice(uuid, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';

-- Kontrolle: muss bei Isabellenhütte den Ladeliste-Text zeigen.
select company_name, nummernzeilen, nummernzeilen_at
  from public.invoice_templates
 where nummernzeilen_at <> '';
