# Fremdfahrer: Einmalpasswort, eigenes Passwort und „Passwort vergessen“

## Context
Fremdfahrer bekommen ihr Passwort im Klartext per E-Mail. Es gilt unverändert, solange es den Zugang gibt, und geht mit jedem Auftrag erneut mit. Wer eine alte Mail findet, kommt hinein. Künftig ist das Passwort aus der Mail nur der Einstieg: Beim ersten Anmelden muss die Firma ein eigenes festlegen, das weder die App noch der Chef kennt.

**Entschieden:**
- Einmalpasswort gilt **7 Tage**.
- Bestehende Zugänge: Das bisherige Passwort gilt noch einmal, dann muss ein eigenes festgelegt werden.
- Spätere Auftrags-Mails: nur Benutzername und „mit Ihrem selbst gewählten Passwort anmelden“.
- Passwort vergessen: Die Firma setzt es **selbst per E-Mail-Code** zurück.

Für das Zurücksetzen braucht die App eine E-Mail-Adresse der Firma. Die gibt es bisher nicht (die Mail an die Firma läuft über Outlook, den Empfänger tippt der Chef dort ein). Die Firma hinterlegt sie deshalb nach dem Passwortwechsel und bestätigt sie mit einem Code.

## Ablauf
**Erstes Anmelden:** Benutzername + Einmalpasswort → „Neues Passwort festlegen“ (2×, mind. 8 Zeichen, nicht das alte) → E-Mail eingeben und Code bestätigen → Aufträge.
Der E-Mail-Schritt lässt sich mit „Später“ überspringen und kommt beim nächsten Start wieder. So blockiert ein Mailproblem keinen Transport.

**Passwort vergessen** (Link auf der Anmeldeseite): Benutzername → Code an die hinterlegte E-Mail → Code + neues Passwort → angemeldet.
Nur für Fremdfahrer. Bei Chefs und eigenen Fahrern würde die E-Mail allein sonst beide Schutzstufen ersetzen, dort setzt weiter der Chef zurück.

**Keine E-Mail hinterlegt oder Einmalpasswort abgelaufen:** Der Chef erstellt über „Neues Passwort“ ein neues Einmalpasswort.

## Umsetzung

### 1. Migration A `20261230100000_external_one_time_password.sql` (sperrt noch nichts)
- `external_driver_accounts`: neue Spalten `own_password_at` (leer = noch Einmalpasswort, gilt damit automatisch auch für alle bestehenden Zugänge) und `one_time_expires_at` (leer = ohne Frist, nur bei Bestehenden). Für Clients nicht schreibbar, die Spaltenrechte erlauben weiterhin nur `expires_on` und `label`.
- `get_my_external_access()`: zusätzlich `must_change_password`, `one_time_expired`, `has_email` (Rückgabetyp ändert sich → vorher `drop`).
- `mfa_request_code` (aus `20261229100000`): auch für `external_driver` erlauben. Damit laufen Adresse, Limits und Code über die vorhandenen Tabellen `mfa_emails`/`mfa_codes` und die Functions `mfa-send-code`/`mfa-verify-code`. `mfa_status().required` bleibt für Fremdfahrer `false`, sie brauchen beim Anmelden weiterhin keinen Code.
- Neu, nur `service_role`: `external_reset_request(username, code_hash)` und `external_reset_redeem(username, code_hash)`. Beide nur für gültige Zugänge mit bestätigter E-Mail, mit denselben Limits (60 s, 5 Codes/Stunde, 5 Versuche, 10 Minuten).

### 2. Migration B `20261230110000_enforce_external_own_password.sql`
`has_active_external_access()` verlangt zusätzlich `own_password_at is not null`. Alle Aufträge, Belege, Rechnungen und der Transportauftrag hängen bereits an dieser Funktion (geprüft). Rückweg als Kommentar in der Datei.

### 3. Edge Functions (jeweils `functions/` **und** `dashboard-deploy/`)
- **Neu `set-external-password`** (angemeldet): nur solange das Einmalpasswort gilt. Lehnt das alte Passwort ab (Vergleich mit dem verschlüsselt gespeicherten), setzt das neue, **löscht das gespeicherte aus `external_driver_passwords`** und setzt `own_password_at`. Supabase meldet dabei alle Geräte ab, die App meldet sich sofort neu an.
- **Neu `external-password-reset`** (ohne Anmeldung): Code anfordern bzw. Code + neues Passwort einlösen. Antwortet beim Anfordern immer gleich und verschickt im Hintergrund, damit niemand Benutzernamen erraten kann. Eigener Zweck im Code-Hash, damit ein Bestätigungscode nicht als Reset-Code taugt.
- **Geändert `create-external-driver`, `reset-external-driver-password`**: `one_time_expires_at` = jetzt + 7 Tage, `own_password_at` leer. `reset-…` meldet die Firma dadurch überall ab.
- `_shared/mfa.ts`: `hashCode` mit Zweck, Mailtext für das Zurücksetzen. `get-external-driver-password` bleibt unverändert (liefert nach dem Wechsel `null`).

