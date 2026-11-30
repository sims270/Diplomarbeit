/**
 * Fehlergrund eines `supabase.functions.invoke`-Aufrufs, oder null bei
 * Erfolg.
 *
 * supabase-js liefert bei einem 4xx/5xx nur "Edge Function returned a
 * non-2xx status code". Der eigentliche Grund steht im Antwort-Body:
 * - Unsere Functions schicken `{ error }`, oft eine feste Kennung wie
 *   CANNOT_DELETE_SELF, die die Oberfläche übersetzt. Die bleibt unverändert.
 * - Antwortet Supabase selbst (Function fehlt oder stürzt beim Start ab),
 *   steht er in `message` bzw. `code`. Dann kommt der HTTP-Status dazu.
 */
export async function functionErrorMessage(data: any, error: any): Promise<string | null> {
  if (!error && !data?.error) return null;
  if (data?.error) return String(data.error);

  const response = error?.context;
  const body = await response?.json?.().catch(() => null);
  if (body?.error) return String(body.error);

  const reason = body?.message ?? body?.code ?? error?.message ?? 'Unknown error';
  return response?.status ? `${reason} (HTTP ${response.status})` : String(reason);
}

/** Kennung aus create-driver, update-driver und create-boss. */
export const WEAK_PASSWORD = 'WEAK_PASSWORD';
