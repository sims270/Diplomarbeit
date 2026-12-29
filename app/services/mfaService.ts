import { functionErrorMessage } from '@/lib/functionError';
import { authStorage, supabase } from '@/lib/supabase';

/**
 * E-Mail-Bestätigung für Chefs und eigene Fahrer
 * (supabase/migrations/20261229100000_mfa_email.sql). Erzwungen wird sie in der
 * Datenbank: Ohne Bestätigung liefert app_role() keine Rolle
 * (20261229110000_enforce_mfa.sql). Hier steht nur der Weg dorthin.
 */
export interface MfaStatus {
  required: boolean;
  verified: boolean;
  /** Hinterlegte Adresse, etwa "s***@gmail.com". Null = noch keine. */
  maskedEmail: string | null;
}

// Je Konto ein Eintrag, damit sich mehrere Personen ein Gerät teilen können.
// Abmelden löscht ihn bewusst nicht: Das Gerät soll 6 Monate gelten.
const deviceKey = (userId: string) => `translogpro.mfaDevice.${userId}`;

function toStatus(data: any): MfaStatus {
  return {
    required: data?.required === true,
    verified: data?.verified === true,
    maskedEmail: data?.masked_email ?? null,
  };
}

/** Stand der laufenden Anmeldung. Löst ein gemerktes Gerät gleich mit ein. */
export async function loadMfaStatus(userId: string): Promise<MfaStatus> {
  const { data, error } = await supabase.rpc('mfa_status');
  if (error) throw error;

  const status = toStatus(data);
  if (!status.required || status.verified) return status;

  const token = await authStorage.getItem(deviceKey(userId));
  if (!token) return status;

  const { data: used, error: useError } = await supabase.rpc('mfa_use_device', { p_token: token });
  if (useError) throw useError;
  return toStatus(used);
}

/** Schickt den Code und liefert die maskierte Adresse, an die er ging. */
export async function sendMfaCode(email?: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke('mfa-send-code', {
    body: email ? { email: email.trim() } : {},
  });
  const failure = await functionErrorMessage(data, error);
  if (failure) throw new Error(failure);
  return data.maskedEmail;
}

export async function verifyMfaCode(userId: string, code: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke('mfa-verify-code', { body: { code } });
  const failure = await functionErrorMessage(data, error);
  if (failure) throw new Error(failure);
  try {
    await authStorage.setItem(deviceKey(userId), data.deviceToken);
  } catch {
    // Speicher gesperrt oder voll: Diese Anmeldung ist trotzdem bestätigt, das
    // Gerät wird nur nicht gemerkt.
  }
}

/** Hinterlegte Adressen aller Konten, nur für den Chef. */
export async function getMfaEmails(): Promise<Map<string, string>> {
  const { data, error } = await supabase.rpc('boss_list_mfa');
  if (error) throw new Error(error.message);
  return new Map(
    ((data ?? []) as { user_id: string; email: string }[]).map((row) => [row.user_id, row.email])
  );
}

/** Adresse und gemerkte Geräte eines anderen Kontos löschen. */
export async function resetMfa(userId: string): Promise<void> {
  const { error } = await supabase.rpc('boss_reset_mfa', { p_user_id: userId });
  if (error) throw new Error(error.message);
}
