import {
  extendAccessTo,
  type ExternalAccess,
  neededExpiresOn,
} from '@/app/services/externalDriverAccessService';
import type { ExternalOrder } from '@/app/services/externalOrderService';
import type { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';

type Translate = ReturnType<typeof useTranslation>['t'];

/**
 * Nach dem Zuweisen: Gilt der Zugang der Firma nicht lange genug für diesen
 * Auftrag, wird er ohne Rückfrage verlängert (DEFAULT_ACCESS_DAYS nach der
 * Entladung). Eine Firma hat einen gemeinsamen Zugang für alle Aufträge, die
 * Frage käme sonst bei fast jedem.
 *
 * Wirft nie: Der Auftrag ist schon zugewiesen. Scheitert nur das Verlängern,
 * erfährt es der Chef und kann es beim Zugang nachholen.
 *
 * Aufgerufen in app/chef/order/index.tsx, app/chef/external-order/new.tsx,
 * app/chef/external-order/[id].tsx und components/ExternalAccessPanel.tsx.
 */
export async function extendAccessForOrder(
  access: ExternalAccess | undefined,
  order: Pick<ExternalOrder, 'unloadingDate' | 'unloadingDateUntil'>,
  t: Translate
): Promise<void> {
  if (!access) return;
  const needed = neededExpiresOn(access, order.unloadingDate, order.unloadingDateUntil);
  if (!needed) return;

  try {
    await extendAccessTo(access.userId, needed);
  } catch {
    showAlert(t('common', 'error'), t('externalAccess', 'extendForOrderFailed'));
  }
}
