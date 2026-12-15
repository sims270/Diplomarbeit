-- Dieselzuschlag je Position als Betrag in Euro und mit eigener Kalenderwoche.
--
-- Isabellenhütte rechnet den Dieselzuschlag nicht als Prozent vom Preis ab,
-- sondern als Betrag, der je Kalenderwoche wechselt — und die Woche des
-- Dieselzuschlags ist nicht immer die Woche der Ladung. Auf einer
-- Sammelrechnung hat deshalb jede Position ihren eigenen Betrag und ihre
-- eigene KW, beides tippt der Chef ein.
--
-- 1. invoice_items.diesel_betrag: null = kein fester Betrag. Ist er gesetzt,
--    gilt er statt preis * diesel_prozent / 100 (export-invoice dieselAmount,
--    lib/invoiceTotals.ts, export-external-profit).
--    invoice_items.diesel_kw: steht über {kw} im Text des Dieselzuschlags;
--    leer = Kalenderwoche des Ladedatums wie bisher.
-- 2. save_invoice schreibt beide Felder mit; gleiche Signatur.
--    Fassung aus 20261214120000_invoice_templates.sql, nur ergänzt.
--
-- Vor der neuen Fassung von export-invoice, export-external-profit und der
-- App einspielen — die Functions lesen die neuen Spalten.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Spalten ----------------------------------------------------------------
alter table public.invoice_items
  add column if not exists diesel_betrag numeric(12, 2),
  add column if not exists diesel_kw text not null default '';

alter table public.invoice_items
  drop constraint if exists invoice_items_diesel_betrag_check;

alter table public.invoice_items
  add constraint invoice_items_diesel_betrag_check
  check (diesel_betrag is null or diesel_betrag >= 0);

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
           diesel_kw = coalesce(v_item ->> 'diesel_kw', diesel_kw)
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
