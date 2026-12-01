-- LKW endgültig löschen — neben dem Ausflotten (20260911130000).
--
-- Ausflotten bleibt der Normalfall nach einem Verkauf: Marke, Baujahr und
-- der letzte Kilometerstand bleiben stehen. Löschen ist für LKW, die gar
-- nicht in die Liste gehören — etwa ein Vertipper beim Tanken, durch den
-- der Trigger aus 20260911110000 einen LKW angelegt hat.
--
-- Als Funktion statt als DELETE-Policy, weil in einem Zug auch die
-- Zuteilung an Fahrer (profiles.license_plate) aufgehoben wird. Sonst
-- tankte der Fahrer weiter auf das Kennzeichen, und der Trigger legte den
-- LKW sofort ohne Fahrzeugdaten neu an.
--
-- Unberührt bleiben, weil sie das Kennzeichen als Text ohne Fremdschlüssel
-- führen: tank_entries (Tankliste und Export) und orders.license_plate an
-- erledigten Aufträgen. Die Geschichte bleibt also vollständig.
--
-- Feste Fehlerkennung, die App übersetzt sie: VEHICLE_NOT_FOUND
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create or replace function public.delete_vehicle(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text;
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann einen LKW löschen'
      using errcode = 'insufficient_privilege';
  end if;

  select lp.plate_key into v_key
    from public.license_plates lp
   where lp.id = p_id
   for update;
  if not found then
    raise exception 'VEHICLE_NOT_FOUND' using errcode = 'no_data_found';
  end if;

  update public.profiles
     set license_plate = null
   where upper(regexp_replace(coalesce(license_plate, ''), '\s+', '', 'g')) = v_key;

  delete from public.license_plates where id = p_id;
end;
$$;

revoke all on function public.delete_vehicle(uuid) from public;
revoke all on function public.delete_vehicle(uuid) from anon;
grant execute on function public.delete_vehicle(uuid) to authenticated;

notify pgrst, 'reload schema';
