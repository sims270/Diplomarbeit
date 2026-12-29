-- Einmalpasswort für fremde Fahrer, Teil 1: Spalten und Auskunft.
--
-- Das Passwort aus der Mail des Chefs ist nur noch der Einstieg: Beim ersten
-- Anmelden legt die Firma ein eigenes fest (Edge Function
-- set-external-password), das weder die App noch der Chef kennt.
--
-- Diese Migration sperrt noch nichts. Scharf geschaltet wird erst mit
-- 20261230110000_enforce_external_own_password.sql.
--
-- Reihenfolge: diese Migration, dann create-external-driver,
-- reset-external-driver-password und set-external-password, dann App.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Stand des Passworts am Zugang -------------------------------------------
-- own_password_at: seit wann ein selbst gewähltes Passwort gilt. Leer = noch das
-- Einmalpasswort. Bestehende Zugänge sind damit automatisch "noch zu ändern".
-- one_time_expires_at: bis wann sich mit dem Einmalpasswort ein eigenes
-- festlegen lässt. Leer = ohne Frist, nur bei Zugängen von vor dieser Migration.
--
-- Kein Client darf die Spalten schreiben: authenticated hat seit
-- 20260915130000_external_driver_access.sql nur update (expires_on, label).
alter table public.external_driver_accounts
  add column if not exists own_password_at timestamptz,
  add column if not exists one_time_expires_at timestamptz;

-- --- 2. Der eigene Zugang --------------------------------------------------------
-- Wie in 20260915130000, dazu must_change_password und one_time_expired. Der
-- Rückgabetyp ändert sich, deshalb vorher löschen.
drop function if exists public.get_my_external_access();

create or replace function public.get_my_external_access()
returns table (
  username text,
  label text,
  expires_on date,
  is_active boolean,
  must_change_password boolean,
  one_time_expired boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select a.username, a.label, a.expires_on,
         a.expires_on >= public.vienna_today(),
         a.own_password_at is null,
         a.own_password_at is null
           and a.one_time_expires_at is not null
           and a.one_time_expires_at <= now()
    from public.external_driver_accounts a
   where a.user_id = auth.uid()
     and public.app_role() = 'external_driver';
$$;

revoke all on function public.get_my_external_access() from public;
revoke all on function public.get_my_external_access() from anon;
grant execute on function public.get_my_external_access() to authenticated;

notify pgrst, 'reload schema';
