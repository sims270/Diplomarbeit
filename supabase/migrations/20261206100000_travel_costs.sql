-- Reisekosten der eigenen Fahrer — die digitale Fassung des Zettels
-- "Reisekosten" (Datum, Inland von/bis, Grenze, Ausland, von/bis).
--
-- Der Fahrer trägt nur ein, was auf dem Zettel steht. Tagesgeld und
-- Nächtigung rechnen App und Excel-Export aus den Sätzen in
-- travel_cost_rates (lib/travelCosts.ts, gleich in
-- supabase/functions/_shared/travel-costs.ts). Passt ein Betrag nicht,
-- trägt der Chef ihn in amount_* ein; der Wert gilt dann statt des
-- berechneten. null heißt "berechnen".
--
-- Fahrer: eigene Einträge anlegen, drei Tage lang ändern und löschen (wie
-- bei der Tankliste). Die Beträge kann nur der Chef setzen, über
-- set_travel_cost_amounts: RLS prüft Zeilen, keine Spalten, deshalb darf ein
-- Client per UPDATE nur die Zettel-Spalten ändern.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create extension if not exists pgcrypto with schema extensions;

-- --- 1. Sätze -------------------------------------------------------------------
-- Tagessatz für 12 Stunden, eine Stunde ist ein Zwölftel. Ausland: Tabelle 1
-- "Tages- und Nächtigungsgelder im Ausland" (Stand 2026). Inland: aus der
-- Reisekosten-Tabelle des Chefs (Oktober 2026). Städte und Grenzorte mit
-- eigenem Satz (Rom/Mailand, Paris/Straßburg, Brüssel …) sind nicht
-- enthalten, dort setzt der Chef den Betrag selbst.
--
-- Die Tabelle ändert sich jährlich. Neue Sätze kommen als neue Zeilen mit
-- neuem valid_from dazu (eigene Migration), die alten bleiben: Jeder Tag
-- wird mit dem Satz gerechnet, der damals galt (lib/travelCosts.ts).
create table if not exists public.travel_cost_rates (
  country text not null,
  valid_from date not null default date '2026-01-01',
  day_rate numeric(8, 2) not null check (day_rate >= 0),
  night_rate numeric(8, 2) check (night_rate is null or night_rate >= 0),
  updated_at timestamptz not null default now(),
  primary key (country, valid_from)
);

-- Für eine frühere Fassung dieser Migration ohne valid_from: Spalte
-- nachziehen und den Schlüssel auf (Land, gültig ab) umstellen.
alter table public.travel_cost_rates
  add column if not exists valid_from date not null default date '2026-01-01';
alter table public.travel_cost_rates drop constraint if exists travel_cost_rates_pkey;
alter table public.travel_cost_rates
  add constraint travel_cost_rates_pkey primary key (country, valid_from);

-- do nothing: Ein zweiter Lauf überschreibt keine inzwischen geänderten Sätze.
insert into public.travel_cost_rates (country, valid_from, day_rate, night_rate) values
  ('Österreich', date '2026-01-01', 27.60, 15.00),
  ('Albanien', date '2026-01-01', 23.62, 17.54),
  ('Belarus', date '2026-01-01', 31.02, 25.94),
  ('Belgien', date '2026-01-01', 29.80, 18.98),
  ('Bosnien-Herzegowina', date '2026-01-01', 25.94, 19.75),
  ('Bulgarien', date '2026-01-01', 25.94, 18.98),
  ('Dänemark', date '2026-01-01', 34.88, 34.88),
  ('Deutschland', date '2026-01-01', 29.80, 23.62),
  ('Estland', date '2026-01-01', 31.02, 25.94),
  ('Finnland', date '2026-01-01', 34.88, 34.88),
  ('Frankreich', date '2026-01-01', 27.48, 20.19),
  ('Griechenland', date '2026-01-01', 24.06, 19.75),
  ('Großbritannien', date '2026-01-01', 31.02, 30.57),
  ('Irland', date '2026-01-01', 31.02, 27.91),
  ('Island', date '2026-01-01', 32.01, 26.49),
  ('Italien', date '2026-01-01', 30.14, 23.62),
  ('Kroatien', date '2026-01-01', 25.94, 19.75),
  ('Lettland', date '2026-01-01', 31.02, 25.94),
  ('Liechtenstein', date '2026-01-01', 23.29, 15.45),
  ('Litauen', date '2026-01-01', 31.02, 25.94),
  ('Luxemburg', date '2026-01-01', 29.80, 18.98),
  ('Malta', date '2026-01-01', 25.27, 25.27),
  ('Moldau', date '2026-01-01', 31.02, 25.94),
  ('Niederlande', date '2026-01-01', 29.80, 23.62),
  ('Norwegen', date '2026-01-01', 36.08, 34.88),
  ('Polen', date '2026-01-01', 27.48, 21.19),
  ('Portugal', date '2026-01-01', 23.62, 18.98),
  ('Rumänien', date '2026-01-01', 31.02, 22.84),
  ('Russland', date '2026-01-01', 31.02, 25.94),
  ('Schweden', date '2026-01-01', 36.08, 34.88),
  ('Schweiz', date '2026-01-01', 31.02, 27.48),
  ('Slowakei', date '2026-01-01', 23.62, 13.47),
  ('Slowenien', date '2026-01-01', 25.94, 19.75),
  ('Spanien', date '2026-01-01', 28.92, 25.72),
  ('Tschechien', date '2026-01-01', 25.94, 20.42),
  ('Türkei', date '2026-01-01', 25.94, 30.57),
  ('Ukraine', date '2026-01-01', 31.02, 25.94),
  ('Ungarn', date '2026-01-01', 22.40, 22.40),
  ('Zypern', date '2026-01-01', 24.06, 25.72)
