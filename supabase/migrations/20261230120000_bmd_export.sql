-- BMD-Export der Ausgangsrechnungen (app/chef/bmd-export.tsx, lib/bmdExport.ts).
--
-- Die App baut aus den Rechnungen zu Aufträgen eine CSV-Datei, die der Chef in
-- BMD NTCS einspielt. Herunterladen allein markiert nichts: Eine Rechnung gilt
-- erst als gebucht, wenn der Chef bestätigt, dass der Import erledigt ist. Eine
-- Datei, die nie eingespielt wurde, verliert so keine Buchung, und keine
-- Rechnung kommt zweimal in BMD.
--
--   bmd_erloeskonten  Erlöskonto je LKW, Inland (20 %) und EU (0 %, i.g.
--                     Leistung). Schlüssel '' = allgemein, für Fremdaufträge und
--                     LKW ohne eigenes Konto.
--   bmd_settings      Rechnungen ab welchem Rechnungsdatum exportiert werden —
--                     ältere sind schon von Hand gebucht.
--   bmd_exports       Eine Zeile je heruntergeladener Datei: welche Rechnungen
--                     drin waren und ob sie eingespielt wurde.
--   invoices.bmd_booked_at / bmd_export_id
--                     gesetzt, sobald der Chef den Import bestätigt hat.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Erlöskonten je LKW -------------------------------------------------------
create table if not exists public.bmd_erloeskonten (
  -- Kennzeichen nur aus Großbuchstaben und Ziffern ("LN-TSH03" → "LNTSH03",
  -- bmdPlateKey in lib/bmdExport.ts); '' = allgemeines Konto.
  plate_key text primary key,
  inland text not null default '',
  eu text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.bmd_erloeskonten enable row level security;

drop policy if exists "Boss can read bmd revenue accounts" on public.bmd_erloeskonten;
create policy "Boss can read bmd revenue accounts"
  on public.bmd_erloeskonten for select
  to authenticated
  using ((select public.app_role()) = 'boss');

drop policy if exists "Boss can add bmd revenue accounts" on public.bmd_erloeskonten;
create policy "Boss can add bmd revenue accounts"
  on public.bmd_erloeskonten for insert
  to authenticated
  with check ((select public.app_role()) = 'boss');

drop policy if exists "Boss can edit bmd revenue accounts" on public.bmd_erloeskonten;
create policy "Boss can edit bmd revenue accounts"
  on public.bmd_erloeskonten for update
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- Vorbelegt aus dem Sachkontenplan in BMD. Dort heißen die LKW "LN-TSHO3" mit
-- dem Buchstaben O, in der App "LN-TSH03" mit einer Null — der Schlüssel hier
-- ist der aus der App. Nur einfügen, was noch fehlt: Vom Chef geänderte Konten
-- bleiben beim zweiten Lauf stehen.
insert into public.bmd_erloeskonten (plate_key, inland, eu) values
  ('',        '4000', '4050'),
  ('LNTSH01', '4008', '4058'),
  ('LNTSH02', '4003', '4053'),
  ('LNTSH03', '4002', '4052'),
  ('GR399FX', '4004', '4054'),
  ('GR400FX', '4009', '4059'),
  ('GR190FO', '4010', '4060')
on conflict (plate_key) do nothing;

-- --- 2. Einstellungen ----------------------------------------------------------------
create table if not exists public.bmd_settings (
  id integer primary key default 1 check (id = 1),
  -- Rechnungen davor sind schon von Hand gebucht; null = alle.
  start_datum date,
  updated_at timestamptz not null default now()
);

insert into public.bmd_settings (id) values (1) on conflict (id) do nothing;

alter table public.bmd_settings enable row level security;

drop policy if exists "Boss can read bmd settings" on public.bmd_settings;
create policy "Boss can read bmd settings"
  on public.bmd_settings for select
  to authenticated
  using ((select public.app_role()) = 'boss');

drop policy if exists "Boss can edit bmd settings" on public.bmd_settings;
create policy "Boss can edit bmd settings"
  on public.bmd_settings for update
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- --- 3. Exporte ----------------------------------------------------------------------
create table if not exists public.bmd_exports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  invoice_ids uuid[] not null,
  -- offen: heruntergeladen, noch keine Antwort; eingespielt: Import bestätigt;
  -- verworfen: nicht eingespielt, die Rechnungen kommen wieder in den nächsten
  -- Export; zurueckgenommen: Bestätigung später widerrufen.
  status text not null default 'offen'
    check (status in ('offen', 'eingespielt', 'verworfen', 'zurueckgenommen')),
  decided_at timestamptz
);

