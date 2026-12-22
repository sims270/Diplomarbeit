-- Zuschlag für weitere Lade- und Entladestellen je Rechnungsposition.
--
-- Hat ein Auftrag eine zweite Entladestelle, verrechnet die Firma dafür
-- einen eigenen Betrag, auf der Rechnung unter dem Preis:
--
--     pauschal                    €  1.784,07
--     2. Entladestelle
--     pauschal                    €    100,00
--     Dieselzuschlag KW 51
--     pauschal                    €    166,56
--
-- 1. invoice_items.stopp_text: Text der Zeile, z. B. "2. Entladestelle".
--    export-invoice füllt ihn beim Anlegen aus den weiteren Stellen des
--    Auftrags (extra_loading_stops/extra_unloading_stops), der Chef kann
--    ihn ändern.
--    invoice_items.stopp_betrag: null = kein Zuschlag, dann steht auch die
--    Zeile nicht auf der Rechnung. Den Betrag trägt der Chef ein. Er zählt
--    zum Nettobetrag (lib/invoiceTotals.ts positionTotal, export-invoice)
--    und in der Umsatzliste 1 und 2 zum Preis der Fahrt.
-- 2. save_invoice schreibt beide Felder mit; gleiche Signatur.
--    Fassung aus 20261221120000_invoice_template_austria_lines.sql, nur ergänzt.
--
-- Vor der neuen Fassung von export-invoice, export-revenue-list,
-- export-weekly-revenue, export-external-profit und der App einspielen —
-- sie lesen die neuen Spalten. Mehrfach ausführbar.

-- --- 1. Spalten ----------------------------------------------------------------
alter table public.invoice_items
  add column if not exists stopp_text text not null default '',
  add column if not exists stopp_betrag numeric(12, 2);

alter table public.invoice_items
  drop constraint if exists invoice_items_stopp_betrag_check;

alter table public.invoice_items
  add constraint invoice_items_stopp_betrag_check
  check (stopp_betrag is null or stopp_betrag >= 0);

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
           textzeile2 = coalesce(v_item ->> 'textzeile2', textzeile2),
           stopp_text = coalesce(v_item ->> 'stopp_text', stopp_text),
           -- Wie diesel_betrag: null heißt gelöscht, ein fehlendes Feld
           -- (ältere App) lässt den Betrag stehen.
           stopp_betrag = case when v_item ? 'stopp_betrag'
                               then (v_item ->> 'stopp_betrag')::numeric
                               else stopp_betrag end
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
