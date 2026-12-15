-- Länderkürzel vor der PLZ bei ausländischen Frachtführern und bei Pavlos.
--
-- Die Frachtführer (carrier_companies) haben keine UID-Nummer, deshalb hat
-- 20261119230000_fix_foreign_postcodes.sql sie nicht erfasst: Ihre PLZ stehen
-- ohne Kürzel in der Tabelle. Die App setzte früher "A-" davor — so stand
-- auf dem Transportauftrag "A-59757 Arnsberg" statt "D-59757 Arnsberg".
--
-- Das Land wird hier NICHT aus der PLZ geraten, sondern ist je Firma
-- namentlich festgelegt, abgelesen an Firmenname und Ort (Liste vom
-- 15.12.2026). Kürzel wie auf den Autokennzeichen, passend zu "D-" und den
-- Kürzeln der Rechnung (export-invoice, COUNTRY_NAMES).
--
-- Pavlos Trucks and Trailers (site_companies) ist griechisch; die UID beginnt
-- mit "EL", das kannte die Migration vom 19.11. nicht.
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar: Geändert wird
-- nur eine PLZ ohne Kürzel oder mit einem falschen "A-" vor fünf Ziffern
-- (Österreich hat nur vierstellige PLZ). Eine PLZ, die der Chef schon
-- ausgebessert hat, bleibt.
--
-- Danach im SQL Editor die Kontrollabfrage am Ende einzeln ausführen.

