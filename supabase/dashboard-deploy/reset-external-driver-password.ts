// ============================================================================
// reset-external-driver-password — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/reset-external-driver-password/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/password.ts, _shared/password-crypto.ts, _shared/verify-boss.ts stehen hier inline. Der
// Dashboard-Editor legt die eingefuegte Datei allein unter
// /tmp/.../source/index.ts ab, relative Imports laufen dort ins Leere.
//
// Sobald die Supabase CLI eingerichtet ist, ist die Repo-Fassung die
// massgebliche und diese Datei wird nicht mehr gebraucht.
// ============================================================================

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

import {
  createClient,
  type SupabaseClient,
  type User,
} from "jsr:@supabase/supabase-js@2";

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

// ------------------------------------------------------------ _shared/password
// Zufallspasswörter für die Zugänge fremder Fahrer — beim Anlegen
// (create-external-driver) und beim Neu-Erstellen
// (reset-external-driver-password).

// Ohne Zeichen, die sich beim Abtippen verwechseln lassen (0/O, 1/l/I).
const PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
const PASSWORD_LENGTH = 12;

function randomPassword(): string {
  // Nur Bytes unterhalb des größten Vielfachen der Alphabetlänge verwenden,
  // sonst kämen die ersten Zeichen des Alphabets häufiger vor.
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  let password = "";
  while (password.length < PASSWORD_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH * 2));
    for (const byte of bytes) {
      if (byte < limit && password.length < PASSWORD_LENGTH) {
        password += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
      }
    }
  }
  return password;
}

// So lange lässt sich mit einem Einmalpasswort ein eigenes festlegen
// (set-external-password).
const ONE_TIME_PASSWORD_DAYS = 7;

function oneTimePasswordExpiry(): string {
  return new Date(Date.now() + ONE_TIME_PASSWORD_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

// ----------------------------------------------------- _shared/password-crypto
// Verschlüsselt die Passwörter der fremden Fahrer für
// public.external_driver_passwords (AES-256-GCM). Ein Hash ginge nicht: Der
// Chef muss das Passwort beim Teilen eines Auftrags wieder mitschicken.
//
// Der Schlüssel steht nur im Secret EXTERNAL_PASSWORD_KEY der Edge Functions
// (32 Zufallsbytes, Base64), nie in der Datenbank. Wer nur die Tabelle oder
// ein Backup hat, kann damit nichts anfangen. Geht er verloren, bekommt jeder
// Zugang einmal ein neues Passwort; die Anmeldung ist davon nicht betroffen.

const CIPHER_VERSION = "v1";
const IV_LENGTH = 12;

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string) {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

// Wirft, wenn das Secret fehlt oder falsch ist. Vor dem Anlegen oder Ändern
// eines Kontos aufrufen, damit nichts halb Fertiges entsteht.
async function loadPasswordKey(): Promise<CryptoKey> {
  const secret = Deno.env.get("EXTERNAL_PASSWORD_KEY")?.trim();
  if (!secret) {
    throw new Error("Secret EXTERNAL_PASSWORD_KEY fehlt");
  }
  const raw = fromBase64(secret);
  if (raw.length !== 32) {
    throw new Error("EXTERNAL_PASSWORD_KEY muss 32 Bytes in Base64 sein");
  }
  return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Die userId geht als Zusatzdaten ein: Ein Eintrag lässt sich nur für das
// Konto entschlüsseln, für das er geschrieben wurde.
async function encryptPassword(
  key: CryptoKey,
  userId: string,
  password: string
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encoder = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(userId) },
    key,
    encoder.encode(password)
  );
  return [CIPHER_VERSION, toBase64(iv), toBase64(new Uint8Array(encrypted))].join(":");
}

// Wirft bei falschem Schlüssel, falschem Konto oder verändertem Text.
async function decryptPassword(
  key: CryptoKey,
  userId: string,
  ciphertext: string
): Promise<string> {
  const [version, iv, encrypted] = ciphertext.split(":");
  if (version !== CIPHER_VERSION || !iv || !encrypted) {
    throw new Error("Unbekanntes Format");
  }
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(iv),
      additionalData: new TextEncoder().encode(userId),
    },
    key,
    fromBase64(encrypted)
  );
  return new TextDecoder().decode(decrypted);
}

// --------------------------------------------------------- _shared/verify-boss
interface VerifyBossResult {
  caller?: User;
  adminClient?: SupabaseClient;
  error?: string;
  status?: number;
}

// Die Rolle eines Kontos aus public.profiles
// (supabase/migrations/20260915110000_create_profiles.sql). Nicht aus dem
// user_metadata: das kann jeder Nutzer selbst ändern.
async function getRole(
  adminClient: SupabaseClient,
  userId: string
): Promise<string | null> {
  const { data, error } = await adminClient
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data?.role as string | undefined) ?? null;
}

// Confirms the request carries a valid session for a "boss" account, then
// hands back an admin client (service_role) for the caller to use. The
// service_role key never leaves this server-side runtime.
async function verifyBoss(req: Request): Promise<VerifyBossResult> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return { error: "Missing Authorization header", status: 401 };
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Scoped to the caller's own JWT — only used to find out who's calling.
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const {
    data: { user: caller },
    error: callerError,
  } = await callerClient.auth.getUser();

  if (callerError || !caller) {
    return { error: "Invalid or expired session", status: 401 };
  }

  // x-audit-actor: Mit dem Service-Role-Schlüssel ist auth.uid() leer. Das
  // Änderungsprotokoll (20261210120000_audit_log.sql) liest den Chef dann aus
  // diesem Header, aber nur bei service_role — ein Client kann ihn nicht fälschen.
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    global: { headers: { "x-audit-actor": caller.id } },
  });

  // app_role() mit dem JWT des Aufrufers statt eines Blicks in profiles: Nur so
  // zählt auch die E-Mail-Bestätigung (20261229110000_enforce_mfa.sql). Der
  // Service-Role-Schlüssel ginge daran vorbei.
  const { data: role, error: roleError } = await callerClient.rpc("app_role");
  if (roleError) {
    console.error("[verify-boss]", roleError);
    return { error: INTERNAL_ERROR_MESSAGE, status: 500 };
  }
  if (role !== "boss") {
    return { error: "Only a boss account can do this", status: 403 };
  }

  return { caller, adminClient };
}

// ---------------------------------------------------------------- die Function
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
