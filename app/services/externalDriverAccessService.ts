import { type ExternalOrder, rowToExternalOrder } from '@/app/services/externalOrderService';
import { dateToIso, isoToDate } from '@/lib/dateFormat';
import { fetchAll } from '@/lib/fetchAll';
import { supabase } from '@/lib/supabase';
import { isValidUsername } from '@/lib/username';

/**
 * Zeitlich begrenzte Zugänge für fremde Fahrer (Subunternehmer) — die
 * Chef-Seite. Ein Zugang gehört zu einer fremden Firma bzw. einem fremden
 * Fahrer und kann beliebig vielen Fremdaufträgen zugewiesen werden
 * (external_orders.assigned_external_user_id).
 *
 * Tabellen und Regeln: supabase/migrations/20260915130000_external_driver_access.sql.
 * Angelegt und gelöscht wird über die Edge Functions create-external-driver
 * und delete-external-driver, weil dabei auch das Auth-Konto entsteht bzw.
 * verschwindet; ein neues Einmalpasswort vergibt reset-external-driver-password,
 * einen neuen Benutzernamen update-external-driver. Zuweisen und Verlängern
 * laufen direkt über die Chef-Policies.
 */

/**
 * Einmalpasswort noch gültig, abgelaufen, oder schon durch ein selbst
 * gewähltes ersetzt (20261230100000_external_one_time_password.sql).
 */
export type AccessPasswordState = 'oneTime' | 'oneTimeExpired' | 'own';

export interface ExternalAccess {
  userId: string;
  username: string;
  /** Firmenname zum Wiedererkennen */
  label: string;
  /** Letzter gültiger Tag, 'YYYY-MM-DD' */
  expiresOn: string;
  createdAt: string;
  /** Wie viele Fremdaufträge diesem Zugang zugewiesen sind */
  orderCount: number;
  isActive: boolean;
  passwordState: AccessPasswordState;
  /** Zeitstempel; null = ohne Frist (ältere Zugänge) oder eigenes Passwort. */
  oneTimeExpiresAt: string | null;
}

export interface ExternalAccessCredentials {
  userId: string;
  username: string;
  password: string;
  label: string;
  expiresOn: string;
  oneTimeExpiresAt: string | null;
}

/**
 * Wie lange ein Zugang nach der Entladung gilt. Lang genug, dass die Firma
 * auch eine Sammelrechnung am Monatsende noch hochladen kann
 * (20261220130000_carrier_invoices.sql). Danach löscht ihn die Datenbank.
 */
export const DEFAULT_ACCESS_DAYS = 90;

export function todayIso(): string {
  return dateToIso(new Date());
}

export function addDays(isoDate: string, days: number): string {
  const date = isoToDate(isoDate);
  date.setDate(date.getDate() + days);
  return dateToIso(date);
}

/**
 * Vorschlag für "gültig bis": DEFAULT_ACCESS_DAYS nach dem Entladedatum. Ohne
 * (oder mit vergangenem) Entladedatum gerechnet ab heute. Bei einem Entladezeitraum den letzten
 * Tag übergeben.
 */
export function suggestExpiresOn(unloadingDate: string): string {
  const today = todayIso();
  const start = unloadingDate && unloadingDate > today ? unloadingDate : today;
  return addDays(start, DEFAULT_ACCESS_DAYS);
}

// Der Zugang gilt bis 23:59 Wiener Zeit am Ablauftag. Die Datenbank prüft
// das genau so (public.vienna_today()); hier genügt das Datum des Geräts.
function isActiveOn(expiresOn: string): boolean {
  return expiresOn >= todayIso();
}

function passwordStateOf(ownPasswordAt: string | null, expiresAt: string | null): AccessPasswordState {
  if (ownPasswordAt) return 'own';
  return expiresAt && Date.parse(expiresAt) <= Date.now() ? 'oneTimeExpired' : 'oneTime';
}