on conflict (country, valid_from) do nothing;

-- Die frühere Fassung kannte die Nächtigung in Italien nicht. Nur ergänzen,
-- nie einen inzwischen gesetzten Wert überschreiben.
update public.travel_cost_rates
   set night_rate = 23.62
 where country = 'Italien' and valid_from = date '2026-01-01' and night_rate is null;

alter table public.travel_cost_rates enable row level security;

drop policy if exists "Authenticated can read travel cost rates" on public.travel_cost_rates;
create policy "Authenticated can read travel cost rates"
  on public.travel_cost_rates for select
  to authenticated
  using ((select public.app_role()) in ('boss', 'driver'));

drop policy if exists "Boss can manage travel cost rates" on public.travel_cost_rates;
create policy "Boss can manage travel cost rates"
  on public.travel_cost_rates for all
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

revoke all on table public.travel_cost_rates from anon;
grant select, insert, update, delete on table public.travel_cost_rates to authenticated;

-- --- 2. Einträge ----------------------------------------------------------------
create table if not exists public.travel_cost_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- on delete set null: Wird der Fahrer gelöscht, bleiben seine Reisekosten
  -- für die Abrechnung erhalten (wie bei der Tankliste,
  -- 20261118120000_keep_history_when_deleting_driver.sql).
  driver_id uuid references auth.users (id) on delete set null default auth.uid(),
  -- Benutzername beim Anlegen, damit die Excel auch nach dem Löschen des
  -- Kontos weiß, wessen Blatt es ist. Setzt der Trigger unten.
  driver_name text not null default '',
  license_plate text not null default '',

  entry_date date not null,
  -- Uhrzeiten wie auf dem Zettel, 'HH:MM'. "bis 00:00" heißt Mitternacht.
  inland_from text,
  inland_until text,
  border text not null default '',
  country text not null default '',
  abroad_from text,
  abroad_until text,

  -- Vom Chef gesetzte Beträge, null = berechnen.
  amount_inland numeric(10, 2),
  amount_abroad numeric(10, 2),
  amount_night_abroad numeric(10, 2),
  amount_night_inland numeric(10, 2),

  constraint travel_cost_entries_time_format check (
    (inland_from is null or inland_from ~ '^([01][0-9]|2[0-4]):[0-5][0-9]$')
    and (inland_until is null or inland_until ~ '^([01][0-9]|2[0-4]):[0-5][0-9]$')
    and (abroad_from is null or abroad_from ~ '^([01][0-9]|2[0-4]):[0-5][0-9]$')
    and (abroad_until is null or abroad_until ~ '^([01][0-9]|2[0-4]):[0-5][0-9]$')
  ),
  -- von und bis nur gemeinsam, und mindestens ein Abschnitt.
  constraint travel_cost_entries_pairs check (
    (inland_from is null) = (inland_until is null)
    and (abroad_from is null) = (abroad_until is null)
    and (inland_from is not null or abroad_from is not null)
  ),
  constraint travel_cost_entries_country check (
    abroad_from is null or length(btrim(country)) > 0
  ),
  constraint travel_cost_entries_amounts check (
    coalesce(amount_inland, 0) >= 0
    and coalesce(amount_abroad, 0) >= 0
    and coalesce(amount_night_abroad, 0) >= 0
    and coalesce(amount_night_inland, 0) >= 0
  )
);

create index if not exists travel_cost_entries_driver_date_idx
  on public.travel_cost_entries (driver_id, entry_date);
