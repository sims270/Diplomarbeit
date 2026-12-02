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
export async function loadPasswordKey(): Promise<CryptoKey> {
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
export async function encryptPassword(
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
export async function decryptPassword(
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
