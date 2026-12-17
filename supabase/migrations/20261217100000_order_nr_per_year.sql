-- Transportnummern je Jahr: ab 2027 beginnt jede Liste jedes Jahr bei 1.
--
-- Maßgeblich ist das Jahr des Ladedatums (die Ware wird in dem Jahr geladen),
-- ohne Ladedatum das Entladedatum, ohne beides der heutige Tag in Wien.
-- Format ab 2027: "1/2027", "2/2027" … — wie die Rechnungen ("05/2027").
-- Nur die Zahl ginge nicht: order_nr ist eindeutig, und "1" gibt es von 2026
-- schon. So bleibt der Unique-Constraint, wie er ist.
--
-- * Aufträge mit Ladejahr bis 2026 zählen weiter mit den bisherigen
--   Sequenzen ohne Jahr, damit 2026 lückenlos zu Ende läuft.
-- * Eine einmal vergebene Nummer bleibt, auch wenn das Ladedatum danach ins
--   andere Jahr verschoben wird (das PDF hat der Fahrer schon).
-- * Stornierte Nummern (cancelled_order_numbers) werden wie bisher
--   übersprungen und nie wieder vergeben.
--
-- Neueste Fassungen vorher: 20261210150000_order_nr_on_assign.sql.
-- Mehrfach ausführbar.

-- --- 1. Nächste freie Nummer, jetzt mit Jahr ----------------------------------
-- Die alte Überladung ohne Jahr muss weg, sonst bleiben zwei Fassungen stehen
-- und die Trigger rufen womöglich die falsche.
drop function if exists public.next_order_nr(text);

create or replace function public.next_order_nr(p_kind text, p_jahr integer)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
  v_nr bigint;
  v_muster text;
begin
  -- Bis 2026: bisherige Zählung ohne Jahr.
  if p_jahr is null or p_jahr < 2027 then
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
  end if;

  -- Ab 2027: je Liste und Jahr ab 1. Die Sperre gilt bis zum Ende der
  -- Transaktion, zwei gleichzeitige Zuweisungen bekommen also nicht dieselbe
  -- Nummer.
  perform pg_advisory_xact_lock(hashtext('order_nr_' || p_kind || '_' || p_jahr::text));

  v_muster := '^[0-9]{1,9}/' || p_jahr::text || '$';

  if p_kind = 'own' then
    select coalesce(max(split_part(order_nr, '/', 1)::bigint), 0)
      into v_nr
      from public.orders
     where order_nr ~ v_muster;
  else
    select coalesce(max(split_part(order_nr, '/', 1)::bigint), 0)
      into v_nr
      from public.external_orders
     where order_nr ~ v_muster;
  end if;

  -- Auch eine stornierte höhere Nummer zählt mit: Nach "5/2027 storniert"
  -- folgt 6/2027, nicht noch einmal 5.
  select greatest(v_nr, coalesce(max(split_part(c.order_nr, '/', 1)::bigint), 0))
    into v_nr
    from public.cancelled_order_numbers c
   where c.kind = p_kind
     and c.order_nr ~ v_muster;

  loop
    v_nr := v_nr + 1;
    v := v_nr::text || '/' || p_jahr::text;
    -- Von Hand vergebene Nummern überspringen.
    if p_kind = 'own' then
      exit when not exists (select 1 from public.orders where order_nr = v);
    else
      exit when not exists (select 1 from public.external_orders where order_nr = v);
    end if;
  end loop;

  return v;
end;
$$;

revoke all on function public.next_order_nr(text, integer) from public;
revoke all on function public.next_order_nr(text, integer) from anon;
revoke all on function public.next_order_nr(text, integer) from authenticated;

-- --- 2. Jahr eines Auftrags ---------------------------------------------------
create or replace function public.order_nr_year(
  p_loading_date date,
  p_unloading_date date
)
returns integer
language sql
stable
set search_path = public
as $$
  select extract(
    year from coalesce(
      p_loading_date,
      p_unloading_date,
      (now() at time zone 'Europe/Vienna')::date
    )
  )::integer;
$$;

revoke all on function public.order_nr_year(date, date) from public;
revoke all on function public.order_nr_year(date, date) from anon;
revoke all on function public.order_nr_year(date, date) from authenticated;

-- --- 3. Trigger: Nummer beim Zuweisen ----------------------------------------
-- Wie in 20261210150000, nur mit dem Jahr aus dem Ladedatum.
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
    new.order_nr := public.next_order_nr(
      v_kind,
      public.order_nr_year(new.loading_date, new.unloading_date)
    );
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

-- Trigger selbst bleiben (20261210150000), sie rufen die neue Fassung.

-- --- 4. Nummer vorab für einen Fremdauftrag ----------------------------------
create or replace function public.reserve_external_order_nr(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
  v_loading date;
  v_unloading date;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Nummern vergeben'
      using errcode = 'insufficient_privilege';
  end if;

  select order_nr, loading_date, unloading_date
    into v, v_loading, v_unloading
    from public.external_orders
   where id = p_order_id
   for update;
  if not found then
    raise exception 'Auftrag nicht gefunden' using errcode = 'no_data_found';
  end if;

  if v is null then
    v := public.next_order_nr('external', public.order_nr_year(v_loading, v_unloading));
    update public.external_orders set order_nr = v where id = p_order_id;
  end if;

  return v;
end;
$$;

revoke all on function public.reserve_external_order_nr(uuid) from public;
revoke all on function public.reserve_external_order_nr(uuid) from anon;
grant execute on function public.reserve_external_order_nr(uuid) to authenticated;

notify pgrst, 'reload schema';
