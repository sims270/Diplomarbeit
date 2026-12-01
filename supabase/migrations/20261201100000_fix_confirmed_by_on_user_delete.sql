-- Konten löschen, die einen Fremdauftrag bestätigt haben.
--
-- external_orders.confirmed_by verweist mit "on delete set null" auf
-- auth.users. Beim Löschen eines Kontos setzt Postgres die Spalte per UPDATE
-- auf null. Der Schutz-Trigger aus
-- 20261119190000_external_order_confirmation.sql schreibt bei jedem UPDATE
-- aber die alten Bestätigungswerte zurück — damit stand wieder die ID des
-- gelöschten Kontos drin, und das Löschen scheiterte mit
--   23503: ... violates foreign key constraint "external_orders_confirmed_by_fkey"
-- Betroffen: Chefs, die einen Auftrag bestätigt haben (delete-boss), und
-- fremde Fahrer mit Bestätigung aus der App (delete-external-driver und der
-- nächtliche Cron-Job delete_expired_external_drivers).
--
-- Neu: Wird confirmed_by auf null gesetzt und gibt es das bisherige Konto
-- nicht mehr, bleibt es bei null. Das ist nur beim Löschen des Kontos der
-- Fall; jedes andere Schreiben schützt der Trigger wie bisher. Die übrigen
-- Bestätigungsspalten (Zeitpunkt, Weg) bleiben stehen, die Bestätigung
-- selbst geht also nicht verloren.
--
-- security definer, weil der Trigger dafür auth.users lesen muss, was
-- angemeldete Clients nicht dürfen. Er ändert nur die Zeile, die ohnehin
-- geschrieben wird.
--
-- Sonst dieselbe Fassung wie in 20261119190000_external_order_confirmation.sql.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create or replace function public.protect_external_order_confirmation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_confirmed_by_deleted boolean := false;
begin
  if coalesce(current_setting('app.order_confirmation', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.confirmed_at := null;
    new.confirmed_by := null;
    new.confirmed_via := null;
    new.withdrawn_at := null;
    new.withdrawn_by_label := null;
    return new;
  end if;

  -- Verschachtelt statt mit "and": Die Abfrage auf auth.users soll nur
  -- laufen, wenn confirmed_by tatsächlich geleert wird.
  if new.confirmed_by is null and old.confirmed_by is not null then
    if not exists (select 1 from auth.users where id = old.confirmed_by) then
      v_confirmed_by_deleted := true;
    end if;
  end if;

  new.confirmed_at := old.confirmed_at;
  new.confirmed_by := case when v_confirmed_by_deleted then null else old.confirmed_by end;
  new.confirmed_via := old.confirmed_via;
  new.withdrawn_at := old.withdrawn_at;
  new.withdrawn_by_label := old.withdrawn_by_label;

  if new.assigned_external_user_id is distinct from old.assigned_external_user_id then
    if old.confirmed_via = 'app' then
      new.confirmed_at := null;
      new.confirmed_by := null;
      new.confirmed_via := null;
    end if;
    if new.assigned_external_user_id is not null then
      new.withdrawn_at := null;
      new.withdrawn_by_label := null;
    end if;
  end if;

  return new;
end;
$$;

-- Nur als Trigger gedacht, nicht zum Aufrufen.
revoke all on function public.protect_external_order_confirmation() from public;
revoke all on function public.protect_external_order_confirmation() from anon;
revoke all on function public.protect_external_order_confirmation() from authenticated;
