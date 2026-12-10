-- Transportnummer erst beim Zuweisen, Storno statt Lücke.
--
-- Aufträge werden oft zwei Wochen vor dem Zuweisen angelegt. Die Nummer soll
-- erst vergeben werden, wenn der Auftrag einem Fahrer (eigene Aufträge) bzw.
-- einem Fremdfahrer-Zugang (Fremdaufträge) zugewiesen wird — dann entsteht
-- in der App auch das PDF. Bis dahin ist order_nr leer ("Ohne Nr.").
--
-- * Vergeben wird beim Zuweisen und spätestens beim Erledigen (für die
--   Rechnung). Ein Fahrerwechsel ändert die Nummer nicht.
-- * Eine von Hand eingetippte Nummer gilt weiter sofort.
-- * Verschwindet ein Auftrag mit Nummer (Löschen oder Umwandeln), bleibt die
--   Nummer als Storno in public.cancelled_order_numbers stehen und wird nie
--   wieder vergeben, auch nicht von Hand.
--
-- Bestehende Aufträge behalten ihre Nummern. Mehrfach ausführbar.

-- --- 1. Liste der stornierten Nummern ----------------------------------------
create table if not exists public.cancelled_order_numbers (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('own', 'external')),
  order_nr text not null,
  -- Kein Fremdschlüssel: Der Auftrag ist ja weg. Beim Umwandeln behält er
  -- seine id, darüber findet die App die neue Nummer.
  order_id uuid not null,
  reason text not null check (reason in ('deleted', 'converted')),
  -- Aus dem Auftrag, damit der Storno in der Liste an derselben Stelle und
  -- im selben Zeitraum steht.
  order_created_at timestamptz,
  loading_date date,
  loading_date_until date,
  unloading_date date,
  unloading_date_until date,
  loading_company text,
  unloading_company text,
  cancelled_at timestamptz not null default now(),
  cancelled_by uuid default auth.uid()
);

create unique index if not exists cancelled_order_numbers_kind_nr_key
  on public.cancelled_order_numbers (kind, order_nr);

alter table public.cancelled_order_numbers enable row level security;

-- Nur lesen, und nur der Chef. Geschrieben wird ausschließlich über die
-- Trigger unten (security definer); ändern oder löschen kann niemand.
drop policy if exists "Boss can read cancelled order numbers" on public.cancelled_order_numbers;
create policy "Boss can read cancelled order numbers"
  on public.cancelled_order_numbers for select
  to authenticated
  using ((select public.app_role()) = 'boss');

revoke all on public.cancelled_order_numbers from anon;
grant select on public.cancelled_order_numbers to authenticated;

-- --- 2. Nummer darf leer sein ------------------------------------------------
-- Der Unique-Constraint bleibt: Postgres lässt beliebig viele leere Werte zu.
alter table public.orders alter column order_nr drop not null;
alter table public.orders alter column order_nr drop default;
alter table public.external_orders alter column order_nr drop not null;
alter table public.external_orders alter column order_nr drop default;

