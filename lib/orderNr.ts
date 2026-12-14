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
    const byNr = nrB.localeCompare(nrA, undefined, { numeric: true });
    if (byNr !== 0) return byNr;
    const extA = isExternal(a);
    if (extA !== isExternal(b)) return extA ? 1 : -1;
    return b.createdAt.localeCompare(a.createdAt);
  };
}
