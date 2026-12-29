// ============================================================================
// mfa-verify-code — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/mfa-verify-code/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/errors.ts und
// _shared/mfa.ts stehen hier inline (nur, was gebraucht wird), weil relative Imports im
// Dashboard-Editor ins Leere laufen.
// ============================================================================

// Supabase Edge Function: mfa-verify-code
//
// Löst den Code aus der E-Mail ein und gibt ein Geräte-Token zurück, mit dem
// sich dieses Gerät 6 Monate lang ohne Code anmelden kann. In der Datenbank
// steht nur dessen Hash. Versuche zählt mfa_redeem_code
// (20261229100000_mfa_email.sql).

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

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

// ----------------------------------------------------------------- _shared/mfa
interface MfaCaller {
  userId: string;
  sessionId: string;
  adminClient: SupabaseClient;
}

// Wer ruft auf, und mit welcher Anmeldung? Bewusst ohne Rollenprüfung über
// app_role(): Die liefert vor der Bestätigung nichts, und genau dann werden
// diese Functions gebraucht. Null = keine gültige Sitzung.
async function mfaCaller(req: Request): Promise<MfaCaller | null> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return null;

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const callerClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data, error } = await callerClient.auth.getUser();
  if (error || !data.user) return null;

  // Erst nach getUser() lesen: Dort hat der Auth-Server die Signatur geprüft.
  const sessionId = sessionIdFromJwt(authHeader.replace(/^Bearer\s+/i, ""));
  if (!sessionId) return null;

  return {
    userId: data.user.id,
    sessionId,
    adminClient: createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!),
  };
}

function sessionIdFromJwt(token: string): string | null {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const sessionId = JSON.parse(atob(payload)).session_id;
    return typeof sessionId === "string" && sessionId ? sessionId : null;
  } catch {
    return null;
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

// Muss zu mfa_use_device in 20261229100000_mfa_email.sql passen.
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

// Mit Schlüssel: Eine Million mögliche Codes wäre aus einem einfachen Hash
// sofort zurückgerechnet.
async function hashCode(userId: string, code: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`mfa:${userId}:${code}`));
  return toHex(new Uint8Array(signature));
}

// ---------------------------------------------------------------- die Function
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const caller = await mfaCaller(req);
  if (!caller) return json({ error: "Invalid or expired session" }, 401);

  let body: { code?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) return json({ error: "MFA_CODE_WRONG" }, 400);

  const deviceToken = randomToken();
  const { data: status, error } = await caller.adminClient.rpc("mfa_redeem_code", {
    p_user_id: caller.userId,
    p_session_id: caller.sessionId,
    p_code_hash: await hashCode(caller.userId, code),
    p_token_hash: await hashToken(deviceToken),
  });
  if (error) return internalError("mfa-verify-code", error);
  if (status !== "OK") return json({ error: status }, 400);

  return json({ success: true, deviceToken });
});
