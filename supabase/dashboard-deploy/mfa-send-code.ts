// ============================================================================
// mfa-send-code — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/mfa-send-code/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/errors.ts und
// _shared/mfa.ts stehen hier inline, weil relative Imports im
// Dashboard-Editor ins Leere laufen.
// ============================================================================

// Supabase Edge Function: mfa-send-code
//
// Schickt Chefs und eigenen Fahrern nach dem Passwort einen 6-stelligen Code
// per E-Mail. Limits und die Wahl der Adresse prüft die Datenbank
// (mfa_request_code in 20261229100000_mfa_email.sql).
//
// Braucht die Secrets GMAIL_USER und GMAIL_APP_PASSWORD.

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@11";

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

// 6 Ziffern, gleichverteilt: Werte über dem größten Vielfachen von 1.000.000
// werden verworfen.
function randomCode(): string {
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0] >= limit);
  return String(buffer[0] % 1_000_000).padStart(6, "0");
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

// Einzige Stelle, die den Mailanbieter kennt. Port 465, weil Supabase die Ports
// 25 und 587 sperrt. GMAIL_APP_PASSWORD ist ein App-Passwort, nicht das
// Passwort des Google-Kontos.
async function sendCodeMail(to: string, code: string): Promise<void> {
  const user = Deno.env.get("GMAIL_USER");
  // Google zeigt App-Passwörter in Vierergruppen an, die Leerzeichen gehören nicht dazu.
  const pass = Deno.env.get("GMAIL_APP_PASSWORD")?.replace(/\s/g, "");
  if (!user || !pass) throw new Error("GMAIL_USER oder GMAIL_APP_PASSWORD fehlt");

  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  await transport.sendMail({
    from: { name: "TRANSLOG PRO", address: user },
    to: { name: "", address: to },
    subject: "Ihr Bestätigungscode für TRANSLOG PRO",
    text:
      `Ihr Bestätigungscode lautet: ${code}\n\n` +
      "Er ist 10 Minuten gültig. Geben Sie ihn an niemanden weiter.\n\n" +
      "Sie haben sich nicht angemeldet? Dann kennt jemand Ihr Passwort. " +
      "Bitte sagen Sie es sofort Ihrem Chef.",
  });
}

// ---------------------------------------------------------------- die Function
// Bewusst locker: Ob es die Adresse gibt, zeigt erst der Code. Ausgeschlossen
// sind Zeichen, mit denen sich weitere Empfänger einschleusen ließen.
const EMAIL_PATTERN = /^[^\s@,;:<>"()[\]\\]+@[^\s@,;:<>"()[\]\\]+\.[^\s@,;:<>"()[\]\\]{2,}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const caller = await mfaCaller(req);
  if (!caller) return json({ error: "Invalid or expired session" }, 401);

  let body: { email?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
    return json({ error: "MFA_EMAIL_INVALID" }, 400);
  }

  const code = randomCode();
  const { data, error } = await caller.adminClient.rpc("mfa_request_code", {
    p_user_id: caller.userId,
    p_email: email || null,
    p_code_hash: await hashCode(caller.userId, code),
  });
  if (error) return internalError("mfa-send-code", error);
  if (data.status !== "OK") return json({ error: data.status }, 400);

  try {
    await sendCodeMail(data.email, code);
  } catch (cause) {
    console.error("[mfa-send-code]", cause);
    return json({ error: "MFA_SEND_FAILED" }, 502);
  }

  return json({ success: true, maskedEmail: data.masked_email });
});