-- Höchstens eine offene Datei: Sonst wüsste niemand, welche davon gilt.
create unique index if not exists bmd_exports_one_open
  on public.bmd_exports ((true))
  where status = 'offen';

alter table public.bmd_exports enable row level security;

-- Nur lesen; geändert wird über die Funktionen unten.
drop policy if exists "Boss can read bmd exports" on public.bmd_exports;
create policy "Boss can read bmd exports"
  on public.bmd_exports for select
  to authenticated
  using ((select public.app_role()) = 'boss');

alter table public.invoices
  add column if not exists bmd_booked_at timestamptz,
  add column if not exists bmd_export_id uuid references public.bmd_exports(id) on delete set null;

-- --- 4. Funktionen -------------------------------------------------------------------

-- Neue Datei anlegen. Gibt es noch eine offene, muss der Chef zuerst sagen, ob
-- sie eingespielt wurde (decide_bmd_export).
create or replace function public.create_bmd_export(p_invoice_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'NOT_ALLOWED' using errcode = 'insufficient_privilege';
  end if;

  if coalesce(array_length(p_invoice_ids, 1), 0) = 0 then
    raise exception 'BMD_EXPORT_EMPTY' using errcode = 'check_violation';
  end if;

  if exists (select 1 from public.bmd_exports where status = 'offen') then
    raise exception 'BMD_EXPORT_PENDING' using errcode = 'check_violation';
  end if;

  -- Schon gebuchte Rechnungen dürfen nicht noch einmal hinein.
  if exists (
    select 1 from public.invoices
     where id = any(p_invoice_ids) and bmd_booked_at is not null
  ) then
    raise exception 'BMD_ALREADY_BOOKED' using errcode = 'check_violation';
  end if;

  insert into public.bmd_exports (invoice_ids)
  values (p_invoice_ids)
  returning id into v_id;

  return v_id;
end;
$$;

-- Antwort auf "Wurde die Datei in BMD eingespielt?". Ja: Die Rechnungen gelten
-- als gebucht. Nein: Nichts wird markiert, sie kommen in den nächsten Export.
create or replace function public.decide_bmd_export(p_export_id uuid, p_imported boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'NOT_ALLOWED' using errcode = 'insufficient_privilege';
  end if;

  select invoice_ids into v_ids
    from public.bmd_exports
   where id = p_export_id and status = 'offen'
   for update;

  if not found then
    raise exception 'BMD_EXPORT_NOT_OPEN' using errcode = 'check_violation';
  end if;

  update public.bmd_exports
     set status = case when p_imported then 'eingespielt' else 'verworfen' end,
         decided_at = now()
   where id = p_export_id;

  if p_imported then
    update public.invoices
       set bmd_booked_at = now(),
           bmd_export_id = p_export_id
     where id = any(v_ids)
       and bmd_booked_at is null;
  end if;
end;
$$;

-- Bestätigung zurücknehmen, z. B. wenn der Import in BMD doch fehlgeschlagen
-- ist: Die Rechnungen dieser Datei kommen wieder in den nächsten Export.
create or replace function public.undo_bmd_export(p_export_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'NOT_ALLOWED' using errcode = 'insufficient_privilege';
  end if;

  update public.bmd_exports
     set status = 'zurueckgenommen',
         decided_at = now()
   where id = p_export_id and status = 'eingespielt';

  if not found then
    raise exception 'BMD_EXPORT_NOT_CONFIRMED' using errcode = 'check_violation';
  end if;

  update public.invoices
     set bmd_booked_at = null,
         bmd_export_id = null
   where bmd_export_id = p_export_id;
end;
$$;

revoke all on function public.create_bmd_export(uuid[]) from public, anon;
revoke all on function public.decide_bmd_export(uuid, boolean) from public, anon;
revoke all on function public.undo_bmd_export(uuid) from public, anon;
grant execute on function public.create_bmd_export(uuid[]) to authenticated;
grant execute on function public.decide_bmd_export(uuid, boolean) to authenticated;
grant execute on function public.undo_bmd_export(uuid) to authenticated;
