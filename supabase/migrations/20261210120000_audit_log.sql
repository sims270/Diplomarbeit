-- Änderungsprotokoll für Aufträge und Rechnungen.
--
-- Wer hat wann einen Auftrag, Fremdauftrag, eine Rechnung, Rechnungsposition
-- oder Gutschrift angelegt, geändert oder gelöscht? Bei mehreren Chefs lässt
-- sich ein Fehler oder Streit sonst nicht nachvollziehen.
--
-- Geschrieben wird nur von Triggern (security definer). Chefs dürfen lesen,
-- niemand darf über die API schreiben, ändern oder löschen — auch Chefs nicht,
-- sonst wäre das Protokoll wertlos.
--
-- Mehrfach ausführbar.

-- --- 1. Tabelle ---------------------------------------------------------------
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- Kein Fremdschlüssel auf auth.users: Der Eintrag muss bleiben, auch wenn
  -- das Konto später gelöscht wird. Deshalb auch der Name als Kopie.
  actor_id uuid,
  actor_name text,
  table_name text not null,
  -- text statt uuid: so passt jede Tabelle, egal welchen Typ ihre id hat.
  row_id text,
  action text not null check (action in ('insert', 'update', 'delete')),
  -- Kennung für die Anzeige: Auftragsnummer, Belegnummer, Gutschriftnummer.
  label text,
  -- update: nur geänderte Spalten als {"spalte": [alt, neu]}.
  -- delete: die ganze alte Zeile, damit ein gelöschter Auftrag nachvollziehbar bleibt.
  -- insert: null, die Zeile steht ja in der Tabelle.
  changes jsonb
);

create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_row_idx on public.audit_log (table_name, row_id);

alter table public.audit_log enable row level security;

revoke all on table public.audit_log from anon, authenticated;
grant select on table public.audit_log to authenticated;

drop policy if exists "Boss can read audit log" on public.audit_log;
create policy "Boss can read audit log"
  on public.audit_log for select
  to authenticated
  using ((select public.app_role()) = 'boss');

-- --- 2. Triggerfunktion ------------------------------------------------------
create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_row jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  old_row jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  row_data jsonb := coalesce(new_row, old_row);
  diff jsonb;
  actor uuid := auth.uid();
  header_actor text;
  claims_role text;
  actor_label text;
  entry_label text;
begin
  -- Edge Functions arbeiten mit dem Service-Role-Schlüssel, dann ist
  -- auth.uid() leer. verifyBoss schickt den Chef als Header x-audit-actor mit
  -- (supabase/functions/_shared/verify-boss.ts). Nur bei service_role vertrauen:
  -- Einen Header kann jeder Client setzen, die Rolle im JWT nicht.
  if actor is null then
    begin
      claims_role := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
      header_actor := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-audit-actor';
    exception when others then
      claims_role := null;
      header_actor := null;
    end;
    if claims_role = 'service_role'
       and header_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      actor := header_actor::uuid;
    end if;
  end if;

  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value))
      into diff
      from jsonb_each(new_row) n
      join jsonb_each(old_row) o using (key)
     where n.value is distinct from o.value
       and n.key not in ('updated_at');
    -- Nichts Echtes geändert (etwa nur updated_at): kein Eintrag.
    if diff is null then
      return null;
    end if;
  elsif tg_op = 'DELETE' then
    diff := old_row;
  end if;

  -- Anzeigename wie in der App: Name aus dem Konto, sonst der Benutzername
  -- (Teil vor dem @ der synthetischen E-Mail, siehe lib/username.ts).
  if actor is not null then
    select coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), split_part(u.email, '@', 1))
      into actor_label
      from auth.users u
     where u.id = actor;
  end if;

  -- Nur die Kennung, die Bezeichnung ("Auftrag", "Rechnung" …) übersetzt die App.
  entry_label := case tg_table_name
    when 'orders' then row_data ->> 'order_nr'
    when 'external_orders' then row_data ->> 'order_nr'
    when 'invoices' then row_data ->> 'belegnummer'
    when 'credit_notes' then row_data ->> 'nummer'
    when 'invoice_items' then concat_ws(
      ' · ',
      (select i.belegnummer from public.invoices i
        where i.id::text = row_data ->> 'invoice_id'),
      nullif(row_data ->> 'transportnr', '')
    )
  end;

  insert into public.audit_log (actor_id, actor_name, table_name, row_id, action, label, changes)
  values (
    actor,
    actor_label,
    tg_table_name,
    row_data ->> 'id',
    lower(tg_op),
    nullif(entry_label, ''),
    diff
  );

  return null;
end;
$$;

-- Nur für Trigger gedacht, nicht über die API aufrufbar.
revoke all on function public.audit_row_change() from public, anon, authenticated;

-- --- 3. Trigger --------------------------------------------------------------
drop trigger if exists audit_orders on public.orders;
create trigger audit_orders
  after insert or update or delete on public.orders
  for each row execute function public.audit_row_change();

drop trigger if exists audit_external_orders on public.external_orders;
create trigger audit_external_orders
  after insert or update or delete on public.external_orders
  for each row execute function public.audit_row_change();

drop trigger if exists audit_invoices on public.invoices;
create trigger audit_invoices
  after insert or update or delete on public.invoices
  for each row execute function public.audit_row_change();

drop trigger if exists audit_invoice_items on public.invoice_items;
create trigger audit_invoice_items
  after insert or update or delete on public.invoice_items
  for each row execute function public.audit_row_change();

drop trigger if exists audit_credit_notes on public.credit_notes;
create trigger audit_credit_notes
  after insert or update or delete on public.credit_notes
  for each row execute function public.audit_row_change();
