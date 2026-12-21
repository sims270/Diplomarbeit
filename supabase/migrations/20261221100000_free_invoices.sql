-- Rechnungen ohne Auftrag: Pönalen, Terminzuschläge, Mehrkosten,
-- Inkassogebühren, Material. Meist an einen Frächter und zur
-- Gegenverrechnung mit seiner Rechnung.
--
--   * invoices.ohne_auftrag: Solche Rechnungen stehen in derselben Tabelle
--     wie alle anderen. So gelten dieselbe Nummernreihe (create_invoice
--     zählt je Jahr über alle Zeilen) und derselbe Schutz vor doppelten
--     Belegnummern (invoices_belegnummer_key).
--   * invoice_free_items: ihre Positionen. Eigene Tabelle statt
--     invoice_items, denn dort gehört jede Zeile zu genau einem Auftrag, und
--     Umsatzlisten und Auswertungen lesen sie so.
--   * invoices.gegenverrechnung: "Gegenverrechnung - bitte nicht einzahlen!"
--     statt des Zahlungsziels.
--   * invoices.schlusstext: Zeile ganz unten, z. B. „nicht steuerbarer
--     Schadenersatz“.
--
-- Danach die Edge Function export-invoice neu einspielen: Sie liest die
-- neuen Spalten.
--
-- Mehrfach ausführbar.

-- --- 1. Spalten und Tabelle --------------------------------------------------
alter table public.invoices
  add column if not exists ohne_auftrag boolean not null default false,
  add column if not exists gegenverrechnung boolean not null default false,
  add column if not exists schlusstext text not null default '';

create table if not exists public.invoice_free_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  reihenfolge integer not null default 1,
  position_datum date,
  -- Fette Zeilen, je Zeilenumbruch eine.
  titel text not null default '',
  -- Normale Zeilen darunter, z. B. "Ladestelle: …".
  details text not null default '',
  -- Ohne Stückzeilen: ein Betrag mit diesem Text davor.
  pauschal_text text not null default 'pauschal',
  preis numeric(12, 2),
  -- Stückzeilen: [{ "menge": 12, "text": "Antirutschmatten",
  -- "einzelpreis": 2.5, "betrag": 30 }]. Gibt es welche, gilt ihre Summe.
  zeilen jsonb not null default '[]'::jsonb,
  constraint invoice_free_items_zeilen_array check (jsonb_typeof(zeilen) = 'array')
);

create index if not exists invoice_free_items_invoice_id_idx
  on public.invoice_free_items (invoice_id);

alter table public.invoice_free_items enable row level security;
revoke all on table public.invoice_free_items from anon, authenticated;
grant select on table public.invoice_free_items to authenticated;

-- Geschrieben wird nur über die Funktionen unten.
drop policy if exists "Boss can read free invoice items" on public.invoice_free_items;
create policy "Boss can read free invoice items"
  on public.invoice_free_items for select
  to authenticated
  using ((select public.app_role()) = 'boss');

