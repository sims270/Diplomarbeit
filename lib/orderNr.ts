import type { useTranslation } from '@/hooks/use-translation';

type Translate = ReturnType<typeof useTranslation>['t'];

/**
 * "Nr. 120" — oder "Ohne Nr.", solange ein Auftrag noch keine Nummer hat.
 * Die bekommt er erst beim Zuweisen (20261210150000_order_nr_on_assign.sql).
 *
 * inline: klein geschrieben, für die Mitte eines Satzes
 * ("Auftrag ohne Nr. wird gelöscht").
 */
export function orderNrLabel(orderNr: string, t: Translate, inline = false): string {
  const nr = orderNr.trim();
  if (nr) return `${t('orderNumber', 'prefix')} ${nr}`;
  return t('orderNumber', inline ? 'noneInline' : 'none');
}

/** Satzanfang: "Nr. 120" bzw. "Dieser Auftrag" ("… wird als erledigt markiert"). */
export function orderSubject(orderNr: string, t: Translate): string {
  return orderNr.trim() ? orderNrLabel(orderNr, t) : t('orderNumber', 'thisOrder');
}

/**
 * Sortierung der Auftragslisten des Chefs: höchste Nummer oben. Aufträge
 * "Ohne Nr." (noch nicht zugewiesen) stehen gesammelt ganz oben, untereinander
 * die zuletzt angelegten zuerst. Gibt es dieselbe Nummer als eigenen und als
 * Fremdauftrag (die beiden zählen getrennt), steht der eigene zuerst.
 */
export function compareByOrderNrDesc<T extends { orderNr: string; createdAt: string }>(
  isExternal: (item: T) => boolean = () => false
): (a: T, b: T) => number {
  return (a, b) => {
    const nrA = a.orderNr.trim();
    const nrB = b.orderNr.trim();
    if (!nrA !== !nrB) return nrA ? 1 : -1;
    if (!nrA) return b.createdAt.localeCompare(a.createdAt);
    const byNr = compareOrderNr(nrB, nrA);
    if (byNr !== 0) return byNr;
    const extA = isExternal(a);
    if (extA !== isExternal(b)) return extA ? 1 : -1;
    return b.createdAt.localeCompare(a.createdAt);
  };
}

/**
 * Vergleicht zwei Transportnummern aufsteigend. Ab 2027 zählen die Nummern
 * je Jahr ab 1 und tragen das Jahr ("3/2027",
 * 20261217100000_order_nr_per_year.sql). Ein reiner Textvergleich stellte
 * "3/2027" vor "250" aus 2026. Deshalb erst nach Jahr, dann nach Nummer;
 * Nummern ohne Jahr stammen aus der Zeit davor.
 */
export function compareOrderNr(a: string, b: string): number {
  const [nrA, yearA] = splitOrderNr(a);
  const [nrB, yearB] = splitOrderNr(b);
  return yearA - yearB || nrA.localeCompare(nrB, undefined, { numeric: true });
}

function splitOrderNr(orderNr: string): [string, number] {
  const match = /^(.*)\/(\d{4})$/.exec(orderNr.trim());
  return match ? [match[1], Number(match[2])] : [orderNr.trim(), 0];
}

/**
 * Jahr eines Auftrags für den Jahresordner der PDFs: aus der Nummer
 * ("3/2027"), sonst aus dem Ladedatum, sonst dem Entladedatum, sonst das
 * laufende Jahr.
 */
export function orderYear(order: {
  orderNr: string;
  loadingDate?: string | null;
  unloadingDate?: string | null;
}): number {
  const [, fromNr] = splitOrderNr(order.orderNr);
  if (fromNr) return fromNr;
  const date = order.loadingDate || order.unloadingDate || '';
  const fromDate = /^(\d{4})-/.exec(date);
  return fromDate ? Number(fromDate[1]) : new Date().getFullYear();
}
