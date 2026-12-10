// Mindestlänge für Passwörter, die ein Chef oder Fahrer selbst wählt (eigene
// Fahrer, Chefs, Passwort zurücksetzen). Gleicher Wert wie in der App
// (lib/passwordPolicy.ts) und in Supabase → Authentication → Passwort-Regeln.
// Zufallspasswörter der Fremdfahrer erzeugt _shared/password.ts mit 12 Zeichen.
export const MIN_PASSWORD_LENGTH = 8;
