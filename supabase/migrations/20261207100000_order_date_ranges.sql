-- Lade- und Entladezeitraum statt nur eines Tages: "laden 08.12.–09.12.,
-- entladen 12.12.–13.12.". Das bisherige Datum bleibt der erste Tag (Sortierung,
-- Filter, Umsatzliste und Rechnung laufen weiter darüber), *_date_until ist der
-- letzte Tag. Leer = ein einzelner Tag wie bisher; alte Aufträge bleiben gleich.
--
-- Zusatzstopps brauchen keine Spalte: Sie stehen als JSON in
-- extra_loading_stops/extra_unloading_stops und bekommen dort "dateUntil"
-- (lib/extraStops.ts).
--
-- Mehrfach ausführbar.

-- --- 1. Spalten ----------------------------------------------------------------
alter table public.orders
  add column if not exists loading_date_until date,
  add column if not exists unloading_date_until date;

alter table public.external_orders
  add column if not exists loading_date_until date,
  add column if not exists unloading_date_until date;

-- "bis" nie vor "von".
alter table public.orders drop constraint if exists orders_loading_date_range;
alter table public.orders add constraint orders_loading_date_range
  check (loading_date_until is null or loading_date is null or loading_date_until >= loading_date);
alter table public.orders drop constraint if exists orders_unloading_date_range;
alter table public.orders add constraint orders_unloading_date_range
  check (unloading_date_until is null or unloading_date is null or unloading_date_until >= unloading_date);

alter table public.external_orders drop constraint if exists external_orders_loading_date_range;
alter table public.external_orders add constraint external_orders_loading_date_range
  check (loading_date_until is null or loading_date is null or loading_date_until >= loading_date);
alter table public.external_orders drop constraint if exists external_orders_unloading_date_range;
alter table public.external_orders add constraint external_orders_unloading_date_range
  check (unloading_date_until is null or unloading_date is null or unloading_date_until >= unloading_date);

-- Umwandeln (neueste Fassung aus 20261201120000_credit_notes.sql) nimmt den
-- Zeitraum mit, sonst ginge er beim Umwandeln verloren.
-- --- 2. Fremdauftrag wird eigener Auftrag ------------------------------------
create or replace function public.convert_external_to_own_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.external_orders%rowtype;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Aufträge umwandeln'
      using errcode = 'insufficient_privilege';
  end if;

  -- Sperrt die Zeile, damit der fremde Fahrer nicht gleichzeitig abschließt.
  select * into v from public.external_orders where id = p_order_id for update;

  if not found then
    raise exception 'Auftrag nicht gefunden' using errcode = 'no_data_found';
  end if;

  if v.status = 'completed'
     or exists (select 1 from public.invoice_items where external_order_id = p_order_id) then
    raise exception 'Erledigte Aufträge lassen sich nicht mehr umwandeln'
      using errcode = 'check_violation';
  end if;

  begin
    insert into public.orders (
      id, order_nr, created_at, updated_at, created_by, status,
      loading_date, loading_date_until, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      reference_number,
      unloading_date, unloading_date_until, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr
    ) values (
      v.id, v.order_nr, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_date_until, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.loading_number, ''),
      v.unloading_date, v.unloading_date_until, v.unloading_time_from, v.unloading_time_until,
      v.unloading_company, v.unloading_address,
      coalesce(v.extra_loading_stops, '[]'::jsonb), coalesce(v.extra_unloading_stops, '[]'::jsonb),
      coalesce(v.credit_note, false),
      v.client_company, v.client_address, v.cmr
    );
  exception when unique_violation then
    raise exception 'Die Transportnummer % ist bei den eigenen Aufträgen schon vergeben. Bitte zuerst im Fremdauftrag ändern.', v.order_nr
      using errcode = 'unique_violation';
  end;

  if v.customer_price is not null then
    insert into public.order_prices (order_id, preis) values (v.id, v.customer_price);
  end if;

  delete from public.external_orders where id = p_order_id;
end;
$$;

