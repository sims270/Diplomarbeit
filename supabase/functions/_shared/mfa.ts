import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@11";

interface MfaCaller {
  userId: string;
  sessionId: string;
  adminClient: SupabaseClient;
}

// Wer ruft auf, und mit welcher Anmeldung? Bewusst ohne Rollenprüfung über
// app_role(): Die liefert vor der Bestätigung nichts, und genau dann werden
// diese Functions gebraucht. Null = keine gültige Sitzung.
export async function mfaCaller(req: Request): Promise<MfaCaller | null> {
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
export function randomCode(): string {
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0] >= limit);
  return String(buffer[0] % 1_000_000).padStart(6, "0");
}

export function randomToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

// Muss zu mfa_use_device in 20261229100000_mfa_email.sql passen.
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

// Mit Schlüssel: Eine Million mögliche Codes wäre aus einem einfachen Hash
// sofort zurückgerechnet.
export async function hashCode(userId: string, code: string): Promise<string> {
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
export async function sendCodeMail(to: string, code: string): Promise<void> {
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
