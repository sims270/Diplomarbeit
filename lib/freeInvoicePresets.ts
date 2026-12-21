/**
 * Vorlagen für Rechnungen ohne Auftrag (app/chef/free-invoice.tsx), nach den
 * Rechnungen, die die Firma bisher in Excel geschrieben hat. Die Texte
 * stehen so auf der Rechnung und bleiben deshalb deutsch; nur die Namen in
 * der Auswahlliste kommen aus constants/translations.ts.
 *
 * {nr}, {datum}, {lade}, {entlade} füllt der gewählte Fremdauftrag; ohne
 * Auftrag bleibt "…" stehen, das der Chef selbst ersetzt.
 */
export type FreeInvoicePresetKey = 'termin' | 'poenale' | 'ersatz' | 'inkasso' | 'material' | 'eigen';

export const FREE_INVOICE_PRESET_KEYS: FreeInvoicePresetKey[] = [
  'termin',
  'poenale',
  'ersatz',
  'inkasso',
  'material',
  'eigen',
];

/** Zeile unter den Summen bei 0 %: Schadenersatz ist nicht umsatzsteuerbar. */
export const SCHADENERSATZ_TEXT = '„nicht steuerbarer Schadenersatz“';

export const ZAHLUNGSZIEL_SOFORT = 'netto, sofort nach Rechnungserhalt';

export interface FreeInvoicePreset {
  titel: string;
  details: string;
  /** Stückzeilen (Material): Text vorgegeben, Menge und Preis trägt der Chef ein. */
  zeilen: string[];
  ustSatz: '0' | '20' | null;
  /** null = Häkchen bleibt, wie es ist. */
  gegenverrechnung: boolean | null;
}

const BEZUG_ZEILEN = 'zu unserem Transportauftrag Nr. {nr} vom {datum}\nLadestelle: {lade}\nEntladestelle: {entlade}';

export const FREE_INVOICE_PRESETS: Record<FreeInvoicePresetKey, FreeInvoicePreset> = {
  termin: {
    titel: 'Nichteinhaltung des Lade- bzw. Entladetermins',
    details:
      `${BEZUG_ZEILEN}\n` +
      'Da die Termine Ihrerseits nicht eingehalten wurden, stellen wir Ihnen den vereinbarten Terminzuschlag in Rechnung.',
    zeilen: [],
    ustSatz: '0',
    gegenverrechnung: true,
  },
  poenale: {
    titel: 'Pönale – die Ablieferbelege wurden nicht innerhalb von 5 Werktagen übermittelt',
    details: BEZUG_ZEILEN,
    zeilen: [],
    ustSatz: '0',
    gegenverrechnung: true,
  },
  ersatz: {
    titel: 'Mehrkosten – Organisation von einem Ersatzfahrzeug',
    details: 'unser Transportauftrag Nr. {nr} vom {datum}\nLadestelle: {lade}\nEntladestelle: {entlade}\nsiehe Beilagen',
    zeilen: [],
    ustSatz: '0',
    gegenverrechnung: null,
  },
  inkasso: {
    titel: 'Inkassogebühren TimoCom',
    details: 'zu unserer Re. Nr. …',
    zeilen: [],
    ustSatz: '0',
    gegenverrechnung: false,
  },
  material: {
    titel: '',
    details: '',
    zeilen: ['Antirutschmatten', 'Spanngurte', 'Bearbeitungsgebühr'],
    ustSatz: '20',
    gegenverrechnung: null,
  },
  eigen: {
    titel: '',
    details: '',
    zeilen: [],
    ustSatz: null,
    gegenverrechnung: null,
  },
};

export interface PresetOrder {
  orderNr: string;
  /** 'TT.MM.JJJJ' */
  datum: string;
  ladestelle: string;
  entladestelle: string;
}

/** Setzt die Angaben des Auftrags ein; ohne Auftrag "…". */
export function fillPresetText(text: string, order: PresetOrder | null): string {
  return text
    .replaceAll('{nr}', order?.orderNr || '…')
    .replaceAll('{datum}', order?.datum || '…')
    .replaceAll('{lade}', order?.ladestelle || '…')
    .replaceAll('{entlade}', order?.entladestelle || '…');
}
