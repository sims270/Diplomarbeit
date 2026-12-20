/**
 * Betrag aus einem Freitextfeld wie "1.200 € netto" — dieselbe Regel wie
 * parseGermanAmount in export-external-profit. Leer zählt als 0, null heißt
 * unlesbar.
 */
export function parseGermanAmount(raw: string | null): number | null {
  const cleaned = (raw ?? '').replace(/[^\d,.-]/g, '');
  if (!cleaned) return 0;
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(cleaned)
      ? cleaned.replace(/\./g, '')
      : cleaned;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}
