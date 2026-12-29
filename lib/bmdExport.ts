/**
 * Ausgangsrechnungen als Buchungsdatei für BMD NTCS (Import "buc_export").
 *
 * Aufbau nach einer Beispieldatei aus der BMD der Firma: Zeile 1 ein fester
 * Kopf, Zeile 2 die 40 Spaltennamen, dann je Rechnung
 *   * eine Kundenzeile (buchcode 1): Konto des Kunden, Bruttobetrag positiv,
 *     Zahlungsziel in Tagen; Gegenkonto nur, wenn es genau ein Erlöskonto gibt
 *   * eine Erlöszeile je Erlöskonto (buchcode 2): Nettobetrag und Steuer
 *     negativ, Gegenkonto der Kunde.
 * Die Erlöse werden auf die Konten der LKW aufgeteilt, die die Ladungen
 * gefahren haben (bmd_erloeskonten). Fremdaufträge und LKW ohne eigenes Konto
 * gehen auf das allgemeine Konto.
 *
 * Zwei Steuerfälle wie in der Buchhaltung: Inland 20 % (Steuercode 1) und
 * Kunde mit UID in einem anderen EU-Land, 0 % (Steuercode 77, mit UID und den
 * Angaben für die Zusammenfassende Meldung). Alles andere — Drittland, andere
 * Steuersätze — kommt nicht in die Datei, sondern in die Liste der
 * übersprungenen Rechnungen; die bucht die Buchhaltung wie bisher selbst.
 *
 * Reine Funktionen ohne Datenbank: Laden und Speichern macht
 * app/services/bmdExportService.ts.
 */

export interface BmdInvoiceItem {
  /** Preis samt Stopp- und Dieselzuschlag (positionTotal); null = kein Preis. */
  total: number | null;
  /** Beim Erledigen festgehaltenes Kennzeichen; null bei Fremdaufträgen. */
  plate: string | null;
  external: boolean;
}

export interface BmdInvoice {
  id: string;
  belegnummer: string;
  /** ISO 'YYYY-MM-DD'. */
  rechnungsdatum: string;
  empfaengerName: string;
  /** BMD-Konto des Kunden (invoices.kundennummer = site_companies.bmd_kto_nr). */
  kundennummer: string;
  uidNummer: string;
  ustSatz: number | null;
  zahlungsziel: string;
  gegenverrechnung: boolean;
  /** Wie auf der Rechnung (computeInvoiceTotals). */
  netto: number | null;
  ust: number | null;
  end: number | null;
  items: BmdInvoiceItem[];
}

export interface BmdRevenueAccount {
  inland: string;
  eu: string;
}

/** Erlöskonten je bmdPlateKey; '' = allgemein. */
export type BmdRevenueAccounts = Map<string, BmdRevenueAccount>;

export type BmdSkipReason =
  | 'noCustomerAccount'
  | 'invalidNumber'
  | 'noDate'
  | 'nonEu'
  | 'taxRate'
  | 'noAmount'
  | 'noRevenueAccount'
  | 'totalsMismatch';

export interface BmdBuildResult {
  included: { invoice: BmdInvoice; lines: string[][] }[];
  skipped: { invoice: BmdInvoice; reason: BmdSkipReason }[];
}

