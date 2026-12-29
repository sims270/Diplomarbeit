// Supabase Edge Function: reset-external-driver-password
//
// Lets an authenticated "boss" account give a subcontractor driver's
// account ("fremder Fahrer") a new random password — wieder ein Einmalpasswort:
// 7 Tage lang lässt sich damit ein eigenes festlegen (set-external-password).
// Bis dahin steht es verschlüsselt in external_driver_passwords
// (20261202110000_encrypt_external_driver_passwords.sql), damit der Chef es
// beim Teilen eines Auftrags noch einmal mitschicken kann. Das alte Passwort,
// auch ein selbst gewähltes, gilt ab sofort nicht mehr. Braucht das Secret
// EXTERNAL_PASSWORD_KEY.
//
// Deploy: supabase functions deploy reset-external-driver-password

import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { oneTimePasswordExpiry, randomPassword } from "../_shared/password.ts";
import { encryptPassword, loadPasswordKey } from "../_shared/password-crypto.ts";
import { getRole, verifyBoss } from "../_shared/verify-boss.ts";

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

  const { userId } = body;
  if (!userId || typeof userId !== "string") {
    return json({ error: "userId is required" }, 400);
  }

  // Nur Zugänge fremder Fahrer — nie ein eigener Fahrer oder der Chef,
  // auch nicht über eine manipulierte Anfrage.
  let role: string | null;
  try {
    role = await getRole(adminClient, userId);
  } catch (roleError) {
    return internalError("reset-external-driver-password", roleError);
  }
  if (role !== "external_driver") {
    return json({ error: "That account is not an external driver" }, 403);
  }

  const password = randomPassword();

  // Vor dem Ändern verschlüsseln: Fehlt das Secret, bleibt das alte Passwort.
  let ciphertext: string;
  try {
    ciphertext = await encryptPassword(await loadPasswordKey(), userId, password);
  } catch (encryptError) {
    return internalError("reset-external-driver-password", encryptError);
  }

  const { data: before, error: beforeError } = await adminClient
    .from("external_driver_accounts")
    .select("own_password_at, one_time_expires_at")
    .eq("user_id", userId)
    .single();
  if (beforeError) {
    return internalError("reset-external-driver-password", beforeError);
  }

  // Vor dem Passwort: Bräche es dazwischen ab, gälte das Einmalpasswort sonst
  // als selbst gewähltes und liefe nie ab.
  const oneTimeExpiresAt = oneTimePasswordExpiry();
  const { error: stateError } = await adminClient
    .from("external_driver_accounts")
    .update({ own_password_at: null, one_time_expires_at: oneTimeExpiresAt })
    .eq("user_id", userId);
  if (stateError) {
    return internalError("reset-external-driver-password", stateError);
  }

  const { error: updateError } = await adminClient.auth.admin.updateUserById(userId, {
    password,
  });
  if (updateError) {
    // Das bisherige Passwort gilt weiter, also auch sein bisheriger Stand.
    await adminClient.from("external_driver_accounts").update(before).eq("user_id", userId);
    return internalError("reset-external-driver-password", updateError);
  }

  // Erst nach dem erfolgreichen Setzen speichern, sonst stünde ein
  // Passwort in der Tabelle, mit dem die Anmeldung scheitert.
  const { error: storeError } = await adminClient
    .from("external_driver_passwords")
    .upsert({ user_id: userId, ciphertext, updated_at: new Date().toISOString() });
  if (storeError) {
    // Lieber keines als ein veraltetes, mit dem die Anmeldung scheitert.
    await adminClient.from("external_driver_passwords").delete().eq("user_id", userId);
    return internalError("reset-external-driver-password", storeError);
  }

  return json({ success: true, password, oneTimeExpiresAt });
});
