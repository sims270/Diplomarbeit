-- Passwörter der fremden Fahrer verschlüsselt speichern (Schritt 2 von 2):
-- die Klartext-Spalte löschen.
--
-- ERST ausführen, wenn die neue App läuft und einmal "Auftrag teilen"
-- gedrückt wurde. Dabei verschlüsselt get-external-driver-password alle
-- vorhandenen Passwörter und leert die Spalte. Steht noch eines im Klartext,
-- bricht diese Migration ab und ändert nichts.
--
-- 20261119180000_store_external_driver_password.sql danach nicht mehr
-- ausführen: Sie würde die Spalte wieder (leer) anlegen.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

do $$
declare
  v_open integer;
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'external_driver_accounts'
       and column_name = 'password'
  ) then
    return;
  end if;

  -- execute, weil es die Spalte beim zweiten Lauf nicht mehr gibt.
  execute 'select count(*) from public.external_driver_accounts where password is not null'
    into v_open;
  if v_open > 0 then
    raise exception
      'Noch % Passwort/Passwörter im Klartext. Zuerst in der App einmal "Auftrag teilen" drücken.',
      v_open;
  end if;

  alter table public.external_driver_accounts drop column password;
end;
$$;

notify pgrst, 'reload schema';
