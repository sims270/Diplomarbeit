-- Gutschrift statt Rechnung.
--
-- Manche Kunden bekommen keine Rechnung, sondern schicken selbst eine
-- Gutschrift (Gutschriftverfahren). Für deren Aufträge soll die App keine
-- Rechnung verlangen, sondern verfolgen, ob die Gutschrift eingegangen ist.
--
--   * site_companies.sends_credit_note: Der Kunde schickt immer eine
--     Gutschrift. Vorgabe für neue Aufträge mit ihm als Auftraggeber.
--   * orders.credit_note / external_orders.credit_note: Dieser Auftrag wird
--     per Gutschrift abgerechnet. Im Formular änderbar.
--   * public.credit_notes: die eingegangene Gutschrift (Nummer, Datum) je
--     Auftrag. Eigene Tabelle wie order_prices, weil die eigenen Fahrer ihre
--     Zeilen aus orders vollständig lesen; das hier ist nur für den Chef.
--     Den Betrag trägt die App in den Preis des Auftrags ein
--     (order_prices bzw. external_orders.customer_price), damit Umsatz- und
--     Gewinnlisten ihn ohne Rechnung finden.
--   * set_company_credit_note(): Häkchen beim Kunden setzen und dabei seine
--     noch nicht verrechneten Aufträge umstellen.
--   * Umwandeln zwischen eigenem und Fremdauftrag nimmt credit_note mit.
--     Fassung aus 20261201110000_extra_stops.sql, um die Spalte ergänzt —
--     deshalb nach dieser Migration einspielen.
--
-- Vor der neuen App-Fassung einspielen: Die App schreibt credit_note beim
-- Speichern jedes Auftrags mit.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Spalten -----------------------------------------------------------------
alter table public.site_companies
  add column if not exists sends_credit_note boolean not null default false;

alter table public.orders
  add column if not exists credit_note boolean not null default false;

alter table public.external_orders
  add column if not exists credit_note boolean not null default false;

-- --- 2. Eingegangene Gutschriften ----------------------------------------------
-- Je Auftrag höchstens eine; genau einer der beiden Verweise ist gesetzt
-- (wie bei invoice_items). Fällt mit dem Auftrag weg.
create table if not exists public.credit_notes (
  id uuid primary key default gen_random_uuid(),
  order_id uuid unique references public.orders(id) on delete cascade,
  external_order_id uuid unique references public.external_orders(id) on delete cascade,
  nummer text not null default '',
  datum date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credit_notes_one_order check (num_nonnulls(order_id, external_order_id) = 1)
);

alter table public.credit_notes enable row level security;

revoke all on table public.credit_notes from anon;
grant select, insert, update, delete on table public.credit_notes to authenticated;

drop policy if exists "Boss manages credit notes" on public.credit_notes;
create policy "Boss manages credit notes"
  on public.credit_notes for all
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- --- 3. Kunde: Häkchen setzen -----------------------------------------------------
-- Der Chef durfte Kunden bisher nur anlegen, nicht ändern.
drop policy if exists "Boss can update site companies" on public.site_companies;
create policy "Boss can update site companies"
  on public.site_companies for update
  to authenticated
  using ((select public.app_role()) = 'boss')
  with check ((select public.app_role()) = 'boss');

-- --- 4. Kunde umstellen samt seiner offenen Aufträge ------------------------------
-- Setzt das Häkchen bei allen Standorten des Kunden (gleicher Name) und
-- stellt seine Aufträge um, die noch auf keiner Rechnung stehen und deren
-- Gutschrift noch nicht eingegangen ist. Kunde eines Auftrags ist der
-- Auftraggeber, sonst die Ladestelle — dieselbe Regel wie bei der Rechnung
-- (billingCompanyOf in app/services/invoiceService.ts).
create or replace function public.set_company_credit_note(p_company text, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann das ändern'
      using errcode = 'insufficient_privilege';
  end if;

  update public.site_companies
     set sends_credit_note = p_value
   where name = p_company;

  update public.orders o
     set credit_note = p_value
   where coalesce(nullif(trim(o.client_company), ''), o.loading_company) = p_company
     and o.credit_note is distinct from p_value
     and not exists (select 1 from public.invoice_items i where i.order_id = o.id)
     and not exists (select 1 from public.credit_notes c where c.order_id = o.id);

  update public.external_orders e
     set credit_note = p_value
   where coalesce(nullif(trim(e.client_company), ''), e.loading_company) = p_company
     and e.credit_note is distinct from p_value
     and not exists (select 1 from public.invoice_items i where i.external_order_id = e.id)
     and not exists (select 1 from public.credit_notes c where c.external_order_id = e.id);
end;
$$;

revoke all on function public.set_company_credit_note(text, boolean) from public;
revoke all on function public.set_company_credit_note(text, boolean) from anon;
grant execute on function public.set_company_credit_note(text, boolean) to authenticated;

-- --- 5. Fremdauftrag wird eigener Auftrag ------------------------------------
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
      loading_date, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      reference_number,
      unloading_date, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr
    ) values (
      v.id, v.order_nr, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.loading_number, ''),
      v.unloading_date, v.unloading_time_from, v.unloading_time_until,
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

-- --- 6. Eigener Auftrag wird Fremdauftrag ------------------------------------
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
      loading_date, loading_time_from, loading_time_until,
      loading_company, loading_address, loading_meters, cargo_description,
      loading_number,
      unloading_date, unloading_time_from, unloading_time_until,
      unloading_company, unloading_address,
      extra_loading_stops, extra_unloading_stops, credit_note,
      client_company, client_address, cmr, customer_price
    ) values (
      v.id, v.order_nr, v.created_at, now(), v.created_by, 'pending',
      v.loading_date, v.loading_time_from, v.loading_time_until,
      v.loading_company, v.loading_address, v.loading_meters, coalesce(v.cargo_description, ''),
      coalesce(v.reference_number, ''),
      v.unloading_date, v.unloading_time_from, v.unloading_time_until,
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

notify pgrst, 'reload schema';
