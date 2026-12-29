# Plan: BMD-Buchungsexport für Ausgangsrechnungen (CSV)

Stand: 29.12.2026. **Umgesetzt**, etwas anders als unten geplant: Die CSV baut die App selbst
(`lib/bmdExport.ts`, `app/services/bmdExportService.ts`, Bildschirm `app/chef/bmd-export.tsx`),
es gibt keine Edge Function. Datenbank: `supabase/migrations/20261230120000_bmd_export.sql`.
Format nach der Beispieldatei aus BMD: Erlöse je LKW aufgeteilt (Tabelle `bmd_erloeskonten`),
Buchungsdatum = Rechnungsdatum, Fremdaufträge auf 4000/4050, Drittland wird nicht exportiert.
Der Text unten ist der ursprüngliche Plan.

## Worum es geht
Das Unternehmen bucht die Ausgangsrechnungen an Kunden heute von Hand in **BMD NTCS**.
Die App hat alle nötigen Werte bereits:
- je Rechnung: Belegnummer, Rechnungsdatum, Netto, USt-Satz, USt-Betrag, Endbetrag
  (Tabelle `invoices`, `InvoiceHeader` in `app/services/invoiceService.ts`)
- je Kunde: BMD-Kontonummer und UID (`site_companies.bmd_kto_nr`, `uid_nummer`)

Ziel: Der Chef lädt eine CSV-Datei herunter und importiert sie in BMD. Das Unternehmen muss
die Buchungen dann nur noch kontrollieren.

## Bereits entschieden
- Programm: **BMD NTCS**
- Belege: nur **Rechnungen zu Aufträgen** (Einzel- und Sammelrechnungen). Keine Rechnungen
  ohne Auftrag (`free-invoice`), keine erhaltenen Gutschriften.
- Auswahl: **nur Rechnungen, die noch nicht in BMD gebucht sind**. Nichts darf doppelt
  gebucht werden oder verloren gehen.
- Spaltenformat: richtet sich nach einer **Beispiel-Importdatei aus BMD** (siehe unten).

## Offen: Beispiel-CSV aus BMD (blockiert die Umsetzung)
Die Beispieldatei kommt aus der Buchhaltung und fehlt noch. **Erst damit anfangen, wenn sie
da ist.** Aus ihr abzulesen:
- Spaltennamen und Reihenfolge (z. B. satzart, konto, gkonto, belegnr, belegdat, buchsymbol,
  buchcode, prozent, steuer, betrag, mwst, text, uid …)
- Trennzeichen (meist `;`), Dezimalkomma, Datumsformat, Zeichensatz (BMD meist
  ANSI/Windows-1252)
- Vorzeichen, Erlöskonto(en), Steuercodes (Inland 20 %, innergemeinschaftlich 0 %, Drittland)
- ob eine Zeile je Rechnung reicht oder eine je Steuersatz bzw. Position nötig ist

## Umsetzung

**Grundsatz: Herunterladen allein markiert nichts.** Eine Rechnung gilt erst als gebucht,
wenn der Chef bestätigt, dass der Import in BMD erledigt ist. Wird eine heruntergeladene
Datei nicht eingespielt, geht keine Buchung verloren: Die Rechnungen kommen beim nächsten
Export wieder mit.

1. **Migration** `supabase/migrations/<zeitstempel>_invoice_bmd_export.sql`
   (mehrfach ausführbar, vorher das echte Schema von `invoices` prüfen, siehe CLAUDE.md):
   - Tabelle `bmd_exports` (id, created_at, invoice_ids uuid[], confirmed_at timestamptz null),
     RLS nur für Chefs. Ein Eintrag = eine heruntergeladene Datei.
   - Spalte `invoices.bmd_booked_at timestamptz` (null = noch nicht in BMD gebucht)
   - Funktion `confirm_bmd_export(export_id)`: setzt `confirmed_at` und für genau die
     Rechnungen dieser Datei `bmd_booked_at = now()`. Dazu eine Funktion zum Zurücknehmen.
2. **Edge Function** `export-bmd-invoices`. Vorbild ist `supabase/functions/export-revenue-list`
   mit `verifyBoss`, `fetchAll` und `internalError`. Wie bei allen Functions **beide
   Fassungen** anlegen: `supabase/functions/` und `supabase/dashboard-deploy/`.
   - liest Rechnungen mit `bmd_booked_at is null`, die mindestens eine Position mit Auftrag
     haben, samt Kunde (BMD-Konto, UID) und Beträgen
   - Beträge genau wie auf der Rechnung: dieselbe Rechnung wie `computeTotals` in
     `supabase/functions/export-invoice/index.ts` bzw. `lib/invoiceTotals.ts`. Von Hand
     eingetragene Beträge gehen vor.
   - baut die CSV im BMD-Format, legt einen `bmd_exports`-Eintrag mit den enthaltenen
     Rechnungen an (noch **nicht** bestätigt) und gibt Datei und Export-ID zurück
   - Rechnung, deren Kunde kein BMD-Konto hat: nicht in die Datei, sondern in einer Meldung
     auflisten, damit nichts auf ein falsches Konto gebucht wird
3. **App**: Button „Für BMD exportieren“ in der Rechnungsübersicht (`app/chef/invoices.tsx`).
   Download wie bei den anderen Exporten (`lib/folderSave.ts`, `app/services/listExportService.ts`).
   Dazu die Anzeige „X Rechnungen noch nicht in BMD gebucht“.
   - **Frage beim Herunterladen:** Gibt es einen früheren Export, der noch nicht bestätigt ist,
     fragt die App zuerst: „Wurde der Export vom 12.01.2027 (5 Rechnungen) schon in BMD
     eingespielt?“
     - **Ja:** Diese Rechnungen gelten als gebucht (`confirm_bmd_export`). Die neue Datei
       enthält nur die übrigen.
     - **Nein:** Nichts wird markiert, die neue Datei enthält diese Rechnungen wieder. Der
       Hinweis sagt, dass die alte Datei nicht mehr eingespielt werden darf, sonst wären die
       Rechnungen doppelt gebucht.
   - Gleich nach dem Download dieselbe Frage für die neue Datei: „Import in BMD erledigt?
     Jetzt bestätigen / Später“. Bei „Später“ kommt die Frage beim nächsten Download.
   - Fehlerfall: Eine Bestätigung lässt sich zurücknehmen, z. B. wenn der Import in BMD doch
     fehlgeschlagen ist. Dann kommen die Rechnungen wieder in den nächsten Export.
4. Alle Texte in `constants/translations.ts` (de **und** en).

## Prüfen
- Die Function lokal mit Beispieldaten und einem nachgebauten Supabase-Client laufen lassen.
  Die erzeugte CSV Zeichen für Zeichen mit der BMD-Beispieldatei vergleichen.
- `npx tsc --noEmit`, `npm run lint`, `npx expo export -p web`
- Im Test-Projekt Migration und Function einspielen, dann:
  - Export laden und mit „Nein“ antworten: Der nächste Export enthält dieselben Rechnungen wieder.
  - Mit „Ja“ antworten: Der nächste Export enthält sie nicht mehr.
  - Bestätigung zurücknehmen: Die Rechnungen sind wieder dabei.
- Die Buchhaltung importiert eine Testdatei in einen BMD-Testmandanten oder prüft die
  Importvorschau, bevor der Export im Echtbetrieb genutzt wird.

## Einspielen
Reihenfolge wie immer (CLAUDE.md): erst Migration, dann Function, dann App. Jeweils zuerst
im Test-Projekt, dann im Echtprojekt.
