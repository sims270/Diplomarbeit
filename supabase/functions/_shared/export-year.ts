// Jahr einer Excel-Liste (Tankliste, Umsatzlisten, Gewinnliste, Reisekosten).
//
// Jede Liste gibt es je Jahr als eigene Datei ("Tankliste_2027.xlsx"). Die App
// schickt das Jahr im JSON-Body mit: { "year": 2027 }. Ohne Angabe gilt das
// laufende Jahr in Wien. null = ungültige Angabe, die Function antwortet 400.

export function currentViennaYear(): number {
  return Number(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna", year: "numeric" }).format(
      new Date(),
    ),
  );
}

export async function readExportYear(req: Request): Promise<number | null> {
  let body: unknown = null;
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    return null;
  }

  const raw = body && typeof body === "object" ? (body as { year?: unknown }).year : undefined;
  if (raw === undefined || raw === null) return currentViennaYear();
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 2020 && raw <= 2100
    ? raw
    : null;
}

/** Feste Kennung für die App, die sie übersetzt. */
export const INVALID_YEAR = "INVALID_YEAR";