-- --- 3. Nächste freie Nummer --------------------------------------------------
-- Überspringt Nummern, die schon jemand von Hand vergeben hat oder die
-- storniert sind. Die beiden Listen zählen getrennt
-- (20261207120000_separate_order_numbers.sql).
create or replace function public.next_order_nr(p_kind text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
begin
  loop
    if p_kind = 'own' then
      v := nextval('public.order_nr_seq')::text;
      exit when not exists (select 1 from public.orders where order_nr = v)
        and not exists (
          select 1 from public.cancelled_order_numbers c where c.kind = 'own' and c.order_nr = v
        );
    else
      v := nextval('public.external_order_nr_seq')::text;
      exit when not exists (select 1 from public.external_orders where order_nr = v)
        and not exists (
          select 1 from public.cancelled_order_numbers c where c.kind = 'external' and c.order_nr = v
        );
    end if;
  end loop;

  return v;
end;
$$;

revoke all on function public.next_order_nr(text) from public;
revoke all on function public.next_order_nr(text) from anon;
revoke all on function public.next_order_nr(text) from authenticated;

-- --- 4. Trigger: Nummer beim Zuweisen ----------------------------------------
create or replace function public.assign_order_nr()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := case tg_table_name when 'orders' then 'own' else 'external' end;
  v_assigned boolean;
begin
  if new.order_nr is not null and btrim(new.order_nr) = '' then
    new.order_nr := null;
  end if;

  -- Getrennte Zweige: Ein Ausdruck mit beiden Spaltennamen scheiterte an
  -- der Tabelle, der eine davon fehlt.
  if tg_table_name = 'orders' then
    v_assigned := new.assigned_to is not null;
  else
    v_assigned := new.assigned_external_user_id is not null;
  end if;

  if new.order_nr is null and (v_assigned or new.status = 'completed') then
    new.order_nr := public.next_order_nr(v_kind);
  elsif new.order_nr is not null
     and (tg_op = 'INSERT' or new.order_nr is distinct from old.order_nr)
     and exists (
       select 1 from public.cancelled_order_numbers c
        where c.kind = v_kind and c.order_nr = new.order_nr
     ) then
    -- Von Hand eingetippt, aber storniert.
    raise exception 'ORDER_NR_CANCELLED' using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

revoke all on function public.assign_order_nr() from public;
revoke all on function public.assign_order_nr() from anon;
revoke all on function public.assign_order_nr() from authenticated;

drop trigger if exists orders_assign_order_nr on public.orders;
create trigger orders_assign_order_nr
  before insert or update on public.orders
  for each row execute function public.assign_order_nr();

drop trigger if exists external_orders_assign_order_nr on public.external_orders;
create trigger external_orders_assign_order_nr
  before insert or update on public.external_orders
  for each row execute function public.assign_order_nr();

-- --- 5. Trigger: Storno beim Löschen und Umwandeln ---------------------------
-- Die Umwandlung (Abschnitt 7) setzt vor ihrem delete die Einstellung
-- translog.converting_order, nur für die laufende Transaktion. Daran
-- erkennt der Trigger, dass der Auftrag nicht gelöscht, sondern umgewandelt
-- wurde.
create or replace function public.cancel_order_nr()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.order_nr is null or btrim(old.order_nr) = '' then
    return old;
  end if;

  insert into public.cancelled_order_numbers (
    kind, order_nr, order_id, reason, order_created_at,
    loading_date, loading_date_until, unloading_date, unloading_date_until,
    loading_company, unloading_company
  ) values (
    case tg_table_name when 'orders' then 'own' else 'external' end,
    old.order_nr,
    old.id,
    case when current_setting('translog.converting_order', true) = 'on'
      then 'converted' else 'deleted' end,
    old.created_at,
    old.loading_date, old.loading_date_until, old.unloading_date, old.unloading_date_until,
    old.loading_company, old.unloading_company
  )
  on conflict (kind, order_nr) do nothing;

  return old;
end;
$$;

revoke all on function public.cancel_order_nr() from public;
revoke all on function public.cancel_order_nr() from anon;
revoke all on function public.cancel_order_nr() from authenticated;

drop trigger if exists orders_cancel_order_nr on public.orders;
create trigger orders_cancel_order_nr
  after delete on public.orders
  for each row execute function public.cancel_order_nr();

drop trigger if exists external_orders_cancel_order_nr on public.external_orders;
create trigger external_orders_cancel_order_nr
  after delete on public.external_orders
  for each row execute function public.cancel_order_nr();

-- --- 6. Nummer vorab für einen Fremdauftrag ----------------------------------
-- Für "Neuen Zugang anlegen und zuweisen": Das Anlegen des Zugangs läuft über
-- eine Edge Function und dauert zu lange, als dass der Browser danach noch
-- den Ordner-Dialog für das PDF zeigt. Deshalb zuerst die Nummer, dann das
-- PDF, dann der Zugang. Gibt die (vorhandene oder neue) Nummer zurück.
create or replace function public.reserve_external_order_nr(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Nummern vergeben'
      using errcode = 'insufficient_privilege';
  end if;

  select order_nr into v from public.external_orders where id = p_order_id for update;
  if not found then
    raise exception 'Auftrag nicht gefunden' using errcode = 'no_data_found';
  end if;

  if v is null then
    v := public.next_order_nr('external');
    update public.external_orders set order_nr = v where id = p_order_id;
  end if;

  return v;
end;
$$;

revoke all on function public.reserve_external_order_nr(uuid) from public;
revoke all on function public.reserve_external_order_nr(uuid) from anon;
grant execute on function public.reserve_external_order_nr(uuid) to authenticated;

-- --- 7. Umwandeln: ohne Nummer, alte Nummer als Storno ------------------------
-- Neueste Fassungen aus 20261210140000_pallet_exchange.sql. Neu ist nur
-- set_config vor dem delete. Der neue Auftrag hat keine Nummer mehr aus dem
-- Spalten-Standard, er bekommt sie beim Zuweisen.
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

  if v.customer_price is not null then
    insert into public.order_prices (order_id, preis) values (v.id, v.customer_price);
  end if;

  -- Storno mit Grund "umgewandelt" statt "gelöscht" (Abschnitt 5).
  perform set_config('translog.converting_order', 'on', true);
  delete from public.external_orders where id = p_order_id;
  perform set_config('translog.converting_order', 'off', true);
end;
$$;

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

  -- Storno mit Grund "umgewandelt" statt "gelöscht" (Abschnitt 5).
  -- order_prices fällt per on delete cascade mit weg.
  perform set_config('translog.converting_order', 'on', true);
  delete from public.orders where id = p_order_id;
  perform set_config('translog.converting_order', 'off', true);
end;
$$;

revoke all on function public.convert_external_to_own_order(uuid) from public;
revoke all on function public.convert_external_to_own_order(uuid) from anon;
grant execute on function public.convert_external_to_own_order(uuid) to authenticated;

revoke all on function public.convert_own_to_external_order(uuid) from public;
revoke all on function public.convert_own_to_external_order(uuid) from anon;
grant execute on function public.convert_own_to_external_order(uuid) to authenticated;

notify pgrst, 'reload schema';
