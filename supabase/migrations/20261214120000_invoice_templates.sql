-- Rechnungsvorlagen je Kunde, Lieferung und CMR-Nr. je Position.
--
-- Die Hauptkunden wollen ihre Rechnungen jeweils etwas anders: eine eigene
-- Nummernzeile unter dem Ladegut ("Tour Nr. …, Lieferung: …"), den
-- Dieselzuschlag anders benannt ("Dieselzuschlag KW 47"), Lade- und
-- Entladestelle mit Firmennamen statt "lt. Weisung in …", eine Zusatzzeile
-- im Empfänger ("Abteilung Kreditoren").
--
-- 1. invoice_templates: eine Vorlage je Kunde. Zugeordnet über den
--    Firmennamen, ohne Rücksicht auf Groß-/Kleinschreibung, Punkte und
--    Leerzeichen (export-invoice, templateKey) — in site_companies steht
--    derselbe Kunde teils doppelt ("Gülde GmbH & Co KG" / "… Co. KG").
--    Platzhalter: {transportnr}, {lieferung}, {cmr} in nummernzeilen
--    (mehrere Zeilen durch Zeilenumbruch), {prozent} und {kw} in diesel_text.
-- 2. invoices: die Texte der Vorlage werden beim Anlegen in die Rechnung
--    kopiert. Eine fertige Rechnung ändert sich so nicht, wenn später die
--    Vorlage geändert wird, und der Chef kann sie je Rechnung anpassen.
--    Die Vorgaben ergeben genau die bisherige Rechnung.
-- 3. invoice_items: lieferung und cmr_nr, im Rechnungsformular eingetragen.
-- 4. save_invoice schreibt die neuen Felder mit; gleiche Signatur.
--    Fassung aus 20261119210000_invoice_item_extras.sql, nur ergänzt.
-- 5. Vorlagen für die sechs Hauptkunden, nach den Rechnungen 763–777/2026.
--
-- Vor der neuen Fassung von export-invoice und der App einspielen.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Vorlagen -------------------------------------------------------------
create table if not exists public.invoice_templates (
  id uuid primary key default gen_random_uuid(),
  company_name text not null,
  empfaenger_zusatz text not null default '',
  nummernzeilen text not null default '{transportnr}',
  pauschal_text text not null default 'pauschal',
  diesel_text text not null default 'Dieselzuschlag {prozent} %',
  ladestelle_mit_firma boolean not null default false,
  entladestelle_mit_firma boolean not null default false,
  updated_at timestamptz not null default now()
);

create unique index if not exists invoice_templates_company_name_key
  on public.invoice_templates (company_name);

alter table public.invoice_templates enable row level security;

drop policy if exists "Boss manages invoice templates" on public.invoice_templates;
create policy "Boss manages invoice templates"
  on public.invoice_templates for all
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- --- 2. Texte je Rechnung ------------------------------------------------------
alter table public.invoices
  add column if not exists empfaenger_zusatz text not null default '',
  add column if not exists nummernzeilen text not null default '{transportnr}',
  add column if not exists pauschal_text text not null default 'pauschal',
  add column if not exists diesel_text text not null default 'Dieselzuschlag {prozent} %';

-- --- 3. Nummern je Position ----------------------------------------------------
alter table public.invoice_items
  add column if not exists lieferung text not null default '',
  add column if not exists cmr_nr text not null default '';

-- --- 4. Speichern --------------------------------------------------------------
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
           cmr_nr = coalesce(v_item ->> 'cmr_nr', cmr_nr)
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

-- --- 5. Die sechs Hauptkunden -------------------------------------------------
-- do nothing: Eine Vorlage, die der Chef schon angepasst hat, bleibt beim
-- zweiten Lauf unverändert.
insert into public.invoice_templates
  (company_name, empfaenger_zusatz, nummernzeilen, pauschal_text, diesel_text,
   ladestelle_mit_firma, entladestelle_mit_firma)
values
  ('Gülde GmbH & Co KG', '', 'Lieferschein Nr. {lieferung}',
   'pauschal inkl. Dieselzuschlag', 'Dieselzuschlag {prozent} %', true, true),
  ('Isabellenhütte Heusler GmbH & Co. KG', '', 'Transport-Nr.: {transportnr}, Lieferung: {lieferung}',
   'pauschal', 'Dieselzuschlag KW {kw}', true, true),
  ('voestalpine Wire Rod Austria GmbH', '', E'Transportnr. {transportnr}\nCMR: {cmr}',
   'pauschal', 'Dieselzuschlag {prozent} %', true, false),
  ('MARK Metallwarenfabrik GmbH', '', E'Transport order {transportnr}\nSachbearbeiter(in): Nicole Rablbauer',
   'pauschal', 'Dieselzuschlag {prozent} %', true, true),
  ('voestalpine Rail Technology GmbH', 'Abteilung Kreditoren', 'Tour Nr. {transportnr}, Lieferung: {lieferung}',
   'pauschal', 'Dieselzuschlag {prozent} %', true, false),
  ('voestalpine Wire Austria GmbH', '', '',
   'pauschal', '{prozent} % Dieselzuschlag', false, true)
on conflict (company_name) do nothing;

notify pgrst, 'reload schema';
