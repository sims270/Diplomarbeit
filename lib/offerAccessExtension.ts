import {
  extendAccessTo,
  type ExternalAccess,
  neededExpiresOn,
} from '@/app/services/externalDriverAccessService';
import type { ExternalOrder } from '@/app/services/externalOrderService';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import type { useTranslation } from '@/hooks/use-translation';

type Translate = ReturnType<typeof useTranslation>['t'];

/**
 * Nach dem Zuweisen eines bestehenden Zugangs: Läuft er ab, bevor der Fahrer
 * entladen und die Belege hochgeladen hat, fragt die App, ob er bis eine
 * Woche nach der Entladung verlängert werden soll. Sonst wäre der Fahrer
 * mitten im Auftrag ausgesperrt. Gilt der Zugang lang genug, passiert nichts.
 *
 * Aufgerufen in app/chef/order/index.tsx, app/chef/external-order/new.tsx
 * und components/ExternalAccessPanel.tsx.
 */
export function offerAccessExtension(
  access: ExternalAccess | undefined,
  order: Pick<ExternalOrder, 'unloadingDate' | 'unloadingDateUntil'>,
  t: Translate,
  onExtended?: () => void
): void {
  if (!access) return;
  const needed = neededExpiresOn(access, order.unloadingDate, order.unloadingDateUntil);
  if (!needed) return;

  const unloading = order.unloadingDateUntil || order.unloadingDate;
  showConfirm(
    t('externalAccess', 'extendForOrderTitle'),
    t('externalAccess', 'extendForOrderMessage')
      .replace('{label}', access.label)
      .replace('{expiresOn}', isoToGerman(access.expiresOn))
      .replace('{unloading}', isoToGerman(unloading))
      .replace('{needed}', isoToGerman(needed)),
    async () => {
      try {
        await extendAccessTo(access.userId, needed);
        showToast(t('externalAccess', 'extendForOrderDone').replace('{date}', isoToGerman(needed)));
        onExtended?.();
      } catch {
        showAlert(t('common', 'error'), t('externalAccess', 'actionFailed'));
      }
    },
    {
      confirmText: t('externalAccess', 'extendForOrderButton'),
      cancelText: t('externalAccess', 'extendForOrderSkip'),
    }
  );
}
