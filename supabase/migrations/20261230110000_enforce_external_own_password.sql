-- Einmalpasswort für fremde Fahrer, Teil 2: scharf schalten.
--
-- ERST AUSFÜHREN, wenn 20261230100000_external_one_time_password.sql, die Edge
-- Functions und die App eingespielt sind UND ein Zugang den Wechsel einmal
-- durchlaufen hat. Vorher sperrt diese Migration alle fremden Fahrer aus.
--
-- Ab hier gibt die Datenbank mit einem Einmalpasswort nichts mehr heraus, auch
-- wenn jemand die App umgeht. Aufträge, Belege, Rechnungen und Transportauftrag
-- hängen alle an has_active_external_access().
--
-- Zurücknehmen: dieselbe Funktion ohne die Zeile mit own_password_at ausführen
-- (Fassung aus 20260915130000_external_driver_access.sql).
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create or replace function public.has_active_external_access()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.app_role() = 'external_driver'
     and exists (
       select 1
         from public.external_driver_accounts a
        where a.user_id = auth.uid()
          and a.expires_on >= public.vienna_today()
          and a.own_password_at is not null
     );
$$;

revoke all on function public.has_active_external_access() from public;
revoke all on function public.has_active_external_access() from anon;
grant execute on function public.has_active_external_access() to authenticated;

notify pgrst, 'reload schema';
