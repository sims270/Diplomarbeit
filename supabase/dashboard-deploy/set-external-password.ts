// ============================================================================
// set-external-password — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/set-external-password/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/errors.ts, _shared/password-policy.ts stehen hier inline. Der
// Dashboard-Editor legt die eingefuegte Datei allein unter
// /tmp/.../source/index.ts ab, relative Imports laufen dort ins Leere.
//
// Sobald die Supabase CLI eingerichtet ist, ist die Repo-Fassung die
// massgebliche und diese Datei wird nicht mehr gebraucht.
// ============================================================================

// Supabase Edge Function: set-external-password
//
// Ein fremder Fahrer tauscht das Einmalpasswort aus der Mail gegen ein eigenes.
// Geht nur, solange das Einmalpasswort gilt; ein vergessenes ersetzt der Chef
// mit reset-external-driver-password.
//
// Das eigene Passwort wird nirgends gespeichert, das Einmalpasswort dabei
// gelöscht. Supabase beendet mit der Änderung alle Sitzungen des Kontos, auch
// die eigene: Die App meldet sich danach neu an.
//
// Einspielen: supabase/dashboard-deploy/set-external-password.ts

import { createClient } from "jsr:@supabase/supabase-js@2";

// ---------------------------------------------------------------- _shared/cors
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// -------------------------------------------------------------- _shared/errors
const INTERNAL_ERROR_MESSAGE = "Interner Fehler. Bitte später erneut versuchen.";

// Meldungen von Postgres und Auth verraten Tabellen- und Constraint-Namen.
// Die Details landen deshalb nur im Log der Function.
function internalError(context: string, cause: unknown): Response {
  console.error(`[${context}]`, cause);
  return json({ error: INTERNAL_ERROR_MESSAGE }, 500);
}

// ----------------------------------------------------- _shared/password-policy
// Mindestlänge für Passwörter, die ein Chef oder Fahrer selbst wählt (eigene
// Fahrer, Chefs, Passwort zurücksetzen). Gleicher Wert wie in der App
// (lib/passwordPolicy.ts) und in Supabase → Authentication → Passwort-Regeln.
// Zufallspasswörter der Fremdfahrer erzeugt _shared/password.ts mit 12 Zeichen.
const MIN_PASSWORD_LENGTH = 8;

// ---------------------------------------------------------------- die Function
// Mehr nimmt Supabase Auth nicht an (Grenze von bcrypt, in Bytes).
const MAX_PASSWORD_BYTES = 72;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return json({ error: "Missing Authorization header" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  // Fragt bei Auth nach: Eine vom Chef beendete Sitzung fällt hier durch, auch
  // wenn ihr Token noch nicht abgelaufen ist.
  const {
    data: { user: caller },
    error: callerError,
  } = await callerClient.auth.getUser();
  if (callerError || !caller?.email) {
    return json({ error: "Invalid or expired session" }, 401);
  }

  let body: { password?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const password = body?.password;
  // Rand verboten: Beim Anmelden wird er leicht vergessen oder abgeschnitten.
  if (
    typeof password !== "string" ||
    password !== password.trim() ||
    password.length < MIN_PASSWORD_LENGTH
  ) {
    return json({ error: "PASSWORD_TOO_SHORT" }, 400);
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return json({ error: "PASSWORD_TOO_LONG" }, 400);
  }

  // Mit dem JWT des Aufrufers: Die Funktion liefert nur den eigenen Zugang und
  // nur für die Rolle external_driver.
  const { data: rows, error: accessError } = await callerClient.rpc("get_my_external_access");
  if (accessError) {
    return internalError("set-external-password", accessError);
  }
  const access = rows?.[0];
  if (!access?.is_active) {
    return json({ error: "NO_ACTIVE_ACCESS" }, 403);
  }
  if (!access.must_change_password) {
    return json({ error: "PASSWORD_ALREADY_SET" }, 409);
  }
  if (access.one_time_expired) {
    return json({ error: "ONE_TIME_PASSWORD_EXPIRED" }, 403);
  }

  // Anmeldeversuch statt Vergleich mit dem gespeicherten: Das klappt auch bei
  // Zugängen, für die keines gespeichert ist.
  const probeClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: probe, error: probeError } = await probeClient.auth.signInWithPassword({
    email: caller.email,
    password,
  });
  if (probe.session) {
    await probeClient.auth.signOut({ scope: "local" });
    return json({ error: "PASSWORD_UNCHANGED" }, 400);
  }
  if (probeError?.code !== "invalid_credentials") {
    return internalError("set-external-password", probeError);
  }

  const adminClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const { error: updateError } = await adminClient.auth.admin.updateUserById(caller.id, {
    password,
  });
  if (updateError) {
    // Zu einfach für die Passwort-Regeln unter Authentication.
    if (updateError.code === "weak_password") {
      return json({ error: "WEAK_PASSWORD" }, 400);
    }
    return internalError("set-external-password", updateError);
  }

  // Erst nach dem Passwort: Bräche es dazwischen ab, gälte sonst das
  // Einmalpasswort als selbst gewähltes. So verlangt die App den Wechsel erneut.
  const { error: storedError } = await adminClient
    .from("external_driver_passwords")
    .delete()
    .eq("user_id", caller.id);
  if (storedError) {
    return internalError("set-external-password", storedError);
  }

  const { error: stateError } = await adminClient
    .from("external_driver_accounts")
    .update({ own_password_at: new Date().toISOString(), one_time_expires_at: null })
    .eq("user_id", caller.id);
  if (stateError) {
    return internalError("set-external-password", stateError);
  }

  return json({ success: true });
});