-- --- 2. Kopf und Positionen schreiben ----------------------------------------
-- Gemeinsam für Anlegen und Speichern. Die Positionen werden jedes Mal neu
-- geschrieben: Sie hängen an keinem Auftrag, eine id muss nicht bleiben.
create or replace function public.write_free_invoice(
  p_invoice_id uuid,
  p_header jsonb,
  p_items jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'FREE_INVOICE_NO_ITEMS' using errcode = 'check_violation';
  end if;

  update public.invoices
     set rechnungsdatum = (p_header ->> 'rechnungsdatum')::date,
         empfaenger_name = coalesce(p_header ->> 'empfaenger_name', ''),
         empfaenger_zusatz = coalesce(p_header ->> 'empfaenger_zusatz', ''),
         empfaenger_strasse = coalesce(p_header ->> 'empfaenger_strasse', ''),
         empfaenger_ort = coalesce(p_header ->> 'empfaenger_ort', ''),
         kundennummer = coalesce(p_header ->> 'kundennummer', ''),
         uid_nummer = coalesce(p_header ->> 'uid_nummer', ''),
         ust_satz = (p_header ->> 'ust_satz')::numeric,
         zahlungsziel = coalesce(p_header ->> 'zahlungsziel', ''),
         gegenverrechnung = coalesce((p_header ->> 'gegenverrechnung')::boolean, false),
         schlusstext = coalesce(p_header ->> 'schlusstext', ''),
         -- Summen rechnet der Export aus den Positionen.
         netto_betrag = null,
         ust_betrag = null,
         end_betrag = null,
         updated_at = now()
   where id = p_invoice_id;

  delete from public.invoice_free_items where invoice_id = p_invoice_id;

  insert into public.invoice_free_items (
    invoice_id, reihenfolge, position_datum, titel, details, pauschal_text, preis, zeilen
  )
  select p_invoice_id,
         x.ord,
         (x.item ->> 'position_datum')::date,
         coalesce(x.item ->> 'titel', ''),
         coalesce(x.item ->> 'details', ''),
         coalesce(x.item ->> 'pauschal_text', 'pauschal'),
         (x.item ->> 'preis')::numeric,
         coalesce(x.item -> 'zeilen', '[]'::jsonb)
    from jsonb_array_elements(p_items) with ordinality as x(item, ord);
end;
$$;

revoke all on function public.write_free_invoice(uuid, jsonb, jsonb) from public, anon, authenticated;

-- Nächste Belegnummer wie in create_invoice
-- (20261119140000_invoice_numbers_and_save.sql): dieselbe Sperre je Jahr,
-- belegte Nummern werden übersprungen.
create or replace function public.create_free_invoice(p_header jsonb, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jahr integer;
  v_nummer integer;
  v_belegnummer text;
  v_id uuid;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Rechnungen anlegen' using errcode = 'insufficient_privilege';
  end if;

  v_jahr := extract(year from (p_header ->> 'rechnungsdatum')::date)::integer;
  if v_jahr is null then
    raise exception 'FREE_INVOICE_NO_DATE' using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtext('invoice_nummer_' || v_jahr::text));

  select coalesce(max(nummer), 0) + 1 into v_nummer
    from public.invoices
   where jahr = v_jahr;

  loop
    v_belegnummer := case when v_nummer < 10 then '0' || v_nummer::text else v_nummer::text end
                     || '/' || v_jahr::text;
    exit when not exists (select 1 from public.invoices where belegnummer = v_belegnummer);
    v_nummer := v_nummer + 1;
  end loop;

  insert into public.invoices (jahr, nummer, belegnummer, ohne_auftrag)
  values (v_jahr, v_nummer, v_belegnummer, true)
  returning id into v_id;

  perform public.write_free_invoice(v_id, p_header, p_items);
  return v_id;
end;
$$;

-- Die Belegnummer darf der Chef ändern wie bei den anderen Rechnungen; eine
-- schon vergebene scheitert am eindeutigen Index (23505).
create or replace function public.save_free_invoice(
  p_invoice_id uuid,
  p_belegnummer text,
  p_header jsonb,
  p_items jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Rechnungen ändern' using errcode = 'insufficient_privilege';
  end if;

  if not exists (
    select 1 from public.invoices where id = p_invoice_id and ohne_auftrag
    for update
  ) then
    raise exception 'FREE_INVOICE_NOT_FOUND' using errcode = 'no_data_found';
  end if;

  if nullif(trim(p_belegnummer), '') is null then
    raise exception 'FREE_INVOICE_NO_NUMBER' using errcode = 'check_violation';
  end if;

  update public.invoices set belegnummer = trim(p_belegnummer) where id = p_invoice_id;
  perform public.write_free_invoice(p_invoice_id, p_header, p_items);
end;
$$;

revoke all on function public.create_free_invoice(jsonb, jsonb) from public, anon;
grant execute on function public.create_free_invoice(jsonb, jsonb) to authenticated;
revoke all on function public.save_free_invoice(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_free_invoice(uuid, text, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';

-- Kontrolle: muss "true" liefern.
select to_regclass('public.invoice_free_items') is not null as tabelle_vorhanden;
