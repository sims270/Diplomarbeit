/**
 * Anschrift einer Firma aus den Spalten strasse/plz/ort, in der Form, die
 * direkt in ein Adressfeld des Formulars und auf den Transportauftrag geht.
 *
 * Von den Ladestellen (site_companies) und den Frächtern
 * (carrier_companies) gemeinsam genutzt — beide führen dieselben drei
 * Spalten, und die Schreibweise muss auf dem Papier dieselbe sein.
 */
export interface AddressRow {
  strasse: string | null;
  plz: string | null;
  ort: string | null;
}

/**
 * "voestalpine-Straße 3, A-4020 Linz". Fehlt ein Teil in der Tabelle, fällt
 * er samt Trennzeichen weg, statt eine Lücke oder einen losen Beistrich zu
 * hinterlassen.
 */
export function formatCompanyAddress({ strasse, plz, ort }: AddressRow): string {
  const postcode = plz?.trim();
  const town = [postcode && withCountryCode(postcode), ort?.trim()].filter(Boolean).join(' ');
  return [strasse?.trim(), town].filter(Boolean).join(', ');
}

/**
 * Länderkürzel vor der Postleitzahl. Ein Land steht nicht in der Tabelle;
 * eine vierstellige PLZ ohne Kürzel ist österreichisch und bekommt "AT-"
 * (Vorgabe der Firma, 15.12.2026; früher "A-"). Eine PLZ, die schon eines
 * mitbringt (etwa "D-59174"), bleibt unangetastet, ein altes "A-" wird
 * "AT-". Eine fünfstellige PLZ ohne Kürzel ist nicht österreichisch — welches
 * Land, wird nicht geraten; sie bleibt ohne Kürzel.
 */
function withCountryCode(postcode: string): string {
  const austrian = postcode.match(/^A\s*-\s*(\d{4})$/i);
  if (austrian) return `AT-${austrian[1]}`;
  if (/^[A-Za-z]{1,3}\s*-/.test(postcode)) return postcode;
  return /^\d{4}$/.test(postcode) ? `AT-${postcode}` : postcode;
}
