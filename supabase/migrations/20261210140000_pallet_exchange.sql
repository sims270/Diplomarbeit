-- Tauschpaletten (nur Europaletten).
--
-- Der Chef hakt am Auftrag an, ob Paletten getauscht werden. Dann trägt der
-- Fahrer (eigener oder fremder) ein, wie viele er getauscht hat, oder
-- "keine getauscht" (0). Abschließen kann er den Auftrag erst danach. Auf
-- der Rechnung wird daraus die Zusatzzeile "10 Stk. Europaletten getauscht"
-- (Edge Function export-invoice).
--
-- Fehlerkennungen, die die App übersetzt:
--   PALLETS_INVALID        Anzahl fehlt oder liegt nicht zwischen 0 und 99
--   PALLETS_NOT_ALLOWED    Auftrag nicht gefunden, nicht zugewiesen, schon
--                          erledigt oder ohne Tauschpaletten
--   ORDER_PALLETS_MISSING  Abschließen, bevor die Anzahl eingetragen ist
--
-- Ersetzt complete_order (neueste Fassung 20261119130000_complete_order_once.sql),
-- complete_external_order (20260915130000_external_driver_access.sql) und
-- get_my_external_orders (20261207100000_order_date_ranges.sql) sowie
-- convert_external_to_own_order und convert_own_to_external_order
-- (20261207120000_separate_order_numbers.sql).
-- Mehrfach ausführbar.

-- --- 1. Spalten ---------------------------------------------------------------
-- pallet_exchange: der Haken des Chefs. pallets_exchanged: die Anzahl,
-- 0 = keine getauscht, null = noch nicht eingetragen.
alter table public.orders
  add column if not exists pallet_exchange boolean not null default false,
  add column if not exists pallets_exchanged smallint;

alter table public.external_orders
  add column if not exists pallet_exchange boolean not null default false,
  add column if not exists pallets_exchanged smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_pallets_exchanged_range') then
    alter table public.orders
      add constraint orders_pallets_exchanged_range
      check (pallets_exchanged between 0 and 99);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'external_orders_pallets_exchanged_range') then
    alter table public.external_orders
      add constraint external_orders_pallets_exchanged_range
      check (pallets_exchanged between 0 and 99);
  end if;
end;
$$;

-- --- 2. Anzahl eintragen: eigener Auftrag --------------------------------------
-- Fahrer haben auf orders kein UPDATE, deshalb eine Funktion. Der Fahrer nur
-- bei seinem offenen Auftrag, der Chef jederzeit (zum Korrigieren).
create or replace function public.set_order_pallets(order_id uuid, p_count integer)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := public.app_role();
  updated public.orders;
begin
  if p_count is null or p_count < 0 or p_count > 99 then
    raise exception 'PALLETS_INVALID' using errcode = 'check_violation';
  end if;

  update public.orders o
     set pallets_exchanged = p_count,
         updated_at = now()
   where o.id = set_order_pallets.order_id
     and o.pallet_exchange
     and (
       v_role = 'boss'
       or (v_role = 'driver' and o.assigned_to = auth.uid() and o.status <> 'completed')
     )
  returning o.* into updated;

  if not found then
    raise exception 'PALLETS_NOT_ALLOWED' using errcode = 'insufficient_privilege';
  end if;

  return updated;
end;
$$;

revoke all on function public.set_order_pallets(uuid, integer) from public;
revoke all on function public.set_order_pallets(uuid, integer) from anon;
grant execute on function public.set_order_pallets(uuid, integer) to authenticated;

