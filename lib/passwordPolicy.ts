// Mindestlänge für neue Passwörter. Gleicher Wert wie in den Edge Functions
// (supabase/functions/_shared/password-policy.ts), die es ein zweites Mal
// prüfen — die Prüfung hier spart nur den Umweg über den Server.
export const MIN_PASSWORD_LENGTH = 8;