/** Kennzeichen nur aus Großbuchstaben und Ziffern: "LN-TSH 03" → "LNTSH03". */
export function bmdPlateKey(plate: string): string {
  return plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const HEADER_LINE =
  'bmdfibu-buerf type=ntcs prog_kz=buc_export characterset=ansi ' + ';'.repeat(39);

export const BMD_COLUMNS = [
  'satzart', 'konto', 'gkonto', 'buchdatum', 'belegdatum', 'belegnr', 'ebkennz', 'betrag',
  'waehrung', 'text', 'buchtyp', 'buchsymbol', 'prozent', 'steuercode', 'buchcode', 'buchart',
  'periode', 'zziel', 'skontopz', 'skontotage', 'skontopz2', 'skontotage2', 'skontopz3',
  'skontotage3', 'skontopz4', 'skontotage4', 'skontofreikz', 'uva-periode', 'uva-kursdatum',
  'gegenbuchkz', 'verbuchkz', 'umsatzrelevanz', 'verbuchstatus', 'steuer', 'uidnr',
  'dl-iso-code', 'dl-code', 'dl-kennz', 'ausz-belegnr', 'ausz-buchsymbol',
] as const;

type Column = (typeof BMD_COLUMNS)[number];

/** EU-Länder nach dem Kürzel am Anfang der UID (Griechenland: EL). Ohne Österreich. */
const EU_UID_PREFIXES = new Set([
  'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT',
  'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
]);

/** Inland 20 %, EU-Kunde 0 %; sonst null (kommt nicht in die Datei). */
type TaxCase = { kind: 'inland'; prozent: 20 } | { kind: 'eu'; uid: string; country: string };

const roundCents = (value: number) => Math.round(value * 100) / 100;

/** "4881,76", "-6090" — Dezimalkomma, ohne Tausenderpunkt, wie in BMD. */
export function formatBmdAmount(value: number): string {
  const rounded = roundCents(value);
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  return text.replace('.', ',');
}

function germanDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function taxCaseOf(invoice: BmdInvoice): TaxCase | 'nonEu' | 'taxRate' {
  if (invoice.ustSatz === 20) return { kind: 'inland', prozent: 20 };
  if (invoice.ustSatz !== 0) return 'taxRate';
  const uid = invoice.uidNummer.replace(/\s+/g, '').toUpperCase();
  const prefix = uid.slice(0, 2);
  return EU_UID_PREFIXES.has(prefix) ? { kind: 'eu', uid, country: prefix } : 'nonEu';
}

/** Zahlungsziel in Tagen aus "14 Tage netto ohne Abzug"; leer, wenn keins dasteht. */
function paymentDays(invoice: BmdInvoice): string {
  if (invoice.gegenverrechnung) return '0';
  const match = invoice.zahlungsziel.match(/(\d+)\s*Tag/i);
  return match ? String(Number(match[1])) : '';
}

/**
 * Netto auf die Erlöskonten verteilen: je Position der Betrag auf das Konto
 * ihres LKW. Hat der Chef den Nettobetrag von Hand geändert, wird im selben
 * Verhältnis verteilt; was beim Runden übrig bleibt, geht auf das größte Konto.
 */
function splitNetto(
  invoice: BmdInvoice,
  netto: number,
  accountFor: (item: BmdInvoiceItem) => string
): Map<string, number> | null {
  const shares = new Map<string, number>();
  for (const item of invoice.items) {
    if (item.total === null || item.total === 0) continue;
    const account = accountFor(item);
    shares.set(account, (shares.get(account) ?? 0) + item.total);
  }

  const sum = [...shares.values()].reduce((a, b) => a + b, 0);
  if (shares.size === 0 || sum === 0) {
    // Positionen ohne Preis, aber ein Nettobetrag von Hand: alles allgemein.
    const general = accountFor({ total: netto, plate: null, external: true });
    return general ? new Map([[general, netto]]) : null;
  }

  const result = new Map<string, number>();
  for (const [account, share] of shares) result.set(account, roundCents((share / sum) * netto));
  balance(result, netto);
  return result;
}

/** Rundungsrest auf den größten Betrag, damit die Summe genau stimmt. */
function balance(values: Map<string, number>, target: number): void {
  const sum = roundCents([...values.values()].reduce((a, b) => a + b, 0));
  const rest = roundCents(target - sum);
  if (rest === 0) return;
  let largest = '';
  for (const [key, value] of values) {
    if (largest === '' || Math.abs(value) > Math.abs(values.get(largest) ?? 0)) largest = key;
  }
  values.set(largest, roundCents((values.get(largest) ?? 0) + rest));
}

function line(values: Partial<Record<Column, string>>): string[] {
  return BMD_COLUMNS.map((column) => values[column] ?? '');
}

export function buildBmdRows(
  invoices: BmdInvoice[],
  accounts: BmdRevenueAccounts
): BmdBuildResult {
  const result: BmdBuildResult = { included: [], skipped: [] };
  const general = accounts.get('') ?? { inland: '', eu: '' };

  for (const invoice of invoices) {
    const skip = (reason: BmdSkipReason) => result.skipped.push({ invoice, reason });

    const kunde = invoice.kundennummer.trim();
    if (!/^\d+$/.test(kunde)) {
      skip('noCustomerAccount');
      continue;
    }
    // BMD führt Belegnummern als Zahl, ohne das Jahr: "837/2026" → 837, "05" → 5.
    const belegnummer = /^(\d+)(?:\s*\/\s*\d{4})?$/.exec(invoice.belegnummer.trim())?.[1];
    if (!belegnummer) {
      skip('invalidNumber');
      continue;
    }
    const belegnr = String(Number(belegnummer));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(invoice.rechnungsdatum)) {
      skip('noDate');
      continue;
    }

    const tax = taxCaseOf(invoice);
    if (tax === 'nonEu' || tax === 'taxRate') {
      skip(tax);
      continue;
    }

    const { netto, ust, end } = invoice;
    if (netto === null || netto === 0 || end === null) {
      skip('noAmount');
      continue;
    }
    const ustBetrag = tax.kind === 'inland' ? (ust ?? 0) : 0;
    // Eine Buchung muss aufgehen: Brutto = Netto + Steuer.
    if (roundCents(netto + ustBetrag) !== roundCents(end)) {
      skip('totalsMismatch');
      continue;
    }

    const accountFor = (item: BmdInvoiceItem): string => {
      const own = !item.external && item.plate ? accounts.get(bmdPlateKey(item.plate)) : undefined;
      const account = tax.kind === 'inland' ? own?.inland || general.inland : own?.eu || general.eu;
      return account.trim();
    };
    const erloese = splitNetto(invoice, netto, accountFor);
    if (!erloese || [...erloese.keys()].some((account) => !/^\d+$/.test(account))) {
      skip('noRevenueAccount');
      continue;
    }

    // Steuer je Erlöskonto, Rundungsrest wie beim Netto aufs größte Konto.
    const steuern = new Map<string, number>();
    if (tax.kind === 'inland') {
      for (const [account, value] of erloese) {
        steuern.set(account, roundCents((value * tax.prozent) / 100));
      }
      balance(steuern, ustBetrag);
    }

    const datum = germanDate(invoice.rechnungsdatum);
    const [jahr, monat] = invoice.rechnungsdatum.split('-');
    const common: Partial<Record<Column, string>> = {
      satzart: '0',
      buchdatum: datum,
      belegdatum: datum,
      belegnr,
      ebkennz: '0',
      waehrung: 'EUR',
      text: `AR ${belegnr}, ${invoice.empfaengerName.trim()}`.replace(/[;\r\n]+/g, ' '),
      buchtyp: '1',
      buchsymbol: 'AR',
      prozent: tax.kind === 'inland' ? '20' : '0',
      steuercode: tax.kind === 'inland' ? '1' : '77',
      buchart: '1001',
      periode: String(Number(monat)),
      'uva-periode': `${jahr}${monat}`,
      'uva-kursdatum': datum,
      gegenbuchkz: 'O',
      umsatzrelevanz: '1',
      verbuchstatus: '0',
      ...(tax.kind === 'eu'
        ? { uidnr: tax.uid, 'dl-iso-code': tax.country, 'dl-code': '2250', 'dl-kennz': '1' }
        : {}),
    };

    const lines = [
      line({
        ...common,
        konto: kunde,
        gkonto: erloese.size === 1 ? [...erloese.keys()][0] : '',
        betrag: formatBmdAmount(end),
        buchcode: '1',
        zziel: paymentDays(invoice),
        skontopz: '0',
        skontotage: '0',
        skontopz2: '0',
        skontotage2: '0',
        skontopz3: '0',
        skontotage3: '0',
        skontopz4: '0',
        skontotage4: '0',
        skontofreikz: '0',
        verbuchkz: 'Z',
      }),
      ...[...erloese].map(([account, value]) =>
        line({
          ...common,
          konto: account,
          gkonto: kunde,
          betrag: formatBmdAmount(-value),
          buchcode: '2',
          skontotage: '0',
          skontotage2: '0',
          skontotage3: '0',
          skontotage4: '0',
          verbuchkz: 'A',
          steuer: tax.kind === 'inland' ? formatBmdAmount(-(steuern.get(account) ?? 0)) : '',
        })
      ),
    ];

    result.included.push({ invoice, lines });
  }

  return result;
}

/** Die ganze Datei als Text, Zeilenende wie in BMD (CRLF). */
export function toBmdCsv(result: BmdBuildResult): string {
  const rows = [
    HEADER_LINE,
    BMD_COLUMNS.join(';'),
    ...result.included.flatMap(({ lines }) => lines.map((values) => values.join(';'))),
  ];
  return rows.join('\r\n') + '\r\n';
}

// Windows-1252 weicht nur bei 0x80–0x9F von Latin-1 ab.
const CP1252_EXTRA: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
  '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93,
  '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/**
 * Text als ANSI (Windows-1252), wie es der Kopf der Datei ankündigt — sonst
 * stünden in BMD "MÃ¼ller" statt "Müller". Zeichen, die es dort nicht gibt,
 * werden zu "?".
 */
export function encodeAnsi(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0x3f;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) bytes.push(code);
    else bytes.push(CP1252_EXTRA[char] ?? 0x3f);
  }
  return Uint8Array.from(bytes);
}
