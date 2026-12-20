-- Der Chef darf Tankungen nachtragen, wenn ein Fahrer es vergessen hat.
--
-- Bisher durfte nur der Fahrer Tankungen anlegen, und nur auf sich selbst
-- ("Driver can create own tank entries", 20260915110000_create_profiles.sql).
-- Diese Policy bleibt unverändert, dazu kommt eine eigene für den Chef.
--
-- driver_id ist entweder ein eigener Fahrer oder leer, wenn der Chef nicht
-- weiß, wer getankt hat (nullable seit
-- 20261118120000_keep_history_when_deleting_driver.sql). Auf sich selbst oder
-- auf einen Fremdfahrer kann er keine Tankung eintragen.
--
-- Die Trigger gelten auch hier: check_tank_entry_plausibility prüft
-- Kennzeichen, km-Sprung und Datum, sync_license_plate_km zieht den km-Stand
-- nach. Ein älterer, nachgetragener Stand setzt den LKW wegen greatest()
-- nicht zurück.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

drop policy if exists "Boss can create tank entries" on public.tank_entries;
create policy "Boss can create tank entries"
  on public.tank_entries for insert
  to authenticated
  with check (
    (select public.app_role()) = 'boss'
    and (
      tank_entries.driver_id is null
      or exists (
        select 1
          from public.profiles p
         where p.id = tank_entries.driver_id
           and p.role = 'driver'
      )
    )
  );

notify pgrst, 'reload schema';

-- Kontrolle: muss eine Zeile liefern.
select policyname, cmd
  from pg_policies
 where schemaname = 'public'
   and tablename = 'tank_entries'
   and policyname = 'Boss can create tank entries';