-- --- 3. Eigener Auftrag wird Fremdauftrag ------------------------------------
-- Frachtführer und Frachtrate bleiben leer: Die trägt der Chef gleich danach
-- im Formular des Fremdauftrags ein.
create or replace function public.convert_own_to_external_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.orders%rowtype;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Aufträge umwandeln'
      using errcode = 'insufficient_privilege';
  end if;

  -- Sperrt die Zeile, damit der Fahrer nicht gleichzeitig abschließt.
  select * into v from public.orders where id = p_order_id for update;

  if not found then
    raise exception 'Auftrag nicht gefunden' using errcode = 'no_data_found';
  end if;

  if v.status = 'completed'
     or exists (select 1 from public.invoice_items where order_id = p_order_id) then
    raise exception 'Erledigte Aufträge lassen sich nicht mehr umwandeln'
      using errcode = 'check_violation';
  end if;

  begin
    insert into public.external_orders (
      id, order_nr, created_at, updated_at, created_by, status,
      loading_date, loading_date_until, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      loading_number,
      unloading_date, unloading_date_until, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr, customer_price
    ) values (
      v.id, v.order_nr, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_date_until, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.reference_number, ''),
      v.unloading_date, v.unloading_date_until, v.unloading_time_from, v.unloading_time_until,
      v.unloading_company, v.unloading_address,
      coalesce(v.extra_loading_stops, '[]'::jsonb), coalesce(v.extra_unloading_stops, '[]'::jsonb),
      coalesce(v.credit_note, false),
      v.client_company, v.client_address, v.cmr,
      (select p.preis from public.order_prices p where p.order_id = v.id)
    );
  exception when unique_violation then
    raise exception 'Die Transportnummer % ist bei den Fremdaufträgen schon vergeben. Bitte zuerst im Auftrag ändern.', v.order_nr
      using errcode = 'unique_violation';
  end;

  -- order_prices fällt per on delete cascade mit weg.
  delete from public.orders where id = p_order_id;
end;
$$;

revoke all on function public.convert_external_to_own_order(uuid) from public;
revoke all on function public.convert_external_to_own_order(uuid) from anon;
grant execute on function public.convert_external_to_own_order(uuid) to authenticated;

revoke all on function public.convert_own_to_external_order(uuid) from public;
revoke all on function public.convert_own_to_external_order(uuid) from anon;
grant execute on function public.convert_own_to_external_order(uuid) to authenticated;


-- --- 4. Fremder Fahrer: seine Aufträge, jetzt mit Zeitraum ---------------------
-- (neueste Fassung aus 20261201110000_extra_stops.sql; die Rückgabe ändert
-- sich, deshalb vorher löschen)
drop function if exists public.get_my_external_orders();

create or replace function public.get_my_external_orders()
returns table (
  id uuid,
  order_nr text,
  status text,
  completed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  loading_date date,
  loading_date_until date,
  loading_time_from text,
  loading_time_until text,
  loading_company text,
  loading_address text,
  loading_number text,
  cargo_description text,
  loading_meters text,
  unloading_date date,
  unloading_date_until date,
  unloading_time_from text,
  unloading_time_until text,
  unloading_company text,
  unloading_address text,
  extra_loading_stops jsonb,
  extra_unloading_stops jsonb,
  vehicle_type text,
  notes text,
  license_plate text,
  driver_name text,
  confirmed_at timestamptz,
  confirmed_via text
)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.order_nr, e.status, e.completed_at, e.created_at, e.updated_at,
         e.loading_date, e.loading_date_until, e.loading_time_from, e.loading_time_until,
         e.loading_company, e.loading_address, e.loading_number,
         e.cargo_description, e.loading_meters,
         e.unloading_date, e.unloading_date_until, e.unloading_time_from, e.unloading_time_until,
         e.unloading_company, e.unloading_address,
         e.extra_loading_stops, e.extra_unloading_stops,
         e.vehicle_type, e.notes, e.license_plate, e.driver_name,
         e.confirmed_at, e.confirmed_via
    from public.external_orders e
   where e.assigned_external_user_id = auth.uid()
     and public.has_active_external_access()
   order by e.loading_date nulls last, e.created_at;
$$;

revoke all on function public.get_my_external_orders() from public;
revoke all on function public.get_my_external_orders() from anon;
grant execute on function public.get_my_external_orders() to authenticated;

notify pgrst, 'reload schema';
