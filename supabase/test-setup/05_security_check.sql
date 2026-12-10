-- Sicherheits-Prüfung: Sind die Behebungen aus SECURITY_REVIEW.md wirklich
-- in der Datenbank angekommen?
--
-- NUR LESEND. In beiden Projekten ausführen (erst Test, dann Echt).
-- Der SQL Editor zeigt nur das Ergebnis der LETZTEN Abfrage: jede Abfrage
-- einzeln markieren und ausführen (Strg+Enter auf der Markierung).
-- Unter jeder Abfrage steht, was herauskommen soll.

-- === 1. Tabellen ohne RLS (#1/#2) ===========================================
select tablename
  from pg_tables
 where schemaname = 'public'
   and rowsecurity = false
   and tablename <> 'test_environment_marker'
 order by tablename;
-- Erwartet: keine Zeile.

-- === 2. Policies, die auch für nicht angemeldete Nutzer gelten ==============
select tablename, policyname, roles, cmd
  from pg_policies
 where schemaname in ('public', 'storage')
   and (roles @> array['anon']::name[] or roles @> array['public']::name[])
 order by tablename, policyname;
-- Erwartet: höchstens Einträge, die bewusst öffentlich sind (z. B. Website-
-- Kontaktformular). Alles mit Aufträgen, Rechnungen, Fahrern: Fund.

-- === 3. security definer ohne festen search_path ============================
select p.proname
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.prosecdef
   and not exists (
     select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'
   )
 order by p.proname;
-- Erwartet: keine Zeile.

-- === 4. Rolle oder Kennzeichen aus user_metadata (#1, #16) ==================
select p.proname
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and (p.prosrc ilike '%raw_user_meta_data%' or p.prosrc ilike '%user_metadata%')
   and p.proname <> 'audit_row_change'
 order by p.proname;
-- Erwartet: keine Zeile. (audit_row_change liest dort nur den Anzeigenamen.)

select policyname, tablename
  from pg_policies
 where qual ilike '%user_metadata%' or with_check ilike '%user_metadata%'
    or qual ilike '%raw_user_meta_data%' or with_check ilike '%raw_user_meta_data%';
-- Erwartet: keine Zeile.

-- === 5. Kennzeichen in profiles (#16) =======================================
select column_name
  from information_schema.columns
 where table_schema = 'public' and table_name = 'profiles' and column_name = 'license_plate';
-- Erwartet: eine Zeile "license_plate".

-- === 6. Fremdschlüssel: Löschverhalten (#5, #17) =============================
select conname,
       case confdeltype
         when 'r' then 'restrict' when 'a' then 'no action'
         when 'n' then 'set null' when 'c' then 'cascade' else confdeltype::text
       end as on_delete
  from pg_constraint
 where conname in (
   'invoice_items_order_id_fkey',
   'invoice_items_external_order_id_fkey',
   'orders_assigned_to_fkey',
   'tank_entries_driver_id_fkey',
   'orders_created_by_fkey',
   'external_orders_created_by_fkey'
 )
 order by conname;
-- Erwartet (6 Zeilen):
--   invoice_items_*_fkey          → restrict  (verrechnete Aufträge nicht löschbar)
--   orders_assigned_to_fkey       → set null  (Fahrer löschbar, Aufträge bleiben)
--   tank_entries_driver_id_fkey   → set null
--   *_created_by_fkey             → set null

-- === 7. Tankungen auf Plausibilität geprüft (#4) ============================
select tgname
  from pg_trigger
 where tgname = 'tank_entries_check_plausibility' and not tgisinternal;
-- Erwartet: eine Zeile.

-- === 8. Auftrag nur einmal abschließbar (#6) ================================
select proname, prosrc like '%ORDER_ALREADY_COMPLETED%' as schutz_aktiv
  from pg_proc
 where proname = 'complete_order';
-- Erwartet: schutz_aktiv = true (bei jeder Zeile).

-- === 9. Rechnung atomar speichern, eindeutige Belegnummer (#7, #8) ==========
select proname from pg_proc where proname in ('create_invoice', 'save_invoice') order by proname;
-- Erwartet: zwei Zeilen.

select indexname, indexdef
  from pg_indexes
 where schemaname = 'public' and indexname = 'invoices_belegnummer_key';
-- Erwartet: eine Zeile mit "CREATE UNIQUE INDEX".

-- === 10. Fremdfahrer darf nur bestimmte Felder ändern =======================
select proname from pg_proc where proname = 'set_external_order_driver';
-- Erwartet: eine Zeile.

-- === 11. Keine Klartext-Passwörter mehr ======================================
select to_regclass('public.driver_passwords') as alte_tabelle;
-- Erwartet: NULL (Tabelle gelöscht).

select column_name
  from information_schema.columns
 where table_schema = 'public' and table_name = 'external_driver_passwords'
 order by column_name;
-- Erwartet: KEINE Spalte "password" (nur verschlüsselte Spalten, user_id …).

-- === 12. Änderungsprotokoll (20261210120000_audit_log.sql) ===================
select tgrelid::regclass as tabelle, tgname
  from pg_trigger
 where tgname like 'audit_%' and not tgisinternal
 order by 1;
-- Erwartet nach dem Einspielen: 5 Zeilen (orders, external_orders, invoices,
-- invoice_items, credit_notes).

select policyname, cmd from pg_policies where tablename = 'audit_log';
-- Erwartet: genau eine Policy, cmd = SELECT.

-- === ZUSAMMENFASSUNG: alle Prüfungen in einer Tabelle ========================
-- Steht absichtlich ganz unten: Wer die ganze Datei auf einmal ausführt, sieht
-- im SQL Editor genau dieses Ergebnis. Bei FEHLER oder PRÜFEN die passende
-- Einzelabfrage oben ausführen, sie zeigt die Details.
select * from (
  select 1 as nr, 'Tabellen ohne RLS' as pruefung,
         coalesce(string_agg(tablename::text, ', '), '—') as ergebnis,
         case when count(*) = 0 then 'OK' else 'FEHLER' end as status
    from pg_tables
   where schemaname = 'public' and rowsecurity = false
     and tablename <> 'test_environment_marker'
  union all
  select 2, 'Policies für anon/public',
         coalesce(string_agg(tablename::text || '.' || policyname::text, ', '), '—'),
         case when count(*) = 0 then 'OK' else 'PRÜFEN' end
    from pg_policies
   where schemaname in ('public', 'storage')
     and (roles @> array['anon']::name[] or roles @> array['public']::name[])
  union all
  select 3, 'security definer ohne search_path',
         coalesce(string_agg(p.proname::text, ', '), '—'),
         case when count(*) = 0 then 'OK' else 'FEHLER' end
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and not exists (
       select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'
     )
  union all
  select 4, 'Funktionen lesen user_metadata',
         coalesce(string_agg(p.proname::text, ', '), '—'),
         case when count(*) = 0 then 'OK' else 'FEHLER' end
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and (p.prosrc ilike '%raw_user_meta_data%' or p.prosrc ilike '%user_metadata%')
     and p.proname <> 'audit_row_change'
  union all
  select 4, 'Policies lesen user_metadata',
         coalesce(string_agg(tablename::text || '.' || policyname::text, ', '), '—'),
         case when count(*) = 0 then 'OK' else 'FEHLER' end
    from pg_policies
   where qual ilike '%user_metadata%' or with_check ilike '%user_metadata%'
      or qual ilike '%raw_user_meta_data%' or with_check ilike '%raw_user_meta_data%'
  union all
  select 5, 'profiles.license_plate vorhanden',
         case when count(*) = 1 then 'ja' else 'nein' end,
         case when count(*) = 1 then 'OK' else 'FEHLER' end
    from information_schema.columns
   where table_schema = 'public' and table_name = 'profiles' and column_name = 'license_plate'
  union all
  select 6, 'Löschverhalten Fremdschlüssel',
         coalesce(string_agg(conname::text || '=' || confdeltype::text, ', '), '—'),
         case when count(*) filter (
                where (conname::text like 'invoice_items_%' and confdeltype = 'r')
                   or (conname::text not like 'invoice_items_%' and confdeltype = 'n')
              ) = 6 then 'OK' else 'FEHLER' end
    from pg_constraint
   where conname in (
     'invoice_items_order_id_fkey', 'invoice_items_external_order_id_fkey',
     'orders_assigned_to_fkey', 'tank_entries_driver_id_fkey',
     'orders_created_by_fkey', 'external_orders_created_by_fkey'
   )
  union all
  select 7, 'Tankungs-Plausibilität (Trigger)',
         case when count(*) = 1 then 'ja' else 'nein' end,
         case when count(*) = 1 then 'OK' else 'FEHLER' end
    from pg_trigger
   where tgname = 'tank_entries_check_plausibility' and not tgisinternal
  union all
  select 8, 'complete_order nur einmal',
         case when coalesce(bool_and(prosrc like '%ORDER_ALREADY_COMPLETED%'), false)
              then 'ja' else 'nein' end,
         case when coalesce(bool_and(prosrc like '%ORDER_ALREADY_COMPLETED%'), false)
              then 'OK' else 'FEHLER' end
    from pg_proc
   where proname = 'complete_order'
  union all
  select 9, 'create_invoice + save_invoice',
         count(*)::text || ' von 2',
         case when count(*) = 2 then 'OK' else 'FEHLER' end
    from pg_proc
   where proname in ('create_invoice', 'save_invoice')
  union all
  select 9, 'Belegnummer eindeutig',
         coalesce(max(indexdef), '—'),
         case when max(indexdef) ilike 'CREATE UNIQUE INDEX%' then 'OK' else 'FEHLER' end
    from pg_indexes
   where schemaname = 'public' and indexname = 'invoices_belegnummer_key'
  union all
  select 10, 'set_external_order_driver',
         case when count(*) >= 1 then 'ja' else 'nein' end,
         case when count(*) >= 1 then 'OK' else 'FEHLER' end
    from pg_proc
   where proname = 'set_external_order_driver'
  union all
  select 11, 'Tabelle driver_passwords gelöscht',
         coalesce(to_regclass('public.driver_passwords')::text, '—'),
         case when to_regclass('public.driver_passwords') is null then 'OK' else 'FEHLER' end
  union all
  select 11, 'Kein Klartext-Passwort bei Fremdfahrern',
         case when count(*) = 0 then 'keine Spalte password' else 'Spalte password vorhanden' end,
         case when count(*) = 0 then 'OK' else 'FEHLER' end
    from information_schema.columns
   where table_schema = 'public' and table_name = 'external_driver_passwords'
     and column_name = 'password'
  union all
  select 12, 'Änderungsprotokoll: Trigger',
         count(*)::text || ' von 5',
         case when count(*) = 5 then 'OK' else 'FEHLER' end
    from pg_trigger
   where tgname like 'audit\_%' and not tgisinternal
  union all
  select 12, 'Änderungsprotokoll: nur Lese-Policy',
         coalesce(string_agg(policyname::text || ' (' || cmd || ')', ', '), '—'),
         case when count(*) = 1 and bool_and(cmd = 'SELECT') then 'OK' else 'FEHLER' end
    from pg_policies
   where tablename = 'audit_log'
) checks
order by nr, pruefung;
