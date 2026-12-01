-- Kennzeichen eines LKW ändern; Wechselkennzeichen bei Aufliegern.
--
-- 1. LKW: Das Kennzeichen ist der Schlüssel, über den Tankungen, der
--    zugeteilte LKW eines Fahrers (profiles.license_plate) und das
--    Kennzeichen am erledigten Auftrag (orders.license_plate) zum Fahrzeug
--    finden — alles als Text, ohne Fremdschlüssel. rename_vehicle() ändert
--    es deshalb an allen Stellen in einem Zug. Es bleibt derselbe LKW:
--    Kilometerstand, Service und Pickerl laufen weiter.
--    Fremdaufträge bleiben unberührt: Deren Kennzeichen ist das LKW des
--    fremden Frächters.
--
--    Feste Fehlerkennungen, die App übersetzt sie:
--      VEHICLE_NOT_FOUND, PLATE_EMPTY, PLATE_TOO_LONG, PLATE_TAKEN
--
-- 2. Auflieger: Mit Wechselkennzeichen teilen sich mehrere Auflieger ein
--    Kennzeichen. Die Eindeutigkeit von trailers.plate fällt weg; die App
--    verlangt dann eine Beschreibung zur Unterscheidung. An einem Auflieger
--    hängen nur Pickerl und Genehmigungen, über seine id.
--    Der Name des Unique-Constraints wird aus dem Katalog gelesen.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. LKW umbenennen ----------------------------------------------------------
create or replace function public.rename_vehicle(p_id uuid, p_name text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_key text;
  v_new text := upper(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')));
  v_new_key text := upper(regexp_replace(coalesce(p_name, ''), '\s+', '', 'g'));
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann das Kennzeichen ändern'
      using errcode = 'insufficient_privilege';
  end if;

  if v_new_key = '' then
    raise exception 'PLATE_EMPTY' using errcode = 'check_violation';
  end if;
  if length(v_new) > 15 then
    raise exception 'PLATE_TOO_LONG' using errcode = 'check_violation';
  end if;

  select lp.plate_key into v_old_key
    from public.license_plates lp
   where lp.id = p_id
   for update;
  if not found then
    raise exception 'VEHICLE_NOT_FOUND' using errcode = 'no_data_found';
  end if;

  -- Ein anderer LKW mit diesem Kennzeichen: Zusammenlegen wäre nicht mehr
  -- rückgängig zu machen, deshalb ablehnen.
  if exists (
    select 1 from public.license_plates lp
     where lp.plate_key = v_new_key and lp.id <> p_id
  ) then
    raise exception 'PLATE_TAKEN' using errcode = 'unique_violation';
  end if;

  update public.license_plates set name = v_new where id = p_id;

  update public.tank_entries
     set license_plate = v_new
   where license_plate_key = v_old_key;

  update public.profiles
     set license_plate = v_new
   where upper(regexp_replace(coalesce(license_plate, ''), '\s+', '', 'g')) = v_old_key;

  update public.orders
     set license_plate = v_new
   where upper(regexp_replace(coalesce(license_plate, ''), '\s+', '', 'g')) = v_old_key;

  return v_new;
end;
$$;

revoke all on function public.rename_vehicle(uuid, text) from public;
revoke all on function public.rename_vehicle(uuid, text) from anon;
grant execute on function public.rename_vehicle(uuid, text) to authenticated;

-- --- 2. Auflieger: Kennzeichen darf mehrfach vorkommen ---------------------------
do $$
declare
  r record;
begin
  -- Unique-Constraints, die nur aus der Spalte plate bestehen.
  for r in
    select c.conname
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.conrelid = 'public.trailers'::regclass
       and c.contype = 'u'
       and a.attname = 'plate'
       and array_length(c.conkey, 1) = 1
  loop
    execute format('alter table public.trailers drop constraint %I', r.conname);
  end loop;

  -- Falls die Eindeutigkeit als eigener Index angelegt wurde statt als Constraint.
  for r in
    select i.indexrelid::regclass as index_name
      from pg_index i
      join pg_attribute a
        on a.attrelid = i.indrelid
       and a.attnum = i.indkey[0]
     where i.indrelid = 'public.trailers'::regclass
       and i.indisunique
       and not i.indisprimary
       and i.indnatts = 1
       and a.attname = 'plate'
       and not exists (select 1 from pg_constraint c where c.conindid = i.indexrelid)
  loop
    execute format('drop index %s', r.index_name);
  end loop;
end $$;

notify pgrst, 'reload schema';
