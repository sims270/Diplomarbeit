-- Der fremde Frächter lädt seinen Transportauftrag als PDF in der App.
--
-- Es ist dasselbe PDF wie in der E-Mail, also mit Frachtsatz, Terminzuschlag
-- und Zahlungsziel. Diese Angaben und der Empfänger fehlen bewusst in
-- get_my_external_orders (Auftragsliste). Statt sie dort aufzunehmen, gibt
-- eine eigene Funktion sie je Auftrag heraus: So kommen die Preise nur beim
-- Herunterladen mit und nicht in jeder Liste.
--
-- is_my_external_order prüft Zuweisung und gültigen Zugang
-- (20260915130000_external_driver_access.sql). Kundenpreis und Auftraggeber
-- kommen nicht mit, die gehen den Frächter nichts an.
--
-- Mehrfach ausführbar.

create or replace function public.get_my_transport_order(p_order_id uuid)
returns table (
  recipient_company text,
  recipient_contact text,
  recipient_address text,
  freight_rate text,
  deadline_surcharge text,
  payment_terms text
)
language sql
stable
security definer
set search_path = public
as $$
  select e.recipient_company, e.recipient_contact, e.recipient_address,
         e.freight_rate, e.deadline_surcharge, e.payment_terms
    from public.external_orders e
   where e.id = p_order_id
     and public.is_my_external_order(p_order_id::text, false);
$$;

revoke all on function public.get_my_transport_order(uuid) from public;
revoke all on function public.get_my_transport_order(uuid) from anon;
grant execute on function public.get_my_transport_order(uuid) to authenticated;

notify pgrst, 'reload schema';

-- Kontrolle: muss "true" liefern.
select to_regprocedure('public.get_my_transport_order(uuid)') is not null as funktion_vorhanden;
