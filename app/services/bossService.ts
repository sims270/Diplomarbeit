import { functionErrorMessage } from '@/lib/functionError';
import { supabase } from '@/lib/supabase';

/**
 * Chef-Konten. Läuft wie die Fahrerverwaltung über Edge Functions: Konten
 * anzulegen oder zu löschen braucht den service_role-Schlüssel, und der
 * bleibt serverseitig.
 *
 * Die Edge Functions prüfen alles noch einmal selbst — insbesondere, dass
 * niemand sich selbst oder den letzten Chef löscht.
 */
export interface Boss {
  id: string;
  username: string;
  name: string;
  createdAt: string;
  /** True für das Konto, mit dem man gerade angemeldet ist. */
  isSelf: boolean;
}

/** Fehlerschlüssel aus delete-boss, von der Oberfläche übersetzt. */
export const CANNOT_DELETE_SELF = 'CANNOT_DELETE_SELF';
export const CANNOT_DELETE_LAST_BOSS = 'CANNOT_DELETE_LAST_BOSS';
/** Fehlerschlüssel aus reset-boss-password. */
export const CANNOT_RESET_SELF = 'CANNOT_RESET_SELF';

// Den Grund aus dem Antwort-Body holen, sonst stünde nur "non-2xx status
// code" da und die Kennungen oben kämen nie an.
async function unwrap(data: any, error: any): Promise<void> {
  const failure = await functionErrorMessage(data, error);
  if (failure) throw new Error(failure);
}

export async function getBosses(): Promise<Boss[]> {
  const { data, error } = await supabase.functions.invoke('list-bosses', {
    method: 'GET',
  });
  await unwrap(data, error);
  return data.bosses ?? [];
}

export async function createBoss(
  username: string,
  password: string,
  name: string
): Promise<void> {
  const { data, error } = await supabase.functions.invoke('create-boss', {
    body: { username: username.trim(), password, name: name.trim() },
  });
  await unwrap(data, error);
}

export async function deleteBoss(userId: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke('delete-boss', {
    body: { userId },
  });
  await unwrap(data, error);
}

/**
 * Neues Passwort für einen anderen Chef, etwa wenn er es vergessen hat
 * (Edge Function reset-boss-password). Das eigene ändert man unter
 * Profil → Konto.
 */
export async function resetBossPassword(userId: string, password: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke('reset-boss-password', {
    body: { userId, password: password.trim() },
  });
  await unwrap(data, error);
}