// Antwortet eine Function mit 4xx/5xx, liefert supabase-js `data: null` und
// einen FunctionsHttpError, der nur "non-2xx status code" sagt. Die
// eigentliche Begründung steht im JSON-Body der Antwort (error.context) —
// ohne sie sieht der Chef nicht, ob etwa der Benutzername vergeben ist.
export async function invokeFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    const response = (error as { context?: unknown }).context;
    if (response instanceof Response) {
      try {
        const errorBody = await response.clone().json();
        if (errorBody?.error) throw new Error(String(errorBody.error));
      } catch (parseError) {
        if (parseError instanceof Error && parseError.message) throw parseError;
      }
    }
    throw new Error(error.message ?? 'Unknown error');
  }
  if (data?.error) {
    throw new Error(String(data.error));
  }
  return data as T;
}

// Rechtsformen und Füllwörter tragen nichts zur Unterscheidung bei — bei
// "voestalpine Stahl GmbH" und "voestalpine Rail Technology GmbH" zählt,
// was nach "voestalpine" kommt.
const NAME_NOISE = new Set([
  'gmbh', 'mbh', 'gesmbh', 'ges', 'ag', 'kg', 'og', 'co', 'se', 'eu', 'ltd', 'inc',
  'sro', 'srl', 'spa', 'bv', 'nv', 'kft', 'doo', 'sp', 'zoo', 'und', 'and',
]);
const USERNAME_MAX_LENGTH = 32;

/**
 * Benutzername-Vorschlag aus dem Firmennamen: alle aussagekräftigen Wörter,
 * nicht nur das erste — sonst hießen alle voestalpine-Standorte gleich und
 * würden nur durchnummeriert. "voestalpine Stahl Donawitz GmbH" →
 * "voestalpine-stahl-donawitz". Leer, wenn sich nichts Brauchbares ergibt.
 */
export function suggestUsername(label: string): string {
  const words = label
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0 && !NAME_NOISE.has(word));

  // Ganze Wörter, solange sie in die Höchstlänge passen.
  let username = '';
  for (const word of words) {
    const next = username ? `${username}-${word}` : word;
    if (next.length > USERNAME_MAX_LENGTH) break;
    username = next;
  }
  // Schon das erste Wort zu lang: dann eben abgeschnitten.
  if (!username && words.length > 0) {
    username = words[0].slice(0, USERNAME_MAX_LENGTH);
  }
  return isValidUsername(username) ? username : '';
}

export interface NewAccessCheck {
  /** Blockiert das Speichern. */
  usernameProblem: 'invalid' | 'taken' | null;
  /** Nur ein Hinweis: Ein Zugang mit genau diesem Namen existiert schon. */
  sameLabel: ExternalAccess | null;
}

/**
 * Prüft Name und Benutzername eines neuen (bzw. umbenannten) Zugangs gegen
 * die vorhandenen Zugänge — damit z. B. zwei voestalpine-Standorte nicht
 * gleich heißen und sich vertauschen. Ob ein eigener Fahrer den
 * Benutzernamen schon hat, weiß nur der Server; das meldet die Function.
 *
 * exceptUserId: der Zugang, der gerade umbenannt wird.
 */
export function checkNewAccess(
  label: string,
  username: string,
  existing: ExternalAccess[],
  exceptUserId?: string
): NewAccessCheck {
  const others = existing.filter((access) => access.userId !== exceptUserId);
  const normalizedUsername = username.trim().toLowerCase();
  const normalizedLabel = label.trim().toLowerCase();

  let usernameProblem: NewAccessCheck['usernameProblem'] = null;
  if (!isValidUsername(normalizedUsername)) {
    usernameProblem = 'invalid';
  } else if (others.some((access) => access.username.toLowerCase() === normalizedUsername)) {
    usernameProblem = 'taken';
  }

  const sameLabel = normalizedLabel
    ? others.find((access) => access.label.trim().toLowerCase() === normalizedLabel) ?? null
    : null;

  return { usernameProblem, sameLabel };
}

