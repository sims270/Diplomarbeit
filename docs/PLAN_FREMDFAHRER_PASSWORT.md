# Fremdfahrer: Einmalpasswort und eigenes Passwort

Stand 29.12.2026: im Code umgesetzt, noch nicht eingespielt.

## Context
Fremdfahrer bekommen ihr Passwort im Klartext per E-Mail. Es gilt unverändert, solange es den Zugang gibt, und geht mit jedem Auftrag erneut mit. Wer eine alte Mail findet, kommt hinein. Künftig ist das Passwort aus der Mail nur der Einstieg: Beim ersten Anmelden muss die Firma ein eigenes festlegen, das weder die App noch der Chef kennt.

**Entschieden:**
- Einmalpasswort gilt **7 Tage**.
- Bestehende Zugänge: Das bisherige Passwort gilt noch einmal, dann muss ein eigenes festgelegt werden.
- Spätere Auftrags-Mails: nur Benutzername und „mit Ihrem selbst gewählten Passwort anmelden“.
- Passwort vergessen: Die Firma meldet sich beim Chef, und **der Chef schickt ein neues Einmalpasswort**, wie bisher über Outlook. Kein Zurücksetzen per E-Mail-Code. Die App speichert keine E-Mail-Adressen der Firmen.

## Ablauf
**Erstes Anmelden:** Benutzername + Einmalpasswort → „Neues Passwort festlegen“ (2×, mind. 8 Zeichen, nicht das alte) → Aufträge.

**Passwort vergessen oder Einmalpasswort abgelaufen:** Chef klickt auf „Neues Passwort“ → neues Einmalpasswort → „Per E-Mail“ öffnet die fertige Mail in Outlook. Das bisherige Passwort gilt sofort nicht mehr, und die Firma legt beim Anmelden wieder ein eigenes fest.

## Umsetzung

### 1. Migration A `<Zeitstempel>_external_one_time_password.sql` (sperrt noch nichts)
- `external_driver_accounts`: neue Spalten `own_password_at` (leer = noch Einmalpasswort, gilt damit automatisch auch für alle bestehenden Zugänge) und `one_time_expires_at` (leer = ohne Frist, nur bei bestehenden). Für Clients nicht schreibbar, die Spaltenrechte erlauben weiterhin nur `expires_on` und `label`.
- `get_my_external_access()`: zusätzlich `must_change_password` und `one_time_expired` (Rückgabetyp ändert sich → vorher `drop`).

### 2. Migration B `<Zeitstempel>_enforce_external_own_password.sql` (schaltet scharf)
`has_active_external_access()` verlangt zusätzlich `own_password_at is not null`. Aufträge, Belege, Rechnungen und Transportauftrag der Fremdfahrer hängen bereits an dieser Funktion (geprüft). Rückweg als Kommentar in der Datei.

### 3. Edge Functions (jeweils `functions/` **und** `dashboard-deploy/`)
- **Neu `set-external-password`** (angemeldet): nur solange das Einmalpasswort gilt. Lehnt das alte Passwort ab, setzt das neue, **löscht das gespeicherte aus `external_driver_passwords`** und setzt `own_password_at`. Supabase beendet dabei alle Sitzungen, die App meldet sich sofort neu an.
- **Geändert `create-external-driver`, `reset-external-driver-password`**: `one_time_expires_at` = jetzt + 7 Tage, `own_password_at` leer.
- Unverändert: `get-external-driver-password` (liefert nach dem Wechsel `null`) und alles zur E-Mail-Bestätigung der Chefs und eigenen Fahrer.

### 4. App
- **`app/external/_layout.tsx`**: lädt den Zugang und zeigt vor den Aufträgen den Passwort-Schritt. Bei abgelaufenem Einmalpasswort der Hinweis, sich beim Auftraggeber zu melden. Abgelaufene Zugänge sehen weiter ihren bisherigen Hinweis.
- **Neu `components/SetPasswordStep.tsx`**. Wiederverwenden: `PasswordInput`, `lib/passwordPolicy.ts`.
- **`app/services/externalDriverOrderService.ts`** (`getMyAccess`) und **`externalDriverAccessService.ts`**: neue Felder, Aufruf zum Festlegen, Status „Einmalpasswort offen / abgelaufen / eigenes Passwort“.
- **`components/ExternalAccessPanel.tsx`**, „Auftrag teilen“:
  - eigenes Passwort → Mail ohne Passwort, mit Hinweis auf das selbst gewählte und „Vergessen? Bitte bei uns melden“
  - Einmalpasswort gültig → Mail mit Einmalpasswort und Ablaufdatum
  - Einmalpasswort abgelaufen → automatisch ein neues
- **`components/ExternalAccessList.tsx`**, **`AccessCredentialsModal.tsx`**: Status anzeigen, „Einmalpasswort, gültig bis …“. „Neues Passwort“ warnt, dass das selbst gewählte dann nicht mehr gilt.
- **`constants/translations.ts`** (de + en): neue Texte; bisherige Aussagen „Passwort bleibt gespeichert“ korrigieren.
- **`CLAUDE.md`** und Kommentar in **`scripts/seed-test.mjs`** anpassen.

## Einspielen (erst Test, dann Echt)
1. Migration A
2. Functions: `set-external-password` neu anlegen, `create-external-driver` und `reset-external-driver-password` aktualisieren
3. App (`test` pushen bzw. nach `main` mergen)
4. Mit einem Test-Zugang einmal durchspielen
5. Migration B. Früher eingespielt sperrt sie alle Fremdfahrer aus.

Unabhängig von `enforce_mfa`, die Reihenfolge zwischen beiden ist egal.

## Bekannte Grenzen
- Eine Firma teilt sich einen Zugang: Wer das Passwort festlegt, muss es den Kollegen weitergeben. Die Mail weist darauf hin.
- Wer die Mail mit dem Einmalpasswort vor der Firma öffnet, kann selbst ein Passwort festlegen. Die Firma merkt es, weil ihr Einmalpasswort nicht mehr geht, und der Chef sperrt mit „Neues Passwort“.
- Außerhalb der Bürozeiten kann eine Firma ein vergessenes Passwort nicht selbst zurücksetzen.

## Verifikation
- SQL in PGlite: beide Migrationen mehrfach, bestehender Zugang gesperrt bis zum Wechsel, abgelaufener Zugang, keine Client-Schreibrechte auf die neuen Spalten.
- `npx tsc --noEmit`, `npm run lint`, Web-Export, `deno check` für alle Functions, Browser-Durchlauf gegen nachgestelltes Supabase.
- Auf der Test-Vorschau:
  1. Zugang anlegen, mit Einmalpasswort anmelden → Passwort festlegen → Aufträge sichtbar
  2. Altes Einmalpasswort geht nicht mehr; vor dem Wechsel liefert die API keine Aufträge
  3. „Auftrag teilen“ davor und danach: Mail mit bzw. ohne Passwort
  4. „Neues Passwort“ beim Chef: Das selbst gewählte gilt nicht mehr, das neue Einmalpasswort verlangt wieder einen Wechsel
  5. `one_time_expires_at` per SQL ablaufen lassen → Hinweis; „Auftrag teilen“ erzeugt ein neues
  6. `testfremd` mit bisherigem Passwort → muss wechseln
  7. Chef und eigener Fahrer: Anmeldung unverändert