-- --- 3. Anzahl eintragen: Fremdauftrag ------------------------------------------
-- Gibt nichts zurück: Der fremde Fahrer darf die ganze Zeile nicht sehen
-- (Preise), er lädt danach über get_my_external_orders neu.
create or replace function public.set_external_order_pallets(order_id uuid, p_count integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := public.app_role();
begin
  if p_count is null or p_count < 0 or p_count > 99 then
    raise exception 'PALLETS_INVALID' using errcode = 'check_violation';
  end if;

  update public.external_orders e
     set pallets_exchanged = p_count,
         updated_at = now()
   where e.id = set_external_order_pallets.order_id
     and e.pallet_exchange
     and (
       v_role = 'boss'
       or (
         v_role = 'external_driver'
         and public.has_active_external_access()
         and e.assigned_external_user_id = auth.uid()
         and e.status <> 'completed'
       )
     );

  if not found then
    raise exception 'PALLETS_NOT_ALLOWED' using errcode = 'insufficient_privilege';
  end if;
end;
$$;

revoke all on function public.set_external_order_pallets(uuid, integer) from public;
revoke all on function public.set_external_order_pallets(uuid, integer) from anon;
grant execute on function public.set_external_order_pallets(uuid, integer) to authenticated;

-- --- 4. complete_order: erst mit eingetragenen Tauschpaletten --------------------
-- Unverändert aus 20261119130000_complete_order_once.sql bis auf die Prüfung
-- ORDER_PALLETS_MISSING.
create or replace function public.complete_order(
  order_id uuid,
  start_odometer integer default null,
  loading_odometer integer default null,
  unloading_odometer integer default null
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  updated public.orders;
  vorhandene public.orders;
  ist_komplett boolean;
begin
  -- Parameter heißen wie die Spalten und werden deshalb immer als
  -- complete_order.<name> angesprochen, Spalten über den Tabellenalias o.
  -- for update: Zwei gleichzeitige Aufrufe dürfen nicht beide durchkommen.
  select o.* into vorhandene
    from public.orders o
   where o.id = complete_order.order_id
     and o.assigned_to = auth.uid()
   for update;

  if not found then
    raise exception 'Auftrag nicht gefunden oder nicht diesem Fahrer zugewiesen'
      using errcode = 'insufficient_privilege';
  end if;

  if vorhandene.status = 'completed' then
    raise exception 'ORDER_ALREADY_COMPLETED' using errcode = 'check_violation';
  end if;

  if vorhandene.pallet_exchange and vorhandene.pallets_exchanged is null then
    raise exception 'ORDER_PALLETS_MISSING' using errcode = 'check_violation';
  end if;

  ist_komplett := vorhandene.cargo_type = 'komplett';

  if ist_komplett then
    if complete_order.start_odometer is null
       or complete_order.loading_odometer is null
       or complete_order.unloading_odometer is null then
      raise exception 'Bei einer Komplettladung sind alle drei Kilometerstände anzugeben'
        using errcode = 'check_violation';
    end if;

    if complete_order.start_odometer < 0
       or complete_order.start_odometer > complete_order.loading_odometer
       or complete_order.loading_odometer > complete_order.unloading_odometer then
      raise exception 'Kilometerstände müssen Start ≤ Laden ≤ Abladen sein'
        using errcode = 'check_violation';
    end if;

    if complete_order.unloading_odometer::bigint - complete_order.start_odometer::bigint > 10000 then
      raise exception 'ORDER_KM_TOO_HIGH' using errcode = 'check_violation';
    end if;
  end if;

  update public.orders o
     set status = 'completed',
         completed_at = now(),
         updated_at = now(),
         -- Beim Beilader bleibt alles null, auch wenn die App etwas
         -- mitschickt.
         start_odometer = case when ist_komplett then complete_order.start_odometer else null end,
         loading_odometer = case when ist_komplett then complete_order.loading_odometer else null end,
         unloading_odometer = case when ist_komplett then complete_order.unloading_odometer else null end,
         empty_km = case when ist_komplett
                         then complete_order.loading_odometer - complete_order.start_odometer
                         else null end,
         freight_km = case when ist_komplett
                           then complete_order.unloading_odometer - complete_order.loading_odometer
                           else null end
   where o.id = complete_order.order_id
     and o.assigned_to = auth.uid()
  returning o.* into updated;

  return updated;
end;
$$;

revoke all on function public.complete_order(uuid, integer, integer, integer) from public;
revoke all on function public.complete_order(uuid, integer, integer, integer) from anon;
grant execute on function public.complete_order(uuid, integer, integer, integer) to authenticated;

-- --- 5. complete_external_order: ebenso ------------------------------------------
-- Wie in 20260915130000_external_driver_access.sql, jetzt mit vorheriger
-- Prüfung der Tauschpaletten.
create or replace function public.complete_external_order(order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pallet_exchange boolean;
  v_pallets smallint;
begin
  if not public.has_active_external_access() then
    raise exception 'Zugang abgelaufen oder keine Berechtigung'
      using errcode = 'insufficient_privilege';
  end if;

  select e.pallet_exchange, e.pallets_exchanged
    into v_pallet_exchange, v_pallets
    from public.external_orders e
   where e.id = complete_external_order.order_id
     and e.assigned_external_user_id = auth.uid()
     and e.status <> 'completed'
   for update;

  if not found then
    raise exception 'Auftrag nicht gefunden, nicht zugewiesen oder schon erledigt'
      using errcode = 'insufficient_privilege';
  end if;

  if v_pallet_exchange and v_pallets is null then
    raise exception 'ORDER_PALLETS_MISSING' using errcode = 'check_violation';
  end if;

  update public.external_orders e
     set status = 'completed',
         completed_at = now(),
         updated_at = now()
   where e.id = complete_external_order.order_id
     and e.assigned_external_user_id = auth.uid()
     and e.status <> 'completed';
end;
$$;

revoke all on function public.complete_external_order(uuid) from public;
revoke all on function public.complete_external_order(uuid) from anon;
grant execute on function public.complete_external_order(uuid) to authenticated;

-- --- 6. get_my_external_orders: mit Tauschpaletten --------------------------------
-- Neueste Fassung aus 20261207100000_order_date_ranges.sql plus die zwei
-- Spalten. Die Rückgabe ändert sich, deshalb vorher löschen.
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
  confirmed_via text,
  pallet_exchange boolean,
  pallets_exchanged smallint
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
         e.confirmed_at, e.confirmed_via,
         e.pallet_exchange, e.pallets_exchanged
    from public.external_orders e
   where e.assigned_external_user_id = auth.uid()
     and public.has_active_external_access()
   order by e.loading_date nulls last, e.created_at;
$$;

revoke all on function public.get_my_external_orders() from public;
revoke all on function public.get_my_external_orders() from anon;
grant execute on function public.get_my_external_orders() to authenticated;

-- --- 7. Umwandeln: Haken "Tauschpaletten" mitnehmen ------------------------------
-- Neueste Fassungen aus 20261207120000_separate_order_numbers.sql, nur um
-- pallet_exchange ergänzt. Die Anzahl (pallets_exchanged) geht bewusst nicht
-- mit: Umgewandelt werden nur offene Aufträge, und den Tausch trägt der neue
-- Fahrer bzw. Frächter ein.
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
      id, created_at, updated_at, created_by, status,
      loading_date, loading_date_until, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      reference_number,
      unloading_date, unloading_date_until, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr, pallet_exchange
    ) values (
      v.id, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_date_until, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.loading_number, ''),
      v.unloading_date, v.unloading_date_until, v.unloading_time_from, v.unloading_time_until,
      v.unloading_company, v.unloading_address,
      coalesce(v.extra_loading_stops, '[]'::jsonb), coalesce(v.extra_unloading_stops, '[]'::jsonb),
      coalesce(v.credit_note, false),
      v.client_company, v.client_address, v.cmr, v.pallet_exchange
    );
  exception when unique_violation then
    -- Nur möglich, wenn der Chef die nächste Nummer schon von Hand vergeben hat.
    raise exception 'Die nächste Transportnummer ist schon von Hand vergeben. Bitte erneut versuchen.'
      using errcode = 'unique_violation';
  end;

  if v.customer_price is not null then
    insert into public.order_prices (order_id, preis) values (v.id, v.customer_price);
  end if;

  delete from public.external_orders where id = p_order_id;
end;
$$;

-- --- 4. Eigener Auftrag wird Fremdauftrag ------------------------------------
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
      id, created_at, updated_at, created_by, status,
      loading_date, loading_date_until, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      loading_number,
      unloading_date, unloading_date_until, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr, customer_price, pallet_exchange
    ) values (
      v.id, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_date_until, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.reference_number, ''),
      v.unloading_date, v.unloading_date_until, v.unloading_time_from, v.unloading_time_until,
      v.unloading_company, v.unloading_address,
      coalesce(v.extra_loading_stops, '[]'::jsonb), coalesce(v.extra_unloading_stops, '[]'::jsonb),
      coalesce(v.credit_note, false),
      v.client_company, v.client_address, v.cmr,
      (select p.preis from public.order_prices p where p.order_id = v.id),
      v.pallet_exchange
    );
  exception when unique_violation then
    -- Nur möglich, wenn der Chef die nächste Nummer schon von Hand vergeben hat.
    raise exception 'Die nächste Transportnummer ist schon von Hand vergeben. Bitte erneut versuchen.'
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

notify pgrst, 'reload schema';