### 4. App
- **`app/external/_layout.tsx`**: lädt den Zugang und zeigt vor den Aufträgen den Passwort- bzw. E-Mail-Schritt. Abgelaufene Zugänge sehen weiter ihren bisherigen Hinweis.
- **Neu `components/SetPasswordStep.tsx`**, **`components/ForgotPassword.tsx`**. `components/MfaStep.tsx` um eine Variante für Fremdfahrer erweitern (eigener Text, „Später“ statt „Abbrechen“). Wiederverwenden: `PasswordInput`, `lib/passwordPolicy.ts`.
- **`app/(auth)/login.tsx`**: Link „Passwort vergessen?“.
- **`app/services/externalDriverOrderService.ts`** (`getMyAccess`) und **`externalDriverAccessService.ts`**: neue Felder, neue Aufrufe, Status „Einmalpasswort offen / abgelaufen / eigenes Passwort“.
- **`components/ExternalAccessPanel.tsx`**, „Auftrag teilen“:
  - eigenes Passwort → Mail ohne Passwort, mit Hinweis auf das selbst gewählte und „Passwort vergessen?“
  - Einmalpasswort gültig → Mail mit Einmalpasswort und Ablaufdatum
  - abgelaufen → automatisch ein neues Einmalpasswort
- **`components/ExternalAccessList.tsx`**, **`AccessCredentialsModal.tsx`**: Status anzeigen, „Einmalpasswort, gültig bis …“. „Neues Passwort“ warnt, dass das selbst gewählte dann nicht mehr gilt. Hinterlegte E-Mail anzeigen und zurücksetzen über vorhandenes `getMfaEmails`/`resetMfa`.
- **`constants/translations.ts`** (de + en): neue Texte; bisherige Aussagen „Passwort bleibt gespeichert“ korrigieren.
- **`datenschutz.tsx`**, **`CLAUDE.md`**, Kommentar in **`scripts/seed-test.mjs`** anpassen.

## Einspielen (erst Test, dann Echt)
**Voraussetzung:** Der Gmail-Versand klappt im jeweiligen Projekt. Im Echtprojekt war das zuletzt noch nicht der Fall.

1. Migration A
2. Functions: `mfa-send-code`, `mfa-verify-code`, `create-external-driver`, `reset-external-driver-password` aktualisieren, `set-external-password` und `external-password-reset` neu anlegen. **Bei `external-password-reset` „Verify JWT“ ausschalten**, sonst lehnt Supabase den Aufruf ohne Anmeldung ab.
3. App (`test` pushen bzw. nach `main` mergen)
4. Mit einem Test-Zugang einmal durchspielen
5. Migration B

Migration B braucht `enforce_mfa` nicht und umgekehrt.

## Bekannte Grenzen
- Eine Firma teilt sich einen Zugang: Wer das Passwort festlegt, muss es den Kollegen weitergeben. Die Mail weist darauf hin.
- Wer die Mail mit dem Einmalpasswort vor der Firma öffnet, kann selbst ein Passwort festlegen. Die Firma merkt das sofort, weil ihr Einmalpasswort nicht mehr geht, und der Chef sperrt mit „Neues Passwort“.
- Nicht enthalten: der 404-Fehler beim direkten Öffnen von `/login`. Er stört auch hier, wenn man zur E-Mail wechselt und der Browser neu lädt. Auf Wunsch behebe ich ihn mit.

## Verifikation
- SQL wie zuletzt in PGlite: beide Migrationen mehrfach, bestehender Zugang gesperrt bis zum Wechsel, Limits, falsches Konto, abgelaufener Zugang, keine Client-Rechte auf neue Spalten und Funktionen.
- `npx tsc --noEmit`, `npm run lint`, Web-Export, `deno check` für alle Functions, Browser-Durchlauf gegen nachgestelltes Supabase.
- Auf der Test-Vorschau:
  1. Zugang anlegen, mit Einmalpasswort anmelden → Passwort und E-Mail festlegen → Aufträge sichtbar
  2. Altes Einmalpasswort geht nicht mehr; vor dem Wechsel liefert die API keine Aufträge
  3. „Auftrag teilen“ davor und danach: Mail mit bzw. ohne Passwort
  4. „Passwort vergessen“ mit richtigem, falschem und unbekanntem Benutzernamen (gleiche Meldung)
  5. `one_time_expires_at` per SQL ablaufen lassen → Hinweis; „Auftrag teilen“ erzeugt ein neues
  6. `testfremd` mit bisherigem Passwort → muss wechseln
  7. Chef und eigener Fahrer: Anmeldung unverändert