create index if not exists travel_cost_entries_date_idx
  on public.travel_cost_entries (entry_date);

-- --- 3. Name und Zeitstempel ----------------------------------------------------
-- security definer, weil Clients auth.users nicht lesen dürfen. Der Name ist
-- der Teil der synthetischen E-Mail vor dem @ (lib/username.ts).
create or replace function public.travel_cost_entries_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    select coalesce(split_part(u.email, '@', 1), '')
      into new.driver_name
      from auth.users u
     where u.id = new.driver_id;
    new.driver_name := coalesce(new.driver_name, '');
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists travel_cost_entries_before_write on public.travel_cost_entries;
create trigger travel_cost_entries_before_write
  before insert or update on public.travel_cost_entries
  for each row execute function public.travel_cost_entries_before_write();

-- --- 4. Rechte ------------------------------------------------------------------
alter table public.travel_cost_entries enable row level security;

drop policy if exists "Boss can read all travel costs" on public.travel_cost_entries;
create policy "Boss can read all travel costs"
  on public.travel_cost_entries for select
  to authenticated
  using ((select public.app_role()) = 'boss');

drop policy if exists "Driver can read own travel costs" on public.travel_cost_entries;
create policy "Driver can read own travel costs"
  on public.travel_cost_entries for select
  to authenticated
  using ((select public.app_role()) = 'driver' and driver_id = (select auth.uid()));

-- Der Fahrer legt nur eigene Einträge an, und ohne Beträge.
drop policy if exists "Driver can insert own travel costs" on public.travel_cost_entries;
create policy "Driver can insert own travel costs"
  on public.travel_cost_entries for insert
  to authenticated
  with check (
    (select public.app_role()) = 'driver'
    and driver_id = (select auth.uid())
    and amount_inland is null
    and amount_abroad is null
    and amount_night_abroad is null
    and amount_night_inland is null
  );

drop policy if exists "Boss can update travel costs" on public.travel_cost_entries;
create policy "Boss can update travel costs"
  on public.travel_cost_entries for update
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- Drei Tage ab dem Erfassen, wie bei der Tankliste.
drop policy if exists "Driver can update own recent travel costs" on public.travel_cost_entries;
create policy "Driver can update own recent travel costs"
  on public.travel_cost_entries for update
  to authenticated
  using (
    (select public.app_role()) = 'driver'
    and driver_id = (select auth.uid())
    and created_at > now() - interval '3 days'
  )
  with check (
    (select public.app_role()) = 'driver'
    and driver_id = (select auth.uid())
  );

drop policy if exists "Boss can delete travel costs" on public.travel_cost_entries;
create policy "Boss can delete travel costs"
  on public.travel_cost_entries for delete
  to authenticated
  using ((select public.app_role()) = 'boss');

drop policy if exists "Driver can delete own recent travel costs" on public.travel_cost_entries;
create policy "Driver can delete own recent travel costs"
  on public.travel_cost_entries for delete
  to authenticated
  using (
    (select public.app_role()) = 'driver'
    and driver_id = (select auth.uid())
    and created_at > now() - interval '3 days'
  );

revoke all on table public.travel_cost_entries from anon;
revoke update on table public.travel_cost_entries from authenticated;
grant select, insert, delete on table public.travel_cost_entries to authenticated;
grant update (
  entry_date, license_plate, inland_from, inland_until,
  border, country, abroad_from, abroad_until
) on public.travel_cost_entries to authenticated;

-- --- 5. Beträge setzen (nur Chef) -----------------------------------------------
-- null heißt jeweils "wieder berechnen".
create or replace function public.set_travel_cost_amounts(
  entry_id uuid,
  amount_inland numeric,
  amount_abroad numeric,
  amount_night_abroad numeric,
  amount_night_inland numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.app_role(), '') <> 'boss' then
    raise exception 'Nur der Chef kann Reisekosten ändern'
      using errcode = 'insufficient_privilege';
  end if;

  update public.travel_cost_entries t
     set amount_inland = set_travel_cost_amounts.amount_inland,
         amount_abroad = set_travel_cost_amounts.amount_abroad,
         amount_night_abroad = set_travel_cost_amounts.amount_night_abroad,
         amount_night_inland = set_travel_cost_amounts.amount_night_inland
   where t.id = entry_id;

  if not found then
    raise exception 'Reisekosten-Eintrag nicht gefunden' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke all on function public.set_travel_cost_amounts(uuid, numeric, numeric, numeric, numeric) from public;
revoke all on function public.set_travel_cost_amounts(uuid, numeric, numeric, numeric, numeric) from anon;
grant execute on function public.set_travel_cost_amounts(uuid, numeric, numeric, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
