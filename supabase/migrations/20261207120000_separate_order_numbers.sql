-- Getrennte Transportnummern: Eigene Aufträge und Fremdaufträge zählten
-- bisher eine gemeinsame Nummer hoch (order_nr_seq). Ab jetzt hat jede Liste
-- ihre eigene Zählung, die bei ihrer bisher höchsten Nummer weitermacht.
-- Bestehende Nummern bleiben. Dieselbe Nummer kann deshalb künftig bei einem
-- eigenen und einem Fremdauftrag vorkommen; die App zeigt Fremdaufträge mit
-- eigenem Abzeichen.
--
-- Beim Umwandeln bekommt der Auftrag eine neue Nummer aus der Zählung der
-- anderen Liste (vorher behielt er seine).
--
-- Mehrfach ausführbar: Die Zähler werden nie zurückgedreht, nur auf die
-- höchste vorhandene Nummer vorgestellt.

-- --- 1. Eigene Zählung für Fremdaufträge ---------------------------------------
create sequence if not exists public.external_order_nr_seq start 1;
grant usage, select on sequence public.external_order_nr_seq to authenticated;

alter table public.external_orders
  alter column order_nr set default nextval('public.external_order_nr_seq')::text;

-- --- 2. Zähler auf die höchste Nummer der eigenen Liste stellen -----------------
-- order_nr_seq zählt ab jetzt nur noch die eigenen Aufträge. Er steht auf der
-- höchsten Nummer beider Listen; zurückgestellt wird er auf die höchste eigene
-- Nummer, aber nur beim ersten Lauf (Marker: der Kommentar am Zähler), damit
-- ein zweiter Lauf keine schon vergebenen Nummern erneut ausgibt.
do $$
declare
  v_own bigint;
  v_external bigint;
  v_done boolean;
begin
  select coalesce(max(order_nr::bigint), 0) into v_own
    from public.orders where order_nr ~ '^[0-9]{1,18}$';
  select coalesce(max(order_nr::bigint), 0) into v_external
    from public.external_orders where order_nr ~ '^[0-9]{1,18}$';

  select coalesce(obj_description('public.order_nr_seq'::regclass, 'pg_class') = 'getrennt', false)
    into v_done;

  if not v_done then
    if v_own > 0 then
      perform setval('public.order_nr_seq', v_own, true);
    else
      perform setval('public.order_nr_seq', 1, false);
    end if;
    comment on sequence public.order_nr_seq is 'getrennt';
  end if;

  -- Fremdzähler nur vorstellen, nie zurück.
  if v_external > 0 then
    perform setval(
      'public.external_order_nr_seq',
      greatest(
        v_external,
        (select case when is_called then last_value else 0 end from public.external_order_nr_seq)
      ),
      true
    );
  end if;
end;
$$;

-- --- 3. Fremdauftrag wird eigener Auftrag ------------------------------------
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
      client_company, client_address, cmr
    ) values (
      v.id, v.created_at, now(), v.created_by, 'pending',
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
      client_company, client_address, cmr, customer_price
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
      (select p.preis from public.order_prices p where p.order_id = v.id)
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
