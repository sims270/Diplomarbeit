// Supabase Edge Function: reset-boss-password
//
// Ein Chef setzt das Passwort eines anderen Chefs neu, etwa wenn es
// vergessen wurde. Das alte Passwort braucht es dafür nicht.
//
// Sperren, serverseitig (die App prüft dasselbe noch einmal):
//   1. Nur für Chef-Konten — Fahrer laufen über update-driver.
//   2. Nicht das eigene Konto: Das ändert man unter Profil → Konto, mit dem
//      aktuellen Passwort (app/services/accountService.ts). Sonst könnte
//      jemand an einem unbeaufsichtigten Gerät den Zugang übernehmen.
//
// Das Passwort wird nirgends gespeichert, wie bei allen Chef-Konten.

import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { MIN_PASSWORD_LENGTH } from "../_shared/password-policy.ts";
import { getRole, verifyBoss } from "../_shared/verify-boss.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const { caller, adminClient, error, status } = await verifyBoss(req);
  if (error || !adminClient || !caller) {
    return json({ error }, status ?? 401);
  }

  let body: { userId?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const { userId, password } = body;
  if (typeof userId !== "string" || !userId || typeof password !== "string") {
    return json({ error: "userId and password are required" }, 400);
  }
  if (userId === caller.id) {
    return json({ error: "CANNOT_RESET_SELF" }, 400);
  }

  const newPassword = password.trim();
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400);
  }

  const { data: existing, error: fetchError } =
    await adminClient.auth.admin.getUserById(userId);
  if (fetchError || !existing.user) {
    return json({ error: "Account not found" }, 404);
  }
  if ((await getRole(adminClient, userId)) !== "boss") {
    return json({ error: "That account is not a boss" }, 403);
  }

  const { error: updateError } = await adminClient.auth.admin.updateUserById(userId, {
    password: newPassword,
  });
  if (updateError) {
    // Zu kurz oder zu einfach für die Passwort-Regeln unter Authentication.
    if (updateError.code === "weak_password") {
      return json({ error: "WEAK_PASSWORD" }, 400);
    }
    return internalError("reset-boss-password", updateError);
  }

  return json({ success: true });
});
