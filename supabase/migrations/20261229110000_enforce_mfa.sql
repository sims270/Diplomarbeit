-- E-Mail-Bestätigung für Chefs und eigene Fahrer, Teil 2: scharf schalten.
--
-- ERST AUSFÜHREN, wenn 20261229100000_mfa_email.sql, die Edge Functions und die
-- App eingespielt sind UND die Anmeldung mit Code einmal geklappt hat. Vorher
-- sperrt diese Migration alle Chefs und Fahrer aus.
--
-- Ab hier hat eine Anmeldung nur mit Passwort keine Rolle mehr, und ohne Rolle
-- lassen RLS, die Datenbankfunktionen und verifyBoss in den Edge Functions
-- nichts durch. Das eigene Profil bleibt lesbar, das braucht der Login.
--
-- Zurücknehmen (etwa wenn keine E-Mails mehr ankommen): die alte Fassung von
-- app_role() ausführen, alles andere kann bleiben:
--
--   create or replace function public.app_role()
--   returns text language sql stable security definer set search_path = public
--   as $$ select role from public.profiles where id = auth.uid(); $$;
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Rolle nur mit bestätigter Anmeldung ---------------------------------------
create or replace function public.app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.role
    from public.profiles p
   where p.id = auth.uid()
     and (p.role = 'external_driver' or public.mfa_session_ok());
$$;

revoke all on function public.app_role() from public;
revoke all on function public.app_role() from anon;
grant execute on function public.app_role() to authenticated;

-- --- 2. Funktionen, die bisher nur das Konto geprüft haben --------------------------
-- complete_order: unverändert aus 20261210140000_pallet_exchange.sql bis auf die
-- Rollenprüfung am Anfang.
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
  -- security definer umgeht RLS: Ohne diese Zeile käme eine Anmeldung ohne
  -- bestätigten E-Mail-Code hier trotzdem durch.
  if public.app_role() is distinct from 'driver' then
    raise exception 'Auftrag nicht gefunden oder nicht diesem Fahrer zugewiesen'
      using errcode = 'insufficient_privilege';
  end if;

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

-- save_order_odometer: unverändert aus 20261126100000_save_order_odometer.sql bis
-- auf die Rollenprüfung am Anfang.
create or replace function public.save_order_odometer(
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
begin
  -- security definer umgeht RLS: Ohne diese Zeile käme eine Anmeldung ohne
  -- bestätigten E-Mail-Code hier trotzdem durch.
  if public.app_role() is distinct from 'driver' then
    raise exception 'Auftrag nicht gefunden oder nicht diesem Fahrer zugewiesen'
      using errcode = 'insufficient_privilege';
  end if;

  -- Parameter heißen wie die Spalten und werden deshalb immer als
  -- save_order_odometer.<name> angesprochen, Spalten über den Alias o.
  -- for update: nicht gleichzeitig mit complete_order durchrutschen.
  select o.* into vorhandene
    from public.orders o
   where o.id = save_order_odometer.order_id
     and o.assigned_to = auth.uid()
   for update;

  if not found then
    raise exception 'Auftrag nicht gefunden oder nicht diesem Fahrer zugewiesen'
      using errcode = 'insufficient_privilege';
  end if;

  if vorhandene.status = 'completed' then
    raise exception 'ORDER_ALREADY_COMPLETED' using errcode = 'check_violation';
  end if;

  if vorhandene.status = 'cancelled' then
    raise exception 'ORDER_NOT_OPEN' using errcode = 'check_violation';
  end if;

  -- Beim Beilader gibt es keine Kilometerstände; nichts zu speichern.
  if vorhandene.cargo_type is distinct from 'komplett' then
    return vorhandene;
  end if;

  -- Dieselben Regeln wie orders_odometer_check, nur mit einer Kennung, die
  -- die App versteht. Fehlende Stände (null) werden übersprungen.
  if save_order_odometer.start_odometer < 0
     or save_order_odometer.loading_odometer < 0
     or save_order_odometer.unloading_odometer < 0
     or save_order_odometer.start_odometer > save_order_odometer.loading_odometer
     or save_order_odometer.loading_odometer > save_order_odometer.unloading_odometer
     or save_order_odometer.start_odometer > save_order_odometer.unloading_odometer then
    raise exception 'ORDER_KM_ORDER' using errcode = 'check_violation';
  end if;

  if save_order_odometer.unloading_odometer::bigint - save_order_odometer.start_odometer::bigint > 10000 then
    raise exception 'ORDER_KM_TOO_HIGH' using errcode = 'check_violation';
  end if;

  update public.orders o
     set start_odometer = save_order_odometer.start_odometer,
         loading_odometer = save_order_odometer.loading_odometer,
         unloading_odometer = save_order_odometer.unloading_odometer,
         updated_at = now()
   where o.id = save_order_odometer.order_id
     and o.assigned_to = auth.uid()
  returning o.* into updated;

  return updated;
end;
$$;

notify pgrst, 'reload schema';
