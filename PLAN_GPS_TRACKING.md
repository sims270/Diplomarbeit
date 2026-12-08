# Plan: GPS-Tracking für TRANSLOG PRO (Fahrer-Handy + externe GPS-Tracker)

## Context
Der Chef soll sehen, wo die LKW sind, gefahrene Routen nachträglich ansehen, Auftraggebern einen
Sendungsverfolgungs-Link schicken und gefahrene Kilometer automatisch bekommen. Positionen sollen aus
zwei Quellen kommen können: dem Handy des Fahrers und fest verbauten GPS-Trackern. Getrackt wird
**nur während einer aktiven Fahrt** (Datenschutz).

Ausgangslage im Code:
- Es gibt noch **keinen Karten-, Standort- oder Realtime-Code**. `app/chef/map.tsx` und
  `app/driver/map.tsx` sind Platzhalter (Driver-Tab mit `href: null` versteckt, Chef-Karte nicht im
  `app/chef/_layout.tsx` eingetragen).
- Keine Pakete wie `expo-location`, `expo-task-manager`, `leaflet`; in `app.json` keine
  Standort-Berechtigungen, kein `android.package`.
- LKW = Tabelle `license_plates`; verknüpft wird überall über den normalisierten Kennzeichen-Schlüssel
  `upper(regexp_replace(x,'\s+','','g'))`. Fahrer → LKW über `profiles.license_plate`,
  Auftrag → Fahrer über `orders.assigned_to`.
- RLS-Muster: `(select public.app_role()) = 'boss'` bzw. `= 'driver'` (aus
  `20260915110000_create_profiles.sql`).
- Fahrer nutzen die App heute **im Browser am Handy**, fast nur **Android**. Chef nutzt die Karte am
  **PC im Browser**.

**Wichtige Folge:** Ein Browser kann den Standort nur senden, solange die Seite offen und der
Bildschirm an ist. Für Weg A (Handy) braucht es daher eine **echte Android-App** (eigener Build).
Weg B (Tracker) funktioniert dagegen auch, wenn die Fahrer weiter den Browser nutzen.

## Architektur (beide Wege münden in dieselben Tabellen)

```
Weg A: Android-App des Fahrers ──(Supabase insert, Fahrer-JWT)──┐
                                                                  ├─> trips / vehicle_positions ──> Chef-Karte (Web, Realtime)
Weg B: GPS-Tracker ─TCP─> Gateway (Traccar) ─HTTP─> Edge Function gps-ingest ┘                 └─> Sendungsverfolgung, km
```

## Schritt 1 – Datenbank (neue Migration, mehrfach ausführbar)
Datei: `supabase/migrations/<zeitstempel>_create_gps_tracking.sql`
- `trips` (eine Fahrt): `id`, `license_plate_key`, `driver_id`, `order_id` (nullable),
  `source` (`phone`/`tracker`), `started_at`, `ended_at`, `distance_m`.
- `vehicle_positions`: `id bigserial`, `trip_id`, `license_plate_key`, `recorded_at`, `lat`, `lon`,
  `speed`, `heading`, `accuracy`, `source`. Indizes auf `(trip_id, recorded_at)` und
  `(license_plate_key, recorded_at desc)`.
- `vehicle_last_position` (eine Zeile je LKW, per Trigger aktualisiert) → in die Publication
  `supabase_realtime` aufnehmen, damit die Chef-Karte live mitläuft.
- `gps_devices` (nur für Weg B): `imei unique`, `license_plate_key`, `token_hash`, `active`.
- `tracking_links` (Sendungsverfolgung): zufälliger `token`, `order_id`, `expires_at`.
- RPCs `start_trip()` / `end_trip()` (security definer, Rollenprüfung über `app_role()`):
  `end_trip` berechnet `distance_m` per Haversine und ignoriert ungenaue Punkte und Sprünge.
- RLS: Fahrer darf nur Positionen **in seine eigene offene Fahrt** schreiben, nichts lesen außer
  der eigenen Fahrt; Chef liest alles; kein Update/Delete vom Client; `anon` hat keinen Zugriff.
- Aufbewahrung (DSGVO): Positionen nach X Tagen löschen (Vorschlag 90 Tage; Fahrten mit km bleiben).
- Service anlegen: `app/services/trackingService.ts` (Kopfkommentar mit Verweis auf die Migration,
  Listen über `lib/fetchAll.ts`).

## Schritt 2 – Chef-Live-Karte (Web)
- `app/chef/map.web.tsx` mit **Leaflet** (`leaflet` + `react-leaflet`); `app/chef/map.tsx` bleibt
  nativer Platzhalter. Leaflet erst im `useEffect` laden, weil beim statischen Vorrendern kein
  `window` existiert (vgl. Absicherung in `lib/supabase.ts`).
