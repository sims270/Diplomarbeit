-- Zwei freie, fette Textzeilen je Rechnungsposition.
--
-- BHDT bekommt zwei Arten von Rechnungen: die normale und die für einen
-- Sondertransport mit zusätzlichen Zeilen wie "Schräglader inkl. Begleitung
-- und Genehmigung" und "Sondertransport". Die Zeilen ändern sich je
-- Transport, gehören also nicht in die Kundenvorlage, sondern zur Position.
--
-- 1. invoice_items.textzeile1 / textzeile2: leer = keine Zeile. In den
--    Nummernzeilen der Kundenvorlage stehen sie über {text1} und {text2};
--    kommt dort keiner der Platzhalter vor, druckt export-invoice sie über
--    den Nummernzeilen (wie auf der BHDT-Rechnung über "Ref. …").
-- 2. save_invoice schreibt beide mit; gleiche Signatur.
--    Fassung aus 20261215120000_invoice_item_diesel_amount.sql, nur ergänzt.
--
-- Vor der neuen Fassung von export-invoice und der App einspielen.
-- Mehrfach ausführbar.

-- --- 1. Spalten ----------------------------------------------------------------
alter table public.invoice_items
  add column if not exists textzeile1 text not null default '',
  add column if not exists textzeile2 text not null default '';

-- --- 2. Speichern --------------------------------------------------------------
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

-- Kontrolle: muss 2 liefern.
select count(*) as spalten_vorhanden
  from information_schema.columns
 where table_schema = 'public' and table_name = 'invoice_items'
   and column_name in ('textzeile1', 'textzeile2');
