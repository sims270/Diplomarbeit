-- Rechnungen der fremden Frächter (Eingangsrechnungen).
--
-- Der Frächter lädt seine Rechnung als PDF in der App hoch und hakt an, für
-- welche Aufträge sie gilt: einen oder mehrere (Sammelrechnung). Der Chef
-- vergleicht das PDF mit der vereinbarten Summe, gibt frei oder lehnt ab und
-- vermerkt die Bezahlung. Kommt eine Rechnung per E-Mail, lädt er sie selbst
-- hoch. Nummer, Datum und Betrag stehen nur im PDF, abtippen muss sie niemand.
--
--   * carrier_invoices: die Rechnung mit Datei und Stand
--   * carrier_invoice_orders: welche Aufträge darauf stehen. Ein Auftrag steht
--     höchstens auf einer gültigen Rechnung; abgelehnte zählen nicht mehr
--     (active = false), damit der Frächter sie neu schicken kann.
--   * external_orders.carrier_invoice_not_needed: vom Chef abgehakt, etwa für
--     alte Aufträge, deren Rechnung längst per E-Mail da ist.
--   * Bucket carrier-invoices, privat: <user-id>/… vom Frächter, boss/… vom Chef
--
-- Geschrieben wird nur über die Funktionen unten. Ablehnungen kommen als feste
-- Kennungen (CARRIER_…), die die App übersetzt.
--
-- Abgelaufene Zugänge löscht die Datenbank samt Konto (20261119180000). Die
-- Rechnungen müssen das überleben, deshalb carrier_label als Text und
-- carrier_user_id mit "on delete set null".
--
-- Mehrfach ausführbar.

-- --- 1. Tabellen -------------------------------------------------------------
alter table public.external_orders
  add column if not exists carrier_invoice_not_needed boolean not null default false;

create table if not exists public.carrier_invoices (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Ohne Fremdschlüssel: Das Konto darf verschwinden, die Angabe bleibt.
  created_by uuid,
  carrier_user_id uuid references auth.users(id) on delete set null,
  carrier_label text not null default '',
  file_path text not null unique,
  status text not null default 'submitted'
    check (status in ('submitted', 'approved', 'rejected', 'paid')),
  rejection_reason text not null default '',
  reviewed_at timestamptz,
  paid_at timestamptz
);

create index if not exists carrier_invoices_carrier_user_id_idx
  on public.carrier_invoices (carrier_user_id);

-- on delete restrict wie bei invoice_items: Ein Auftrag, zu dem eine Rechnung
-- vorliegt, lässt sich nicht löschen (delete-order meldet ORDER_INVOICED).
create table if not exists public.carrier_invoice_orders (
  invoice_id uuid not null references public.carrier_invoices(id) on delete cascade,
  external_order_id uuid not null references public.external_orders(id) on delete restrict,
  active boolean not null default true,
  primary key (invoice_id, external_order_id)
);

create unique index if not exists carrier_invoice_orders_one_active
  on public.carrier_invoice_orders (external_order_id)
  where active;

-- --- 2. Rechte ---------------------------------------------------------------
-- Der Chef liest direkt, der Frächter nur über get_my_carrier_invoices.
alter table public.carrier_invoices enable row level security;
alter table public.carrier_invoice_orders enable row level security;

revoke all on table public.carrier_invoices from anon, authenticated;
revoke all on table public.carrier_invoice_orders from anon, authenticated;
grant select on table public.carrier_invoices to authenticated;
grant select on table public.carrier_invoice_orders to authenticated;

drop policy if exists "Boss can read carrier invoices" on public.carrier_invoices;
create policy "Boss can read carrier invoices"
  on public.carrier_invoices for select
  to authenticated
  using ((select public.app_role()) = 'boss');

drop policy if exists "Boss can read carrier invoice orders" on public.carrier_invoice_orders;
create policy "Boss can read carrier invoice orders"
  on public.carrier_invoice_orders for select
  to authenticated
  using ((select public.app_role()) = 'boss');

-- --- 3. Dateien --------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'carrier-invoices',
  'carrier-invoices',
  false,
  20971520,
  array['application/pdf']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- security definer: Der Frächter liest carrier_invoices nicht selbst.
create or replace function public.is_carrier_invoice_file(p_path text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.carrier_invoices i where i.file_path = p_path);
$$;

revoke all on function public.is_carrier_invoice_file(text) from public, anon;
grant execute on function public.is_carrier_invoice_file(text) to authenticated;

drop policy if exists "Carrier uploads own invoices" on storage.objects;
create policy "Carrier uploads own invoices"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'carrier-invoices'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_active_external_access()
  );

drop policy if exists "Carrier reads own invoices" on storage.objects;
create policy "Carrier reads own invoices"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'carrier-invoices'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_active_external_access()
  );

