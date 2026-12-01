-- PKW der Firma — nur wegen des Pickerls.
--
-- Die PKW tauchen in keiner Tankliste, Umsatzliste oder Fahrer-Auswahl auf.
-- Der Chef führt sie nur, um rechtzeitig ans Pickerl erinnert zu werden,
-- wie bei den Aufliegern (20261005120000_create_trailers.sql), nur ohne
-- Genehmigungen. Deshalb eine eigene Tabelle und nicht license_plates:
-- An license_plates hängen Tankungen, Kilometerstand und Umsatzliste.
--
-- Das Kennzeichen ist nicht eindeutig (Wechselkennzeichen wie bei den
-- Aufliegern); die App verlangt dann eine unterscheidende Beschreibung.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create table if not exists public.cars (
  id uuid primary key default gen_random_uuid(),
  plate text not null,
  description text,
  year_built integer,
  pickerl_due_date date,
  created_at timestamptz not null default now()
);

-- Falls die Tabelle schon ohne diese Spalten angelegt wurde.
alter table public.cars
  add column if not exists year_built integer;

-- Wie lange das nächste Pickerl gilt: beim PKW je nach Alter 4, 2 oder
-- 1 Jahr. Der Chef wählt es beim Fahrzeug, "Pickerl erledigt" rechnet damit.
alter table public.cars
  add column if not exists pickerl_validity_years integer not null default 1;

alter table public.cars drop constraint if exists cars_pickerl_validity_years_check;
alter table public.cars
  add constraint cars_pickerl_validity_years_check
  check (pickerl_validity_years between 1 and 5);

alter table public.cars enable row level security;

revoke all on table public.cars from anon;
grant select, insert, update, delete on table public.cars to authenticated;

-- Nur der Chef — die Rolle aus public.profiles.
drop policy if exists "Boss manages cars" on public.cars;
create policy "Boss manages cars"
  on public.cars for all
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

notify pgrst, 'reload schema';
