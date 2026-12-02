-- Passwörter der fremden Fahrer verschlüsselt speichern (Schritt 1 von 2).
--
-- Seit 20261119180000_store_external_driver_password.sql stehen sie im
-- Klartext in external_driver_accounts.password, weil "Auftrag teilen" sie
-- mitschickt, ohne dass sich das Passwort ändert. Das bleibt so, aber ab
-- jetzt steht hier nur noch verschlüsselter Text. Der Schlüssel liegt im
-- Secret EXTERNAL_PASSWORD_KEY der Edge Functions, nicht in der Datenbank.
--
-- Kein Client darf die Tabelle lesen, auch der Chef nicht: Entschlüsselt wird
-- nur in get-external-driver-password, ein Passwort pro Aufruf. Wird der
-- Zugang gelöscht, verschwindet der Eintrag per Cascade.
--
-- Die bisherigen Klartext-Passwörter kann SQL nicht verschlüsseln (der
-- Schlüssel ist hier nicht bekannt). Das macht get-external-driver-password
-- beim ersten "Auftrag teilen" für alle Zugänge auf einmal. Danach folgt
-- 20261202120000_drop_external_driver_password_plaintext.sql.
--
-- Reihenfolge: Secret anlegen, diese Migration, dann create-external-driver,
-- reset-external-driver-password und get-external-driver-password, dann App.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create table if not exists public.external_driver_passwords (
  user_id uuid primary key
    references public.external_driver_accounts (user_id) on delete cascade,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

-- Absichtlich ohne Policy: Nur die Edge Functions (service_role) kommen dran.
alter table public.external_driver_passwords enable row level security;
revoke all on table public.external_driver_passwords from anon, authenticated;
grant select, insert, update, delete on table public.external_driver_passwords to service_role;

notify pgrst, 'reload schema';
