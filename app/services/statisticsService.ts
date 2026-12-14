// Zahlen für den Tab "Auswertung" des Chefs (app/chef/(tabs)/statistics.tsx).
// Nur lesend, aus denselben Tabellen und nach denselben Regeln wie die
// Excel-Listen:
//   * Preis eines eigenen Auftrags: aus der Rechnung (invoice_items), sonst
//     am Auftrag (order_prices) — wie revenueListService.getRevenueTrips.
//     Eine eingetragene Gutschrift steht dort ebenfalls (creditNoteService).
//   * Fremdauftrag: Einnahme aus der Rechnung, sonst customer_price; Ausgabe
//     Frachtrate + Terminzuschlag — wie export-external-profit.
//   * Kunde: Auftraggeber, sonst Ladestelle (billingCompanyOf).
//   * Datum: Ladedatum, sonst Entladedatum, sonst Tag des Abschlusses.
//   * "Pro LKW": nur LKW aus dem Fuhrpark (license_plates), wie die
//     Kennzeichen-Auswahl in "Listen". Vertippte Kennzeichen aus Tankliste
//     oder Auftrag tauchen so nicht als eigener LKW auf.
// Gerechnet wird in der App: Es sind wenige tausend Zeilen, und so braucht
// es keine Migration.
import { billingCompanyOf } from '@/app/services/invoiceService';
import { fetchAll } from '@/lib/fetchAll';
import { plateKey } from '@/lib/plateKey';
import { supabase } from '@/lib/supabase';

export interface StatOrder {
  id: string;
  external: boolean;
  /** ISO 'YYYY-MM-DD' */
  date: string;
  customer: string;
  /** Einnahme; null = kein Preis eingetragen. */
  revenue: number | null;
  /** Nur Fremdauftrag: Frachtrate + Terminzuschlag; null = nicht lesbar. */
  expense: number | null;
  /** Nur eigene Aufträge: Kennzeichen beim Erledigen, als Vergleichsschlüssel. */
  plate: string;
  /** Wie eingetragen, für die Anzeige. */
  plateLabel: string;
  /** Beilader haben keine eigene Fahrtstrecke. */
  beilader: boolean;
  freightKm: number;
  emptyKm: number;
}

export interface StatFuel {
  /** ISO 'YYYY-MM-DD' */
  date: string;
  plate: string;
  plateLabel: string;
  /** Diesel + AdBlue laut Beleg; null = Preis noch nicht eingetragen. */
  cost: number | null;
}

export interface StatVehicle {
  /** Vergleichsschlüssel (plateKey). */
  plate: string;
  label: string;
  /** Ausgeflottet — erscheint nur, wenn er im Zeitraum Daten hat. */
  retired: boolean;
}

export interface StatisticsData {
  orders: StatOrder[];
  fuel: StatFuel[];
  fleet: StatVehicle[];
}

// numeric kommt aus PostgREST als String.
function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Betrag aus einem Freitextfeld wie "1.200 € netto" — dieselbe Regel wie
 * parseGermanAmount in export-external-profit. Leer zählt als 0.
 */
