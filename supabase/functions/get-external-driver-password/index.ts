// Supabase Edge Function: get-external-driver-password
//
// Lets an authenticated "boss" account read the stored password of one
// subcontractor driver's account ("fremder Fahrer"), damit es beim Teilen
// eines Auftrags wieder mitgeht, ohne sich zu ändern. Gespeichert ist es
// verschlüsselt in public.external_driver_passwords, der Schlüssel steht im
// Secret EXTERNAL_PASSWORD_KEY (_shared/password-crypto.ts).
//
// Antwort: { password } oder { password: null }, wenn keines gespeichert ist.
//
// Einspielen: supabase/dashboard-deploy/get-external-driver-password.ts

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { decryptPassword, encryptPassword, loadPasswordKey } from "../_shared/password-crypto.ts";
import { getRole, verifyBoss } from "../_shared/verify-boss.ts";

// Übergang: Verschlüsselt die Passwörter, die noch im Klartext in
// external_driver_accounts.password stehen, und leert die Spalte. Kann weg,
// sobald 20261202120000_drop_external_driver_password_plaintext.sql in beiden
// Projekten eingespielt ist.
async function encryptLegacyPasswords(
  adminClient: SupabaseClient,
  key: CryptoKey
): Promise<void> {
  const { data, error } = await adminClient
    .from("external_driver_accounts")
    .select("user_id, password")
    .not("password", "is", null);

  // 42703 = Spalte gibt es nicht mehr, also nichts zu tun.
  if (error?.code === "42703") return;
  if (error) throw error;

  for (const row of data ?? []) {
    // ignoreDuplicates: Ein vorhandener Eintrag ist neuer als der Klartext
    // (reset-external-driver-password) und darf nicht überschrieben werden.
    const { error: storeError } = await adminClient
      .from("external_driver_passwords")
      .upsert(
        {
          user_id: row.user_id,
          ciphertext: await encryptPassword(key, row.user_id, row.password),
        },
        { onConflict: "user_id", ignoreDuplicates: true }
      );
    if (storeError) throw storeError;

    const { error: clearError } = await adminClient
      .from("external_driver_accounts")
      .update({ password: null })
      .eq("user_id", row.user_id);
    if (clearError) throw clearError;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const { adminClient, error, status } = await verifyBoss(req);
  if (error || !adminClient) {
    return json({ error }, status ?? 401);
  }

  let body: { userId?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const userId = body?.userId;
  if (!userId || typeof userId !== "string") {
    return json({ error: "userId is required" }, 400);
  }

  let key: CryptoKey;
  try {
    // Nur Zugänge fremder Fahrer, auch nicht über eine manipulierte Anfrage
    // ein anderes Konto.
    if ((await getRole(adminClient, userId)) !== "external_driver") {
      return json({ error: "That account is not an external driver" }, 403);
    }
    key = await loadPasswordKey();
    await encryptLegacyPasswords(adminClient, key);
  } catch (prepareError) {
    return internalError("get-external-driver-password", prepareError);
  }

  const { data, error: readError } = await adminClient
    .from("external_driver_passwords")
    .select("ciphertext")
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) {
    return internalError("get-external-driver-password", readError);
  }
  if (!data) {
    return json({ password: null });
  }

  try {
    return json({ password: await decryptPassword(key, userId, data.ciphertext) });
  } catch (decryptError) {
    // Meist wurde das Secret ausgetauscht. Feste Kennung, die App übersetzt sie.
    console.error("[get-external-driver-password]", decryptError);
    return json({ error: "EXTERNAL_PASSWORD_UNREADABLE" }, 409);
  }
});
