-- Passwörter der eigenen Fahrer nicht mehr speichern.
--
-- Seit 20261130100000_store_driver_password.sql standen sie im Klartext in
-- public.driver_passwords, damit der Chef sie nachschauen konnte. Wer die
-- Tabelle lesen kann, kennt damit die Zugänge aller Fahrer. Die Tabelle
-- fällt deshalb samt Inhalt weg. Supabase Auth speichert ohnehin nur einen
-- Hash, und der reicht zum Anmelden.
--
-- Die Fahrer melden sich weiter mit ihrem bisherigen Passwort an. Hat einer
-- es vergessen, vergibt der Chef in der Fahrerverwaltung ein neues.
--
-- Danach die neuen Fassungen von create-driver und update-driver einspielen.
-- Die alten laufen ohne die Tabelle weiter, schreiben aber Fehler ins Log.
--
-- 20261130100000_store_driver_password.sql danach nicht mehr ausführen: Sie
-- würde die Tabelle wieder (leer) anlegen.
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

drop table if exists public.driver_passwords;

notify pgrst, 'reload schema';
