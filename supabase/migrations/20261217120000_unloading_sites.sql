-- Entladestellen samt Adresse, passend zur Ladefirma zuerst.
--
-- Bisher hatte die Entladefirmen-Liste (unloading_companies) nur Namen, die
-- Adresse musste der Chef jedes Mal neu eintippen. Die Adressen stehen aber
-- längst in den Aufträgen: Jeder eigene und jeder Fremdauftrag speichert
-- Entladefirma und Entladeadresse. Diese Funktion liest daraus die
-- Standorte (Firma + Adresse; eine Firma mit zwei Lagern steht zweimal da)
-- und zählt, wie oft jeder schon mit der angegebenen Ladefirma gefahren
-- wurde. Damit stehen im Formular die passenden Entladestellen oben.
--
-- Firmen aus unloading_companies, die noch in keinem Auftrag vorkommen
-- (etwa aus import-entladefirmen.sql), kommen ohne Adresse dazu.
--
-- Namen und Adressen werden wie im Dropdown bereinigt (geschützte und
-- doppelte Leerzeichen, Groß-/Kleinschreibung beim Vergleich), damit
-- "Lager  Graz" und "Lager Graz" ein Standort sind.
--
-- Nur für den Chef. Mehrfach ausführbar.

create or replace function public.clean_company_text(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(replace(coalesce(p, ''), chr(160), ' '), '\s+', ' ', 'g'));
$$;

create or replace function public.unloading_sites(p_loading_company text default null)
returns table (name text, address text, matches integer, last_used timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_loading text := lower(public.clean_company_text(p_loading_company));
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef sieht die Entladestellen'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  with used as (
    select public.clean_company_text(o.unloading_company) as site_name,
           public.clean_company_text(o.unloading_address) as site_address,
           lower(public.clean_company_text(o.loading_company)) as loading_key,
           coalesce(o.updated_at, o.created_at) as used_at
      from public.orders o
    union all
    select public.clean_company_text(e.unloading_company),
           public.clean_company_text(e.unloading_address),
           lower(public.clean_company_text(e.loading_company)),
           coalesce(e.updated_at, e.created_at)
      from public.external_orders e
  ),
  sites as (
    -- Je Standort die zuletzt verwendete Schreibweise.
    select (array_agg(u.site_name order by u.used_at desc))[1] as site_name,
           (array_agg(u.site_address order by u.used_at desc))[1] as site_address,
           (count(*) filter (where v_loading <> '' and u.loading_key = v_loading))::integer as hits,
           max(u.used_at) as used_at
      from used u
     where u.site_name <> ''
     group by lower(u.site_name), lower(u.site_address)
  )
  select s.site_name, s.site_address, s.hits, s.used_at
    from sites s
  union all
  select public.clean_company_text(c.name), ''::text, 0, null::timestamptz
    from public.unloading_companies c
   where public.clean_company_text(c.name) <> ''
     and not exists (
       select 1 from sites s
        where lower(s.site_name) = lower(public.clean_company_text(c.name))
     );
end;
$$;

revoke all on function public.unloading_sites(text) from public;
revoke all on function public.unloading_sites(text) from anon;
grant execute on function public.unloading_sites(text) to authenticated;

notify pgrst, 'reload schema';
