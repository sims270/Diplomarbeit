-- Passwörter der eigenen Fahrer speichern, damit der Chef sie nachschauen kann.
--
-- Bisher sah der Chef das Passwort eines Fahrers nur beim Eintippen. Hat ein
-- Fahrer es vergessen, musste der Chef ein neues vergeben. Jetzt steht es im
-- Klartext in public.driver_passwords, wie bei den fremden Fahrern
-- (20261119180000_store_external_driver_password.sql). Das ist eine bewusste
-- Entscheidung des Unternehmens: Wer die Tabelle lesen kann, kennt die
-- Zugänge aller Fahrer. Das Passwort des Chefs wird weiterhin nirgends
-- gespeichert.
--
-- Lesen darf nur der Chef. Für Fahrer gibt es keine Policy, und schreiben
-- darf kein Client: Geschrieben wird nur von den Edge Functions
-- create-driver und update-driver (service_role). Fahrer können ihr Passwort
-- in der App nicht selbst ändern, der gespeicherte Wert bleibt also aktuell.
-- Wird das Fahrerkonto gelöscht, verschwindet das Passwort per Cascade.
--
-- Bestehende Fahrer haben noch keinen Eintrag. Ihr Passwort ist erst zu
-- sehen, wenn der Chef einmal ein neues vergibt.
--
-- Vor den neuen Fassungen von create-driver und update-driver einspielen.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

create table if not exists public.driver_passwords (
  user_id uuid primary key references auth.users (id) on delete cascade,
  password text not null,
  updated_at timestamptz not null default now()
);

alter table public.driver_passwords enable row level security;

-- Clients dürfen nur lesen, und das nur als Chef.
revoke all on table public.driver_passwords from anon;
revoke insert, update, delete on table public.driver_passwords from authenticated;
grant select on table public.driver_passwords to authenticated;

drop policy if exists "Boss can read driver passwords" on public.driver_passwords;
create policy "Boss can read driver passwords"
  on public.driver_passwords for select
  to authenticated
  using ((select public.app_role()) = 'boss');

notify pgrst, 'reload schema';
