// ============================================================================
// create-external-driver — EIGENSTAENDIGE FASSUNG FUER DAS SUPABASE-DASHBOARD
// ============================================================================
//
// AUTOMATISCH ERZEUGT aus supabase/functions/create-external-driver/index.ts —
// nicht direkt bearbeiten. Aenderungen gehoeren in die Repo-Fassung; diese
// Datei wird daraus neu gebaut.
//
// Unterschied: die Helfer aus _shared/cors.ts, _shared/email.ts, _shared/password.ts, _shared/password-crypto.ts, _shared/verify-boss.ts stehen hier inline. Der
// Dashboard-Editor legt die eingefuegte Datei allein unter
// /tmp/.../source/index.ts ab, relative Imports laufen dort ins Leere.
//
// Sobald die Supabase CLI eingerichtet ist, ist die Repo-Fassung die
// massgebliche und diese Datei wird nicht mehr gebraucht.
// ============================================================================

// Supabase Edge Function: create-external-driver
//
// Lets an authenticated "boss" account create a time-limited account for a
// subcontractor's driver ("fremder Fahrer"). Der Chef gibt Firmennamen,
// Benutzername und Ablaufdatum an; das Passwort entsteht hier. Fehlt der
// Benutzername, wird er wie früher aus dem Firmennamen gebildet. Welche
// Fremdaufträge der Zugang sieht, weist die App danach getrennt zu
// (external_orders.assigned_external_user_id).
//
// Das Passwort ist ein Einmalpasswort: 7 Tage lang lässt sich damit ein eigenes
// festlegen (set-external-password). Bis dahin steht es verschlüsselt in
// external_driver_passwords (20261202110000_encrypt_external_driver_passwords.sql),
// damit der Chef es beim Teilen eines Auftrags noch einmal mitschicken kann.
// Braucht das Secret EXTERNAL_PASSWORD_KEY.
// Ein neues Passwort vergibt reset-external-driver-password.
//
// Deploy: supabase functions deploy create-external-driver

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

// --------------------------------------------------------------- _shared/email
// Keep this identical to lib/username.ts on the app side (React Native /
// Node runtime) — both must derive the exact same synthetic email for the
// same username, or login will fail after the boss creates/renames an
// account here.
const ACCOUNT_EMAIL_DOMAIN = "accounts.translogpro.internal";

const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{3,32}$/;

function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username.trim());
}

function usernameToEmail(username: string): string {
  return `${username.trim().toLowerCase()}@${ACCOUNT_EMAIL_DOMAIN}`;
}

