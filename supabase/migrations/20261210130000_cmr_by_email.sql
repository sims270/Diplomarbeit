-- CMR per E-Mail bei Fremdaufträgen.
--
-- Manche fremden Firmen schicken den CMR per E-Mail, statt ihn in der App
-- hochzuladen. Der Chef vermerkt das am Fremdauftrag (Kasten "CMR per
-- E-Mail" unter der Auftragsbestätigung) und kann die Datei aus der E-Mail
-- selbst zu den Belegen legen. So sieht man später, warum ein erledigter
-- Fremdauftrag keinen Beleg vom fremden Fahrer hat.
--
-- Setzt 20260915130000_external_driver_access.sql voraus (Belege der
-- Fremdaufträge, public.app_role()). Mehrfach ausführbar.

-- --- 1. Vermerk am Fremdauftrag ---------------------------------------------
-- Zeitpunkt des Eintrags, null = nicht per E-Mail. Setzt nur der Chef (Policy
-- "Boss can edit external orders"). Der fremde Fahrer schreibt nicht direkt
-- in die Tabelle, sondern nur über complete_external_order und
-- set_external_order_driver.
alter table public.external_orders
  add column if not exists cmr_by_email_at timestamptz;

-- Eine erste Fassung dieser Migration hatte eine Ja/Nein-Spalte
-- cmr_by_email. Falls sie schon eingespielt wurde: Vermerke übernehmen
-- (ohne einen neueren Zeitpunkt zu überschreiben), dann die Spalte entfernen.
do $$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'external_orders'
       and column_name = 'cmr_by_email'
  ) then
    execute 'update public.external_orders
                set cmr_by_email_at = coalesce(updated_at, now())
              where cmr_by_email and cmr_by_email_at is null';
    execute 'alter table public.external_orders drop column cmr_by_email';
  end if;
end;
$$;

-- --- 2. Chef lädt Belege zu Fremdaufträgen hoch ------------------------------
-- Derselbe Ordner je Auftrag wie beim fremden Fahrer. Am Auftrag vermerkt
-- wird die Datei danach über add_order_document, das den Chef schon zulässt
-- (can_write_order_documents). Lesen darf der Chef diese Belege schon immer
-- ("Boss reads documents of external orders").
--
-- Bewusst kein Löschen: Der Chef darf im Bucket order-documents nichts
-- entfernen, aufgeräumt wird nur über eine Edge Function.
drop policy if exists "Boss uploads documents for external orders" on storage.objects;
create policy "Boss uploads documents for external orders"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'order-documents'
    and (select public.app_role()) = 'boss'
    and exists (
      select 1
        from public.external_orders e
       where e.id::text = (storage.foldername(name))[1]
    )
  );

notify pgrst, 'reload schema';
