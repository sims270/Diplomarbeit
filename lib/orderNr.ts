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