function emailToUsername(email: string): string {
  return email.split("@")[0];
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
function randomSuffix(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

// "Honisch Transporte GmbH" → "fremd-honisch". Das erste Wort des
// Firmennamens genügt zum Wiedererkennen und bleibt kurz genug zum Abtippen.
function baseUsername(label: string): string {
  const firstWord = label
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .find((part) => part.length > 0) ?? "";

  const candidate = `fremd-${firstWord.slice(0, 20)}`;
  return firstWord && isValidUsername(candidate) ? candidate : `fremd-${randomSuffix()}`;
}

// Heute in Wien als YYYY-MM-DD — der Zugang gilt bis 23:59 Wiener Zeit.
function viennaToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna" }).format(new Date());
}

class UsernameTakenError extends Error {}

// Legt das Auth-Konto an. Beim selbst gebildeten Namen wird bei Bedarf
// durchnummeriert: fremd-honisch, fremd-honisch-2, fremd-honisch-3, … Hat
// der Chef den Namen gewählt, bleibt es bei genau diesem — sonst hießen
// zwei Zugänge fast gleich und ließen sich verwechseln.
async function createAuthUser(
  adminClient: SupabaseClient,
  base: string,
  password: string,
  allowNumbering: boolean
): Promise<{ userId: string; username: string }> {
  const maxAttempts = allowNumbering ? 20 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const username = attempt === 1 ? base : `${base}-${attempt}`;
    const { data, error } = await adminClient.auth.admin.createUser({
      email: usernameToEmail(username),
      password,
      email_confirm: true,
    });

    if (!error && data.user) {
      return { userId: data.user.id, username };
    }
    if (!error?.message.toLowerCase().includes("already")) {
      throw new Error(error?.message ?? "Could not create user");
    }
  }
  // Die Meldung ist eine feste Kennung, die App übersetzt sie.
  throw new UsernameTakenError(allowNumbering ? "NO_FREE_USERNAME" : "USERNAME_TAKEN");
}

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

  let body: { label?: string; username?: string; expiresOn?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const label = body.label?.trim() ?? "";
  const expiresOn = body.expiresOn?.trim() ?? "";
  const username =
    typeof body.username === "string" ? body.username.trim().toLowerCase() : "";

  if (!label) {
    return json({ error: "Bitte einen Namen für den Zugang angeben" }, 400);
  }
  if (label.length > 100) {
    return json({ error: "Der Name darf höchstens 100 Zeichen lang sein" }, 400);
  }
  if (username && !isValidUsername(username)) {
    return json(
      { error: "Benutzername: 3–32 Zeichen, nur Buchstaben, Ziffern, . _ -" },
      400
    );
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || Number.isNaN(Date.parse(expiresOn))) {
    return json({ error: "Ungültiges Ablaufdatum" }, 400);
  }
  if (expiresOn < viennaToday()) {
    return json({ error: "Das Ablaufdatum liegt in der Vergangenheit" }, 400);
  }

  const password = randomPassword();
  const oneTimeExpiresAt = oneTimePasswordExpiry();

  // Vor dem Anlegen: Fehlt das Secret, soll gar kein Konto entstehen.
  let key: CryptoKey;
  try {
    key = await loadPasswordKey();
  } catch (keyError) {
    // Ein Einrichtungsfehler im Projekt, kein Datenbankfehler: als feste
    // Kennung melden, damit man in der App sieht, was zu tun ist.
    console.error("[create-external-driver]", keyError);
    return json({ error: "EXTERNAL_PASSWORD_KEY_MISSING" }, 500);
  }

  let created: { userId: string; username: string };
  try {
    created = username
      ? await createAuthUser(adminClient, username, password, false)
      : await createAuthUser(adminClient, baseUsername(label), password, true);
  } catch (createError) {
    // Erwartet, etwa wenn ein eigener Fahrer, ein Chef oder ein liegen
    // gebliebenes Konto den Namen schon hat: kein interner Fehler.
    if (createError instanceof UsernameTakenError) {
      return json({ error: createError.message }, 409);
    }
    return internalError("create-external-driver", createError);
  }

  // Rolle, Zugang und Passwort. Scheitert einer der Schritte, das Konto wieder
  // entfernen — ein Konto ohne Rolle käme ohnehin nirgends hinein, stünde
  // aber als Leiche in der Benutzerliste. Die Zeilen in den Tabellen
  // verschwinden dabei per Cascade mit.
  const { error: profileError } = await adminClient
    .from("profiles")
    .insert({ id: created.userId, role: "external_driver" });

  const { error: accountError } = profileError
    ? { error: profileError }
    : await adminClient.from("external_driver_accounts").insert({
        user_id: created.userId,
        username: created.username,
        label,
        expires_on: expiresOn,
        one_time_expires_at: oneTimeExpiresAt,
        created_by: caller.id,
      });

  const { error: passwordError } = accountError
    ? { error: accountError }
    : await adminClient.from("external_driver_passwords").insert({
        user_id: created.userId,
        ciphertext: await encryptPassword(key, created.userId, password),
      });

  if (passwordError) {
    await adminClient.auth.admin.deleteUser(created.userId);
    return internalError("create-external-driver", passwordError);
  }

  return json({
    success: true,
    userId: created.userId,
    username: created.username,
    password,
    label,
    expiresOn,
    oneTimeExpiresAt,
  });
});