function parseGermanAmount(raw: string | null): number | null {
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

function viennaDate(timestamp: string | null): string {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna' }).format(new Date(timestamp));
}

const round2 = (value: number) => Math.round(value * 100) / 100;

type OwnRow = {
  id: string;
  loading_date: string | null;
  unloading_date: string | null;
  completed_at: string | null;
  client_company: string | null;
  loading_company: string | null;
  license_plate: string | null;
  cargo_type: string | null;
  freight_km: number | null;
  empty_km: number | null;
};

type ExternalRow = {
  id: string;
  loading_date: string | null;
  unloading_date: string | null;
  completed_at: string | null;
  client_company: string | null;
  loading_company: string | null;
  customer_price: string | number | null;
  freight_rate: string | null;
  deadline_surcharge: string | null;
};

type FuelRow = {
  entry_date: string;
  license_plate: string;
  price_total: string | number | null;
  price_adblue: string | number | null;
  liters_adblue: string | number | null;
};

/** Alles Erledigte und alle Tankungen; gefiltert wird in der Ansicht. */
export async function getStatisticsData(): Promise<StatisticsData> {
  const [own, external, invoiceItems, orderPrices, fuel, vehicles] = await Promise.all([
    fetchAll<OwnRow>((from, to) =>
      supabase
        .from('orders')
        .select(
          'id, loading_date, unloading_date, completed_at, client_company, loading_company, license_plate, cargo_type, freight_km, empty_km',
        )
        .eq('status', 'completed')
        .order('id')
        .range(from, to),
    ),
    fetchAll<ExternalRow>((from, to) =>
      supabase
        .from('external_orders')
        .select(
          'id, loading_date, unloading_date, completed_at, client_company, loading_company, customer_price, freight_rate, deadline_surcharge',
        )
        .eq('status', 'completed')
        .order('id')
        .range(from, to),
    ),
    fetchAll<{ order_id: string | null; external_order_id: string | null; preis: string | number | null }>(
      (from, to) =>
        supabase
          .from('invoice_items')
          .select('order_id, external_order_id, preis')
          .order('id')
          .range(from, to),
    ),
    fetchAll<{ order_id: string; preis: string | number | null }>((from, to) =>
      supabase.from('order_prices').select('order_id, preis').order('order_id').range(from, to),
    ),
    fetchAll<FuelRow>((from, to) =>
      supabase
        .from('tank_entries')
        .select('entry_date, license_plate, price_total, price_adblue, liters_adblue')
        .order('id')
        .range(from, to),
    ),
    fetchAll<{ name: string; retired_at: string | null }>((from, to) =>
      supabase.from('license_plates').select('name, retired_at').order('id').range(from, to),
    ),
  ]);

  // Die Rechnung gilt vor dem Auftrag: Dort hat der Chef den Preis zuletzt bearbeitet.
  const invoicePrice = new Map<string, number | null>();
  for (const item of invoiceItems) {
    const id = item.order_id ?? item.external_order_id;
    if (id) invoicePrice.set(id, toNumber(item.preis));
  }
  const orderPrice = new Map(orderPrices.map((row) => [row.order_id, toNumber(row.preis)]));

  const dateOf = (row: {
    loading_date: string | null;
    unloading_date: string | null;
    completed_at: string | null;
  }) => row.loading_date ?? row.unloading_date ?? viennaDate(row.completed_at);

  const customerOf = (row: { client_company: string | null; loading_company: string | null }) =>
    billingCompanyOf({
      clientCompany: row.client_company ?? '',
      loadingCompany: row.loading_company ?? '',
    }).trim();

  const orders: StatOrder[] = [
    ...own.map((row) => ({
      id: row.id,
      external: false,
      date: dateOf(row),
      customer: customerOf(row),
      revenue: invoicePrice.get(row.id) ?? orderPrice.get(row.id) ?? null,
      expense: null,
      plate: row.license_plate ? plateKey(row.license_plate) : '',
      plateLabel: (row.license_plate ?? '').trim(),
      beilader: row.cargo_type === 'beilader',
      freightKm: row.freight_km ?? 0,
      emptyKm: row.empty_km ?? 0,
    })),
    ...external.map((row) => {
      const freight = parseGermanAmount(row.freight_rate);
      const surcharge = parseGermanAmount(row.deadline_surcharge);
      return {
        id: row.id,
        external: true,
        date: dateOf(row),
        customer: customerOf(row),
        revenue: invoicePrice.get(row.id) ?? toNumber(row.customer_price),
        expense: freight === null || surcharge === null ? null : round2(freight + surcharge),
        plate: '',
        plateLabel: '',
        beilader: false,
        freightKm: 0,
        emptyKm: 0,
      };
    }),
  ];

  const fuelEntries: StatFuel[] = fuel.map((row) => {
    const diesel = toNumber(row.price_total);
    // AdBlue zählt nur, wenn welches getankt wurde; dann muss auch sein Preis da sein.
    const hasAdBlue = (toNumber(row.liters_adblue) ?? 0) > 0;
    const adBlue = toNumber(row.price_adblue);
    const cost =
      diesel === null || (hasAdBlue && adBlue === null)
        ? null
        : round2(diesel + (hasAdBlue ? (adBlue ?? 0) : 0));
    return {
      date: row.entry_date,
      plate: plateKey(row.license_plate),
      plateLabel: row.license_plate.trim(),
      cost,
    };
  });

  const fleet: StatVehicle[] = vehicles.map((row) => ({
    plate: plateKey(row.name),
    label: row.name.trim(),
    retired: row.retired_at !== null,
  }));

  return { orders, fuel: fuelEntries, fleet };
}

// --- Auswertung für einen Zeitraum ------------------------------------------

export interface PlateStats {
  plate: string;
  label: string;
  revenue: number;
  /** km mit Ladung plus Leer-km, ohne Beilader. */
  km: number;
  freightKm: number;
  emptyKm: number;
  /** null, wenn keine km (z. B. nur Beilader). */
  revenuePerKm: number | null;
  fuel: number;
}

export interface Statistics {
  revenueOwn: number;
  revenueExternal: number;
  ordersOwn: number;
  ordersExternal: number;
  /** Umsatz der Komplettladungen mit km geteilt durch deren km. */
  revenuePerKm: number | null;
  /** Anteil Leer-km an allen km, 0–1. */
  emptyShare: number | null;
  /** Einnahmen minus Ausgaben der Fremdaufträge mit beiden Beträgen. */
  externalProfit: number;
  fuelCost: number;
  /** Aufträge ohne Preis (eigene) bzw. ohne Einnahme oder Frachtrate (fremde). */
  missingPrices: number;
  /** Tankungen ohne eingetragenen Preis. */
  missingFuelPrices: number;
  /** Nach Monat ('YYYY-MM') oder Jahr ('YYYY'), aufsteigend. */
  timeline: { key: string; own: number; external: number }[];
  /** Aufträge mit Preis — Teiler für "Ø pro Auftrag". */
  pricedOrders: number;
  /** Top 10 nach Umsatz, mit Anzahl der Aufträge. */
  customers: { name: string; revenue: number; orders: number }[];
  plates: PlateStats[];
}

/**
 * Rechnet die Zahlen für die Aufträge und Tankungen, die `inPeriod` zulässt.
 * timelineBy: 'month' für ein Jahr, 'year' für "Alle"; null = keine Zeitachse.
 */
export function computeStatistics(
  data: StatisticsData,
  inPeriod: (isoDate: string) => boolean,
  timelineBy: 'month' | 'year' | null,
): Statistics {
  const orders = data.orders.filter((o) => inPeriod(o.date));
  const fuel = data.fuel.filter((f) => inPeriod(f.date));

  let revenueOwn = 0;
  let revenueExternal = 0;
  let kmRevenue = 0;
  let kmTotal = 0;
  let emptyKm = 0;
  let externalProfit = 0;
  let missingPrices = 0;
  let pricedOrders = 0;

  const timeline = new Map<string, { own: number; external: number }>();
  const customers = new Map<string, { revenue: number; orders: number }>();
  const plates = new Map<string, PlateStats>();

  // Nur LKW aus dem Fuhrpark. Wer noch fährt, steht immer da (auch mit 0);
  // ausgeflottete erst, wenn sie im Zeitraum etwas haben.
  const fleet = new Map(data.fleet.map((vehicle) => [vehicle.plate, vehicle]));
  const newPlate = (vehicle: StatVehicle): PlateStats => ({
    plate: vehicle.plate,
    label: vehicle.label || vehicle.plate,
    revenue: 0,
    km: 0,
    freightKm: 0,
    emptyKm: 0,
    revenuePerKm: null,
    fuel: 0,
  });
  for (const vehicle of data.fleet) {
    if (!vehicle.retired) plates.set(vehicle.plate, newPlate(vehicle));
  }
  const plateEntry = (key: string): PlateStats | null => {
    const vehicle = fleet.get(key);
    if (!vehicle) return null;
    let entry = plates.get(key);
    if (!entry) {
      entry = newPlate(vehicle);
      plates.set(key, entry);
    }
    return entry;
  };

  for (const order of orders) {
    const revenue = order.revenue ?? 0;
    if (order.revenue === null || (order.external && order.expense === null)) missingPrices += 1;
    if (order.revenue !== null) pricedOrders += 1;

    if (order.external) {
      revenueExternal += revenue;
      if (order.revenue !== null && order.expense !== null) {
        externalProfit += order.revenue - order.expense;
      }
    } else {
      revenueOwn += revenue;
      const km = order.freightKm + order.emptyKm;
      if (!order.beilader && km > 0) {
        kmTotal += km;
        emptyKm += order.emptyKm;
        if (order.revenue !== null) kmRevenue += order.revenue;
      }
      const entry = order.plate ? plateEntry(order.plate) : null;
      if (entry) {
        entry.revenue += revenue;
        if (!order.beilader) {
          entry.km += km;
          entry.freightKm += order.freightKm;
          entry.emptyKm += order.emptyKm;
        }
      }
    }

    if (order.customer) {
      const entry = customers.get(order.customer) ?? { revenue: 0, orders: 0 };
      entry.revenue += revenue;
      entry.orders += 1;
      customers.set(order.customer, entry);
    }

    if (timelineBy && order.date) {
      const key = timelineBy === 'month' ? order.date.slice(0, 7) : order.date.slice(0, 4);
      const bucket = timeline.get(key) ?? { own: 0, external: 0 };
      if (order.external) bucket.external += revenue;
      else bucket.own += revenue;
      timeline.set(key, bucket);
    }
  }

  let fuelCost = 0;
  let missingFuelPrices = 0;
  for (const entry of fuel) {
    // Auch ohne Preis gehört der LKW in die Liste — er ist ja gefahren.
    const plate = plateEntry(entry.plate);
    if (entry.cost === null) {
      missingFuelPrices += 1;
      continue;
    }
    fuelCost += entry.cost;
    if (plate) plate.fuel += entry.cost;
  }

  for (const entry of plates.values()) {
    // € pro km ohne Beilader-Umsatz wäre genauer, doch je LKW zählt, was er
    // insgesamt einfährt; ohne km gibt es keinen Wert.
    entry.revenuePerKm = entry.km > 0 ? entry.revenue / entry.km : null;
  }

  return {
    revenueOwn: round2(revenueOwn),
    revenueExternal: round2(revenueExternal),
    ordersOwn: orders.filter((o) => !o.external).length,
    ordersExternal: orders.filter((o) => o.external).length,
    revenuePerKm: kmTotal > 0 ? kmRevenue / kmTotal : null,
    emptyShare: kmTotal > 0 ? emptyKm / kmTotal : null,
    externalProfit: round2(externalProfit),
    fuelCost: round2(fuelCost),
    missingPrices,
    missingFuelPrices,
    timeline: [...timeline.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, ...value })),
    pricedOrders,
    customers: [...customers.entries()]
      .map(([name, entry]) => ({ name, ...entry }))
      .filter((c) => c.revenue > 0)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10),
    plates: [...plates.values()].sort(
      (a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label),
    ),
  };
}