-- Nur Reste eines gescheiterten Hochladens. Was zu einer Rechnung gehört, bleibt.
drop policy if exists "Carrier deletes unused invoice files" on storage.objects;
create policy "Carrier deletes unused invoice files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'carrier-invoices'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_active_external_access()
    and not public.is_carrier_invoice_file(name)
  );

drop policy if exists "Boss uploads carrier invoices" on storage.objects;
create policy "Boss uploads carrier invoices"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'carrier-invoices'
    and (storage.foldername(name))[1] = 'boss'
    and (select public.app_role()) = 'boss'
  );

drop policy if exists "Boss reads carrier invoices" on storage.objects;
create policy "Boss reads carrier invoices"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'carrier-invoices'
    and (select public.app_role()) = 'boss'
  );

drop policy if exists "Boss deletes unused carrier invoice files" on storage.objects;
create policy "Boss deletes unused carrier invoice files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'carrier-invoices'
    and (select public.app_role()) = 'boss'
    and not public.is_carrier_invoice_file(name)
  );

-- --- 4. Rechnung hochladen ---------------------------------------------------
-- Frächter: nur seine eigenen, erledigten, noch nicht verrechneten Aufträge.
-- Chef: alle erledigten (Rechnung kam per E-Mail).
create or replace function public.create_carrier_invoice(
  p_file_path text,
  p_order_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_boss boolean := public.app_role() is not distinct from 'boss';
  v_uid uuid := auth.uid();
  v_order_ids uuid[];
  v_found int;
  v_label text;
  v_carrier uuid;
  v_carriers int;
  v_id uuid;
begin
  if not v_is_boss and not public.has_active_external_access() then
    raise exception 'CARRIER_NO_ACCESS' using errcode = 'insufficient_privilege';
  end if;

  select array_agg(distinct x) into v_order_ids
    from unnest(p_order_ids) x
   where x is not null;

  if v_order_ids is null then
    raise exception 'CARRIER_NO_ORDERS' using errcode = 'check_violation';
  end if;

  -- Die Datei muss hochgeladen sein, und zwar vom Aufrufer.
  if split_part(p_file_path, '/', 1) is distinct from
       (case when v_is_boss then 'boss' else v_uid::text end)
     or not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'carrier-invoices' and o.name = p_file_path
     ) then
    raise exception 'CARRIER_FILE_MISSING' using errcode = 'check_violation';
  end if;

  -- Sperren, in fester Reihenfolge: Zwei gleichzeitige Rechnungen für
  -- denselben Auftrag laufen so nacheinander.
  perform 1 from public.external_orders e
    where e.id = any (v_order_ids)
    order by e.id
    for update;

  select count(*) into v_found
    from public.external_orders e
   where e.id = any (v_order_ids)
     and e.status = 'completed'
     and (v_is_boss or e.assigned_external_user_id = v_uid);
  if v_found <> cardinality(v_order_ids) then
    raise exception 'CARRIER_ORDER_NOT_ALLOWED' using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from public.carrier_invoice_orders l
     where l.external_order_id = any (v_order_ids) and l.active
  ) or exists (
    select 1 from public.external_orders e
     where e.id = any (v_order_ids) and e.carrier_invoice_not_needed
  ) then
    raise exception 'CARRIER_ORDER_ALREADY_INVOICED' using errcode = 'check_violation';
  end if;

  -- Der Firmenname vom Auftrag, damit Rechnungen aus der App und per E-Mail
  -- unter demselben Namen stehen; sonst der Name des Zugangs.
  select nullif(trim(e.recipient_company), '') into v_label
    from public.external_orders e
   where e.id = any (v_order_ids)
   order by nullif(trim(e.recipient_company), '') nulls last
   limit 1;

  if v_is_boss then
    select count(distinct e.assigned_external_user_id),
           min(e.assigned_external_user_id::text)::uuid
      into v_carriers, v_carrier
      from public.external_orders e
     where e.id = any (v_order_ids);
    -- Nur wenn eindeutig: Dann sieht der Frächter den Stand auch in der App.
    if v_carriers <> 1 then
      v_carrier := null;
    end if;
  else
    v_carrier := v_uid;
  end if;

  if v_label is null then
    select coalesce(nullif(trim(a.label), ''), a.username) into v_label
      from public.external_driver_accounts a
     where a.user_id = v_carrier;
  end if;

  insert into public.carrier_invoices (created_by, carrier_user_id, carrier_label, file_path)
  values (v_uid, v_carrier, coalesce(v_label, ''), p_file_path)
  returning id into v_id;

  insert into public.carrier_invoice_orders (invoice_id, external_order_id)
  select v_id, x from unnest(v_order_ids) x;

  return v_id;
end;
$$;