- Karten-Kacheln: Anbieter mit Gratis-Kontingent (z. B. MapTiler oder Stadia), weil die
  OpenStreetMap-Server keine gewerbliche Nutzung erlauben. Host in der CSP in `vercel.json`
  (`img-src`, ggf. `connect-src`) eintragen.
- Inhalt: Marker je LKW aus `vehicle_last_position` (Realtime-Abo), Klick → Fahrer, Auftrag, Zeit
  der letzten Meldung. Zweite Ansicht „Fahrtverlauf“: Fahrt wählen → Linie aus `vehicle_positions`.
- `Stack.Screen` für `map` in `app/chef/_layout.tsx` eintragen und vom Dashboard verlinken.
- Texte in `constants/translations.ts` (de + en), Farben aus `Colors[scheme]`.

## Schritt 3a – Weg A: Android-App für Fahrer
- Pakete: `expo-location`, `expo-task-manager` (mit `npx expo install`, danach `app.json`-Diff prüfen).
- `app.json`: `android.package`, Berechtigungen `ACCESS_FINE_LOCATION`,
  `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION`; Plugin-Konfiguration für expo-location.
- Ablauf: Fahrer tippt „Fahrt starten“ (oder startet einen Auftrag) → `start_trip()` →
  `Location.startLocationUpdatesAsync` mit **sichtbarer Dauer-Benachrichtigung**
  („TRANSLOG PRO zeichnet die Fahrt auf“), ca. alle 30 s / 100 m → Positionen gesammelt hochladen,
  bei fehlendem Netz zwischenspeichern → „Fahrt beenden“ → Updates stoppen, `end_trip()`.
- Build mit **EAS Build** als APK. Für eine Firma ist direktes Installieren der APK einfacher als
  der Play Store (der verlangt für Hintergrund-Standort eine eigene Begründung samt Video).
- Die Web-Version bleibt für alles andere unverändert; im Browser zeigt der Button nur einen
  Hinweis „Tracking nur in der App“.

## Schritt 3b – Weg B: externe GPS-Tracker
- Hardware: verbreitete LKW-Tracker (z. B. Teltonika FMB/FMC-Serie) + IoT-SIM; Einbau mit Zündung
  durch die Werkstatt. Preise beim Händler erfragen.
- Tracker senden ein binäres TCP-Protokoll, das Supabase nicht direkt empfangen kann → **Gateway**:
  **Traccar** (Open Source, auf kleinem Server) mit Positions-Weiterleitung per HTTP. Alternative
  ohne eigenen Server: gehosteter Dienst wie flespi.
- Neue Edge Function `gps-ingest` (ohne JWT-Prüfung, aber mit Geräte-Token im Header, Vergleich gegen
  `gps_devices.token_hash`): IMEI → Kennzeichen → offene Fahrt suchen → Positionen speichern.
  **Ohne offene Fahrt wird verworfen** (nur aktive Fahrt). Fehler über `internalError`.
  Beide Fassungen anlegen: `supabase/functions/gps-ingest/index.ts` und
  `supabase/dashboard-deploy/gps-ingest.ts` (Helfer aus `_shared/` inline).
- Fahrt starten/beenden macht der Fahrer weiter **im Browser** per Button (kein GPS vom Handy nötig).
- Chef-Seite zum Zuordnen Tracker ↔ LKW (unter `app/chef/vehicles/[id]`).

### Kosten Weg B (grobe Schätzung, Stand Dezember 2026)
Software-Lizenzen fallen nicht an (Traccar ist Open Source). Preise gemischt netto/brutto, in
Österreich kommen 20 % USt. dazu; vor dem Kauf aktuelle Preise prüfen.

**Einmalig pro LKW**

| Posten | ca. Preis | Anmerkung |
|---|---|---|
| GPS-Tracker Teltonika FMC130 (4G) | 45–60 € netto | manche Händler bis 75–95 € |
| Kabel, Sicherung, Halterung | ca. 10 € | Schätzung |
| IoT-SIM 1NCE (10 Jahre, 500 MB) | 12 € | einmalig, nur für Firmen |
| Einbau Werkstatt (Plus, Masse, Zündung) | ca. 60–150 € | Schätzung 0,5–1 Std.; bei der Werkstatt anfragen |
| **Summe pro LKW** | **ca. 130–230 €** | |

500 MB reichen voraussichtlich mehrere Jahre (ca. 5–10 MB/Monat bei einer Position alle 30 s,
nur bei Zündung an).

**Laufend (für alle LKW zusammen)**

