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
