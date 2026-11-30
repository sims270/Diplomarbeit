import { supabase } from '@/lib/supabase';

/**
 * Real drivers a boss created via Fahrerverwaltung (Supabase Auth accounts
 * with role "driver", listed through the list-drivers edge function) — as
 * opposed to the old orderService demo data, which never reflected what a
 * boss actually sees (it always showed the fixed example.json roster
 * regardless of which drivers were really created).
 */
export interface Driver {
  id: string;
  username: string;
  createdAt: string;
}

export async function getDrivers(): Promise<Driver[]> {
  const { data, error } = await supabase.functions.invoke('list-drivers', {
    method: 'GET',
  });

  // supabase-js only rejects `error` for transport/network failures; our
  // function returns 4xx/5xx bodies with an `error` field on failure, so
  // both cases need checking here.
  if (error || data?.error) {
    throw new Error(data?.error ?? error?.message ?? 'Unknown error');
  }

  return data.drivers ?? [];
}

/**
 * Gespeichertes Passwort eines Fahrers (supabase/migrations/
 * 20261130100000_store_driver_password.sql). Lesen darf nur der Chef.
 * `null`, wenn keines gespeichert ist — etwa bei Fahrern, deren Passwort
 * seit dem Einführen der Tabelle nicht neu vergeben wurde.
 */
export async function getDriverPassword(driverId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('driver_passwords')
    .select('password')
    .eq('user_id', driverId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data?.password as string | undefined) ?? null;
}