| Posten | ca. Preis/Monat | Anmerkung |
|---|---|---|
| Kleiner Server für Traccar (z. B. Hetzner) | ca. 5–8 € | Preise 2026 geändert, aktuell prüfen |
| Supabase | 0 € oder ca. 23 € | Free-Tier hat 500 MB Datenbank; bei ca. 10 LKW und 90 Tagen Aufbewahrung grob 150–250 MB Positionen → evtl. Pro-Tarif (25 USD) nötig oder seltener speichern |
| SIM | 0 € | für 10 Jahre bezahlt |
| **Summe** | **ca. 6–31 €** | |

**Beispiel-Flotten**

| | 5 LKW | 10 LKW | 20 LKW |
|---|---|---|---|
| Einmalig | ca. 650–1.150 € | ca. 1.300–2.300 € | ca. 2.600–4.600 € |
| Laufend/Monat | ca. 6–31 € | ca. 6–31 € | ca. 8–31 € |

Zum Vergleich: Fertige Telematik-Anbieter liegen meist bei ca. 10–40 € pro LKW und Monat
(10 LKW ≈ 100–400 €/Monat). Dafür betreibt man bei der eigenen Lösung Server und Updates selbst;
die eigene Entwicklungszeit ist nicht eingerechnet.

**Empfehlung:** Zuerst **ein** Testgerät mit SIM (ca. 70 € + Einbau) in einen LKW einbauen und die
ganze Kette im Test-Projekt prüfen, bevor die Flotte ausgerüstet wird.

Quellen (abgerufen Dezember 2026): Händlerpreise FMC130 (industry-electronics.com, voelkner.de,
iot-shop.de, kiloelectronics.com), 1nce.com/preise, bitdoze.com und hetzner.com (Server-Preise),
homeandsmart.de (Einbaukosten Pkw als Anhaltspunkt).

## Schritt 4 – Sendungsverfolgung
- Chef erzeugt beim Auftrag einen Link (`tracking_links`), gültig bis Auftragsende.
- Öffentliche Seite `app/track/[token].tsx` (ohne Login) ruft Edge Function `tracking-public` auf,
  die **nur** die letzte Position des LKW zu diesem Auftrag liefert, solange er aktiv ist – keine
  Fahrernamen, keine anderen Aufträge.

## Schritt 5 – Automatische Kilometer
- `trips.distance_m` je Fahrt (aus Schritt 1); Summen je LKW und Auftrag in Chef-Ansicht.
- Anbindung an Reisekosten / km-Stand von `license_plates` erst später und nur nach Absprache
  (Werte nicht automatisch überschreiben).

## Datenschutz / Recht (vor dem Echtbetrieb klären)
- Ortung von Arbeitnehmern ist in Österreich eine Kontrollmaßnahme: mit Betriebsrat
  Betriebsvereinbarung (§ 96 ArbVG), ohne Betriebsrat schriftliche Zustimmung der Fahrer
  (§ 10 AVRAG). Bitte rechtlich prüfen lassen.
- Datenschutzerklärung (`app/business/` Datenschutz) und Info für die Fahrer ergänzen.
- Sichtbare Anzeige in der App, wann getrackt wird; Löschfrist umsetzen.

## Reihenfolge-Empfehlung
1. Schritt 1 + 2 (mit Testpositionen aus `scripts/seed-test.mjs`) – sichtbares Ergebnis ohne Hardware.
2. Schritt 3a (Android-App) – keine Hardwarekosten.
3. Schritt 3b (Tracker), sobald ein Testgerät da ist.
4. Schritt 4 und 5.

Alles auf `test`/Feature-Branch, Migration und Functions zuerst ins Test-Projekt
(`xwygtudluxcxrdhupcfw`), dann Echtprojekt, dann App mergen.

## Offene Entscheidungen
- Löschfrist der Positionen (Vorschlag 90 Tage)
- Gateway: Traccar selbst betreiben oder gehosteter Dienst
- Kartenanbieter (MapTiler / Stadia)
- APK direkt verteilen oder Play Store

## Überprüfung
- `npx tsc --noEmit`, `npm run lint`, `npx expo export -p web` (Karte darf beim Vorrendern nicht abstürzen).
- RLS im Test-Projekt: Fahrer kann keine fremden Positionen lesen/schreiben, `anon` sieht nichts.
- Weg A: Android-Emulator mit simulierter Route bzw. Testhandy, App im Hintergrund, Bildschirm aus.
- Weg B: `gps-ingest` mit `curl` und Testdaten aufrufen (mit/ohne gültigen Token, mit/ohne offene Fahrt);
  danach echtes Gerät über Traccar.
- Sendungsverfolgung: Link im privaten Fenster öffnen, nach Auftragsende muss er ungültig sein.
- Keine Tests vorhanden – im Ergebnis klar sagen, was nicht getestet wurde.
