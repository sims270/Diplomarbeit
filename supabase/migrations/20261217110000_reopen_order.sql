-- Der Chef kann einen erledigten Auftrag wieder öffnen.
--
-- Fahrer und Fremdfahrer tippen manchmal zu früh auf "Erledigt". Bisher ließ
-- sich das nicht zurücknehmen: complete_order und complete_external_order
-- lehnen einen erledigten Auftrag ab, und in der App gab es keinen Weg zurück.
--
-- reopen_order setzt den Auftrag zurück auf "zugewiesen" (eigener Auftrag
-- mit Fahrer) bzw. offen mit Zugang (Fremdauftrag), danach kann der Fahrer
-- ihn noch einmal abschließen.
--
-- Abgelehnt wird mit festen Kennungen, die die App übersetzt:
--   ORDER_NOT_COMPLETED   Auftrag ist gar nicht erledigt
--   ORDER_ALREADY_BILLED  Auftrag steht auf einer Rechnung oder hat eine
--                         Gutschrift; was verrechnet ist, bleibt erledigt
--
-- Was bleibt: Kilometerstände (sie sind ein Zwischenstand wie bei
-- save_order_odometer, der Fahrer sieht sie wieder und kann sie
-- korrigieren), Kennzeichen, Belege, Paletten. Leer- und Frachtkilometer
-- rechnet complete_order beim nächsten Abschließen neu.
--
-- Mehrfach ausführbar.

create or replace function public.reopen_order(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_assigned uuid;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann Aufträge wieder öffnen'
      using errcode = 'insufficient_privilege';
  end if;

  if exists (
    select 1 from public.invoice_items i
     where i.order_id = p_order_id or i.external_order_id = p_order_id
  ) or exists (
    select 1 from public.credit_notes c
     where c.order_id = p_order_id or c.external_order_id = p_order_id
  ) then
    raise exception 'ORDER_ALREADY_BILLED' using errcode = 'check_violation';
  end if;

  -- Eigener Auftrag. for update: Der Fahrer darf nicht gleichzeitig etwas
  -- ändern.
  select o.status, o.assigned_to into v_status, v_assigned
    from public.orders o
   where o.id = p_order_id
   for update;

  if found then
    if v_status is distinct from 'completed' then
      raise exception 'ORDER_NOT_COMPLETED' using errcode = 'check_violation';
    end if;

    update public.orders o
       set status = case when v_assigned is not null then 'assigned' else 'pending' end,
           completed_at = null,
           empty_km = null,
           freight_km = null,
           updated_at = now()
     where o.id = p_order_id;

    return case when v_assigned is not null then 'assigned' else 'pending' end;
  end if;

  -- Fremdauftrag. Er kennt nur 'pending' und 'completed'; "zugewiesen" ergibt
  -- sich aus assigned_external_user_id und bleibt deshalb erhalten.
  select e.status into v_status
    from public.external_orders e
   where e.id = p_order_id
   for update;

  if not found then
    raise exception 'Auftrag nicht gefunden' using errcode = 'no_data_found';
  end if;

  if v_status is distinct from 'completed' then
    raise exception 'ORDER_NOT_COMPLETED' using errcode = 'check_violation';
  end if;

  update public.external_orders e
     set status = 'pending',
         completed_at = null,
         updated_at = now()
   where e.id = p_order_id;

  return 'pending';
end;
$$;

revoke all on function public.reopen_order(uuid) from public;
revoke all on function public.reopen_order(uuid) from anon;
grant execute on function public.reopen_order(uuid) to authenticated;

notify pgrst, 'reload schema';