-- --- 5. Freigeben, ablehnen, bezahlen, einen Schritt zurück ------------------
-- Abgelehnt ist endgültig: Die Aufträge sind wieder frei und können schon auf
-- einer neuen Rechnung stehen.
create or replace function public.set_carrier_invoice_status(
  p_invoice_id uuid,
  p_status text,
  p_reason text default ''
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'CARRIER_NO_ACCESS' using errcode = 'insufficient_privilege';
  end if;

  select i.status into v_old
    from public.carrier_invoices i
   where i.id = p_invoice_id
   for update;

  if not coalesce(
       (v_old, p_status) in (
         ('submitted', 'approved'), ('submitted', 'rejected'), ('approved', 'paid'),
         ('approved', 'submitted'), ('paid', 'approved')
       ), false) then
    raise exception 'CARRIER_INVOICE_STATUS' using errcode = 'check_violation';
  end if;

  if p_status = 'rejected' and nullif(trim(p_reason), '') is null then
    raise exception 'CARRIER_REASON_MISSING' using errcode = 'check_violation';
  end if;

  update public.carrier_invoices
     set status = p_status,
         rejection_reason = case when p_status = 'rejected' then trim(p_reason) else '' end,
         reviewed_at = case
           when p_status = 'submitted' then null
           when v_old = 'submitted' then now()
           else reviewed_at
         end,
         paid_at = case when p_status = 'paid' then now() else null end
   where id = p_invoice_id;

  if p_status = 'rejected' then
    update public.carrier_invoice_orders set active = false where invoice_id = p_invoice_id;
  end if;
end;
$$;

-- --- 6. Was der Frächter sieht -----------------------------------------------
-- Seine erledigten Aufträge, für die noch keine Rechnung da ist, mit dem
-- vereinbarten Satz (steht auch auf seinem Transportauftrag).
create or replace function public.get_my_open_carrier_orders()
returns table (
  id uuid,
  order_nr text,
  loading_date date,
  unloading_date date,
  loading_company text,
  unloading_company text,
  freight_rate text,
  deadline_surcharge text,
  has_documents boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.order_nr, e.loading_date, e.unloading_date,
         e.loading_company, e.unloading_company, e.freight_rate, e.deadline_surcharge,
         cardinality(e.cmr) > 0 or e.cmr_by_email_at is not null
    from public.external_orders e
   where e.assigned_external_user_id = auth.uid()
     and public.has_active_external_access()
     and e.status = 'completed'
     and not e.carrier_invoice_not_needed
     and not exists (
       select 1 from public.carrier_invoice_orders l
        where l.external_order_id = e.id and l.active
     )
   order by e.unloading_date nulls last, e.created_at, e.id;
$$;

create or replace function public.get_my_carrier_invoices()
returns table (
  id uuid,
  created_at timestamptz,
  status text,
  rejection_reason text,
  order_nrs text[]
)
language sql
stable
security definer
set search_path = public
as $$
  select i.id, i.created_at, i.status,
         i.rejection_reason,
         array(
           select e.order_nr::text
             from public.carrier_invoice_orders l
             join public.external_orders e on e.id = l.external_order_id
            where l.invoice_id = i.id
            order by e.order_nr
         )
    from public.carrier_invoices i
   where i.carrier_user_id = auth.uid()
     and public.has_active_external_access()
   order by i.created_at desc, i.id;
$$;

revoke all on function public.create_carrier_invoice(text, uuid[]) from public, anon;
grant execute on function public.create_carrier_invoice(text, uuid[]) to authenticated;
revoke all on function public.set_carrier_invoice_status(uuid, text, text) from public, anon;
grant execute on function public.set_carrier_invoice_status(uuid, text, text) to authenticated;
revoke all on function public.get_my_open_carrier_orders() from public, anon;
grant execute on function public.get_my_open_carrier_orders() to authenticated;
revoke all on function public.get_my_carrier_invoices() from public, anon;
grant execute on function public.get_my_carrier_invoices() to authenticated;

-- --- 7. Verrechnete Aufträge bleiben erledigt --------------------------------
-- reopen_order prüft nur die Rechnungen an Kunden. Als Trigger statt als neue
-- Fassung von reopen_order, damit es auf jedem Weg gilt. Dieselbe Kennung,
-- die App übersetzt sie schon.
create or replace function public.keep_carrier_invoiced_order_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.carrier_invoice_orders l
     where l.external_order_id = new.id and l.active
  ) then
    raise exception 'ORDER_ALREADY_BILLED' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.keep_carrier_invoiced_order_completed() from public, anon, authenticated;

drop trigger if exists keep_carrier_invoiced_order_completed on public.external_orders;
create trigger keep_carrier_invoiced_order_completed
  before update of status on public.external_orders
  for each row
  when (old.status = 'completed' and new.status is distinct from 'completed')
  execute function public.keep_carrier_invoiced_order_completed();

notify pgrst, 'reload schema';

-- Kontrolle: muss zweimal "true" liefern.
select to_regclass('public.carrier_invoices') is not null as tabelle_vorhanden,
       exists (select 1 from storage.buckets where id = 'carrier-invoices') as bucket_vorhanden;