export async function getAccesses(): Promise<ExternalAccess[]> {
  const [accounts, assignments] = await Promise.all([
    supabase
      .from('external_driver_accounts')
      .select('user_id, username, label, expires_on, created_at, own_password_at, one_time_expires_at')
      .order('label'),
    supabase
      .from('external_orders')
      .select('assigned_external_user_id')
      .not('assigned_external_user_id', 'is', null),
  ]);

  if (accounts.error) throw new Error(accounts.error.message);
  if (assignments.error) throw new Error(assignments.error.message);

  const counts = new Map<string, number>();
  for (const row of assignments.data) {
    const id = row.assigned_external_user_id as string;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return accounts.data.map((row) => ({
    userId: row.user_id,
    username: row.username,
    label: row.label,
    expiresOn: row.expires_on,
    createdAt: row.created_at,
    orderCount: counts.get(row.user_id) ?? 0,
    isActive: isActiveOn(row.expires_on),
    passwordState: passwordStateOf(row.own_password_at, row.one_time_expires_at),
    oneTimeExpiresAt: row.one_time_expires_at,
  }));
}

export async function getExpiredAccesses(): Promise<ExternalAccess[]> {
  return (await getAccesses()).filter((access) => !access.isActive);
}

/** So viele Tage vor dem Ablauf warnt die Erinnerung "läuft bald ab". */
export const EXPIRY_WARNING_DAYS = 3;

export interface ExpiringAccess {
  access: ExternalAccess;
  /** Nummern der zugewiesenen, noch nicht erledigten Fremdaufträge. */
  openOrderNrs: string[];
}

/**
 * Zugänge, die in den nächsten EXPIRY_WARNING_DAYS Tagen ablaufen und noch
 * einen offenen Auftrag haben. Ohne offenen Auftrag darf ein Zugang ruhig
 * ablaufen — dann gäbe es nur unnötige Erinnerungen.
 */
export async function getExpiringAccesses(
  /** Schon geladene Zugänge, damit die Erinnerungen sie nicht doppelt holen. */
  accesses?: ExternalAccess[]
): Promise<ExpiringAccess[]> {
  const lastWarnDay = addDays(todayIso(), EXPIRY_WARNING_DAYS);
  const expiring = (accesses ?? (await getAccesses())).filter(
    (access) => access.isActive && access.expiresOn <= lastWarnDay
  );
  if (expiring.length === 0) return [];

  const openOrders = await fetchAll<{ order_nr: string; assigned_external_user_id: string }>(
    (from, to) =>
      supabase
        .from('external_orders')
        .select('id, order_nr, assigned_external_user_id')
        .in('assigned_external_user_id', expiring.map((access) => access.userId))
        .neq('status', 'completed')
        .order('id')
        .range(from, to)
  );

  return expiring
    .map((access) => ({
      access,
      openOrderNrs: openOrders
        .filter((order) => order.assigned_external_user_id === access.userId)
        .map((order) => order.order_nr),
    }))
    .filter((entry) => entry.openOrderNrs.length > 0);
}

/**
 * Bis wann ein Zugang für diesen Auftrag gelten sollte — dieselbe Regel wie
 * beim Anlegen (suggestExpiresOn). null, wenn er schon lang genug gilt.
 */
export function neededExpiresOn(
  access: ExternalAccess,
  unloadingDate: string,
  unloadingDateUntil?: string
): string | null {
  const needed = suggestExpiresOn(unloadingDateUntil || unloadingDate);
  return access.expiresOn < needed ? needed : null;
}

/** Fehlerkennung aus get-external-driver-password: Schlüssel passt nicht. */
export const PASSWORD_UNREADABLE = 'EXTERNAL_PASSWORD_UNREADABLE';

type AccessErrorKey =
  | 'passwordUnreadable'
  | 'usernameTakenServer'
  | 'noFreeUsername'
  | 'passwordKeyMissing';

// Feste Kennungen der Edge Functions → Text in translations.externalAccess.
const ACCESS_ERROR_KEYS: Record<string, AccessErrorKey> = {
  [PASSWORD_UNREADABLE]: 'passwordUnreadable',
  USERNAME_TAKEN: 'usernameTakenServer',
  NO_FREE_USERNAME: 'noFreeUsername',
  EXTERNAL_PASSWORD_KEY_MISSING: 'passwordKeyMissing',
};

/**
 * Meldung für einen Fehler beim Anlegen oder Ändern eines Zugangs: bekannte
 * Kennungen übersetzt, sonst der Text, den die Function geschickt hat.
 */
export function accessErrorMessage(
  error: unknown,
  translate: (key: AccessErrorKey | 'actionFailed') => string
): string {
  if (!(error instanceof Error) || !error.message) return translate('actionFailed');
  const key = ACCESS_ERROR_KEYS[error.message];
  return key ? translate(key) : error.message;
}

/**
 * Das gespeicherte Einmalpasswort eines Zugangs, zum Teilen eines Auftrags. In der
 * Datenbank steht es verschlüsselt und ist für keinen Client lesbar; nur die
 * Edge Function entschlüsselt es
 * (20261202110000_encrypt_external_driver_passwords.sql). null, wenn keines
 * gespeichert ist, etwa weil die Firma schon ein eigenes gewählt hat.
 */
export async function getAccessPassword(userId: string): Promise<string | null> {
  const data = await invokeFunction<{ password: string | null }>('get-external-driver-password', {
    userId,
  });
  return data.password;
}

/**
 * Vergibt ein neues Einmalpasswort. Das bisherige Passwort, auch ein selbst
 * gewähltes, gilt ab sofort nicht mehr.
 */
export async function resetAccessPassword(
  userId: string
): Promise<{ password: string; oneTimeExpiresAt: string | null }> {
  const data = await invokeFunction<{ password: string; oneTimeExpiresAt?: string }>(
    'reset-external-driver-password',
    { userId }
  );
  return { password: data.password, oneTimeExpiresAt: data.oneTimeExpiresAt ?? null };
}

export async function createAccess(
  label: string,
  username: string,
  expiresOn: string
): Promise<ExternalAccessCredentials> {
  const data = await invokeFunction<ExternalAccessCredentials>('create-external-driver', {
    label,
    username: username.trim().toLowerCase(),
    expiresOn,
  });
  return {
    userId: data.userId,
    username: data.username,
    password: data.password,
    label: data.label,
    expiresOn: data.expiresOn,
    oneTimeExpiresAt: data.oneTimeExpiresAt ?? null,
  };
}

/**
 * Neuer Benutzername für einen bestehenden Zugang. Das Passwort bleibt; der
 * fremde Fahrer meldet sich ab jetzt mit dem neuen Namen an.
 */
export async function renameAccess(userId: string, username: string): Promise<void> {
  await invokeFunction('update-external-driver', {
    userId,
    username: username.trim().toLowerCase(),
  });
}

/** Der Zugang, dem der Fremdauftrag zugewiesen ist, oder null. */
export async function getAssignedAccessId(orderId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('external_orders')
    .select('assigned_external_user_id')
    .eq('id', orderId)
    .single();

  if (error) throw new Error(error.message);
  return data.assigned_external_user_id ?? null;
}

/**
 * null hebt die Zuweisung auf. Gibt den Auftrag zurück: Beim ersten
 * Zuweisen vergibt die Datenbank die Nummer
 * (20261210150000_order_nr_on_assign.sql), und mit ihr entsteht das PDF.
 */
export async function assignOrder(orderId: string, userId: string | null): Promise<ExternalOrder> {
  const { data, error } = await supabase
    .from('external_orders')
    .update({ assigned_external_user_id: userId })
    .eq('id', orderId)
    .select('*');

  if (error) throw new Error(error.message);
  // Verweigert RLS das Update, kommt kein Fehler, nur keine Zeile zurück.
  if (!data || data.length === 0) {
    throw new Error('Auftrag konnte nicht zugewiesen werden.');
  }
  return rowToExternalOrder(data[0]);
}

/**
 * Verlängert um `days` Tage — gerechnet ab dem bisherigen Ablaufdatum, bei
 * einem schon abgelaufenen Zugang ab heute. Gibt das neue Datum zurück.
 */
export async function extendAccess(access: ExternalAccess, days: number): Promise<string> {
  const today = todayIso();
  const start = access.expiresOn > today ? access.expiresOn : today;
  return extendAccessTo(access.userId, addDays(start, days));
}

/** Setzt "gültig bis" auf ein bestimmtes Datum, z. B. passend zu einem Auftrag. */
export async function extendAccessTo(userId: string, expiresOn: string): Promise<string> {
  const { data, error } = await supabase
    .from('external_driver_accounts')
    .update({ expires_on: expiresOn })
    .eq('user_id', userId)
    .select('user_id');

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error('Zugang konnte nicht verlängert werden.');
  }
  return expiresOn;
}

/**
 * Löscht das Konto. Die hochgeladenen Belege bleiben beim Auftrag, nur die
 * Zuweisung fällt weg.
 */
export async function deleteAccess(userId: string): Promise<void> {
  await invokeFunction('delete-external-driver', { userId });
}
