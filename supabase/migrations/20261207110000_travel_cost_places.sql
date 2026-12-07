-- Reisekosten: freiwilliger Ort je Abschnitt, z. B. "A-8010 Graz" beim
-- Inland oder "F-75001 Paris" im Ausland. Nur Text für den Chef; gerechnet
-- wird nur mit dem Land (lib/travelCosts.ts liest die Felder nicht), und in
-- der Excel steht nur das Land. Damit bleibt das Feld "Land" sauber und die
-- App erkennt das Land immer.
--
-- Mehrfach ausführbar.

alter table public.travel_cost_entries
  add column if not exists inland_place text not null default '',
  add column if not exists abroad_place text not null default '';

-- Der Fahrer darf nur die Zettel-Spalten ändern (siehe
-- 20261206100000_travel_costs.sql); die Orte gehören dazu.
grant update (inland_place, abroad_place) on public.travel_cost_entries to authenticated;

notify pgrst, 'reload schema';