with land(name, code) as (
  values
    -- Deutschland
    ('ANSH GmbH', 'D'),
    ('Arends Transport und Logistik GmbH', 'D'),
    ('Audi Zentrum Ingolstadt, Karl Brod GmbH', 'D'),
    ('Autohaus von Keitz GmbH & Co KG', 'D'),
    ('BTK Befrachtungs- und Transportkontor GmbH', 'D'),
    ('DKV EURO SERVICE GmbH & Co KG', 'D'),
    ('DKV Service GmbH + Co KG', 'D'),
    ('DSV Air & Sea Germany GmbH', 'D'),
    ('Emons Spedition GmbH & Co. KG', 'D'),
    ('FairsCargo GmbH', 'D'),
    ('Gebr. Bräuer GmbH', 'D'),
    ('HAS Antriebstechnik GmbH', 'D'),
    ('Honisch Spedition GmbH & Co KG', 'D'),
    ('Inh. Vassiliy Fedortschuk', 'D'),
    ('Isentaler Transporte GmbH', 'D'),
    ('JE.TS GmbH Spedition', 'D'),
    ('Josef Heuel GmbH', 'D'),
    ('Krug Transporte Kiel GmbH & Co. KG', 'D'),
    ('Max Müller Spedition GmbH', 'D'),
    ('Michl Spedition und Logistik GmbH', 'D'),
    ('Mielke Logistik GmbH', 'D'),
    ('Pantel Transport & Logistik GmbH', 'D'),
    ('Plus-X GmbH', 'D'),
    ('rapido-logistic GmbH', 'D'),
    ('Rosenthal Zaunanlagen GmbH', 'D'),
    ('Schenker Deutschland AG', 'D'),
    ('Schnellfracht Express Solutions GmbH', 'D'),
    ('Solid-Hebezeuge und Prüfservice GmbH', 'D'),
    ('Spedition Bender GmbH', 'D'),
    ('SUN Global Logistics Solutions GmbH', 'D'),
    ('Thomas Scheder Schwertransporte GmbH', 'D'),
    ('TimoCom GmbH', 'D'),
    ('Transporeon GmbH', 'D'),
    -- Tschechien
    ('4Cargo s.r.o.', 'CZ'),
    ('Autodoprava Podhorní s.r.o.', 'CZ'),
    ('Emil Maryska', 'CZ'),
    ('EP-Eurologistik s.r.o.', 'CZ'),
    ('Hansetrans s.r.o.', 'CZ'),
    ('JaHaK Trans s.r.o.', 'CZ'),
    ('Jiri Karlicek - DELTATRANS', 'CZ'),
    ('Libor transport s.r.o.', 'CZ'),
    ('LineSonati s.r.o.', 'CZ'),
    ('Magic Hodonice s.r.o.', 'CZ'),
    ('NIKA Logistics a.s.', 'CZ'),
    ('Sauerstein s.r.o.', 'CZ'),
    ('Schwarz-Transport s.r.o.', 'CZ'),
    ('TOMsped s.r.o.', 'CZ'),
    -- Slowakei
    ('B&B TEAM SPED s.r.o.', 'SK'),
    ('Crosseuropa Sped s.r.o.', 'SK'),
    ('M&T&D s.r.o.', 'SK'),
    ('ROMIRA s.r.o.', 'SK'),
    ('SMX, s.r.o.', 'SK'),
    -- Kroatien
    ('Bor Trans vl. Marijana Borsic', 'HR'),
    ('CARGOTRANS d.o.o.', 'HR'),
    ('DŽAJIC-LOGISTIKA D.O.O.', 'HR'),
    ('Garic Ivica d.o.o.', 'HR'),
    ('GOTRA logistika d.o.o.', 'HR'),
    ('HA-TRANS d.o.o.', 'HR'),
    ('K-TRANS, prijevoznicki obrt, vl. NENAD KLASIC', 'HR'),
    ('Kraljevic LTI d.o.o.', 'HR'),
    ('LA LOG d.o.o.', 'HR'),
    ('Livaja Transporti, vl. Marinko Livaja', 'HR'),
    ('Mandaric Sped d.o.o.', 'HR'),
    ('Mega Kr logistika d.o.o.', 'HR'),
    ('PREMUŽIC TRANSPORTI D.O.O.', 'HR'),
    ('PRIJEVOZ MARIC d.o.o.', 'HR'),
    ('TEHNIX d.o.o.', 'HR'),
    ('Transport Javoric - Ankica Javoric', 'HR'),
    -- Bosnien und Herzegowina
    ('BHL Transport & Logistics', 'BIH'),
    ('Blitz d.o.o.', 'BIH'),
    ('Euro Limun d.o.o.', 'BIH'),
    ('Nevres Trans d.o.o.', 'BIH'),
    ('NV Transport Boris Stanisljevic s.p. Kotor Varos', 'BIH'),
    -- Serbien
    ('EMDESET d.o.o.', 'SRB'),
    ('EMDESET d.o.o. Prijepolje', 'SRB'),
    -- Rumänien
    ('Bia Falk Logistics Srl', 'RO'),
    ('CARGO DYVAGRI SRL', 'RO'),
    ('Ecotech Maxspeed S.R.L.', 'RO'),
    ('EVOL FLEETSUPPORT s.r.l.', 'RO'),
    ('Express Agabaritic srl', 'RO'),
    ('IRRA TRUCKLINE S.R.L.', 'RO'),
    ('LAREBO SPEDITION SRL', 'RO'),
    ('LKW Trojak s.r.l.', 'RO'),
    ('Nick Trans Top 2000 srl', 'RO'),
    ('Romex srl', 'RO'),
    ('RONTRANSMAR srl', 'RO'),
    ('S. C. Daily Trans s.r.l.', 'RO'),
    ('S. C. MARY & LARY SPEDITION SRL', 'RO'),
    ('S.C. CDI Logistic Serv s.r.l.', 'RO'),
    ('SC MOLDIS CAR SRL', 'RO'),
    ('Sc Proconex Srl', 'RO'),
    ('SC Stokker Logistics srl', 'RO'),
    ('SC WINNER SPED SRL', 'RO'),
    ('Schnell Heavy Logistics srl', 'RO'),
    -- Polen
    ('Elmark Transport Sp. z.o.o.', 'PL'),
    ('KK SERWIS - NIKODEM KLUCZYK', 'PL'),
    ('STItrans Sp. z.o.o.', 'PL'),
    -- Italien
    ('TD ITALIA s.r.l.', 'I'),
    -- Nachtrag aus der Kontrollabfrage (Firmen nach "T" in der Liste)
    ('Transporti PERVAN d.o.o.', 'HR'),
    ('Transporti TRSTENJACKI', 'HR'),
    ('Truck Servis vl. Ferdo Podhraski', 'HR'),
    ('Velický - Nákladná doprava s.r.o.', 'SK'),
    ('WOEHL & CIE', 'F'),
    ('ZANA d.o.o.', 'BIH')
)
update public.carrier_companies c
   set plz = l.code || '-' || regexp_replace(btrim(c.plz), '^A\s*-\s*', '', 'i')
  from land l
 where lower(btrim(c.name)) = lower(l.name)
   and (c.plz ~ '^\s*\d+\s*$' or c.plz ~* '^\s*A\s*-\s*\d{5}\s*$');

update public.site_companies
   set plz = 'GR-' || btrim(plz)
 where name = 'Pavlos Trucks and Trailers O. E.'
   and plz ~ '^\s*\d+\s*$';

-- Kontrolle (einzeln ausführen): Frachtführer, die noch ohne Kürzel sind.
-- Österreichische (vierstellige PLZ) dürfen ohne bleiben, die App setzt "AT-".
-- select name, strasse, plz, ort from public.carrier_companies
--  where plz ~ '^\s*\d{5,}\s*$' or plz ~* '^\s*A\s*-\s*\d{5}' order by name;
