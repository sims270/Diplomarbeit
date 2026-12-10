import type { CancelledOrderNumber } from '@/app/services/cancelledOrderService';
import { SecondaryBadge } from '@/components/SecondaryBadge';
import { Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { timestampToGermanDate } from '@/lib/dateFormat';
import { orderNrLabel } from '@/lib/orderNr';
import { type StyleProp, StyleSheet, Text, View, type ViewStyle } from 'react-native';

/**
 * Graue Zeile "Nr. 120 · Storno" in den Auftragslisten des Chefs: Die Nummer
 * gehörte zu einem Auftrag, der gelöscht oder umgewandelt wurde, und wird nie
 * wieder vergeben (20261210150000_order_nr_on_assign.sql). Nur ein Vermerk,
 * damit die Nummernfolge keine unerklärte Lücke hat — nicht antippbar.
 *
 * style: die Kartenform der jeweiligen Liste, damit die Zeile ins Raster passt.
 */
export function CancelledOrderCard({
  item,
  style,
}: {
  item: CancelledOrderNumber;
  style: StyleProp<ViewStyle>;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  let reason: string;
  if (item.reason === 'deleted') {
    reason = t('orderNumber', 'stornoDeleted').replace('{date}', timestampToGermanDate(item.cancelledAt));
  } else {
    reason = t('orderNumber', item.kind === 'own' ? 'stornoToExternal' : 'stornoToOwn');
    if (item.convertedToNr) {
      reason += ` · ${t('orderNumber', 'stornoNewNr').replace('{nr}', item.convertedToNr)}`;
    }
  }

  return (
    <View style={[style, styles.card]}>
      <View style={styles.header}>
        <Text style={styles.nr}>{orderNrLabel(item.orderNr, t)}</Text>
        <SecondaryBadge tone="neutral" label={t('orderNumber', 'storno')} />
      </View>
      {item.loadingCompany || item.unloadingCompany ? (
        <Text style={styles.route} numberOfLines={1}>
          {item.loadingCompany || '—'} → {item.unloadingCompany || '—'}
        </Text>
      ) : null}
      <Text style={styles.reason}>{reason}</Text>
    </View>
  );
}

const createStyles = ({ c }: AppTheme) =>
  StyleSheet.create({
    // Zurückgenommen, damit sie sich klar von echten Aufträgen abhebt.
    card: {
      opacity: 0.7,
      borderLeftColor: c.textSecondary,
    },
    header: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    nr: {
      ...Typography.headline,
      color: c.textSecondary,
      textDecorationLine: 'line-through',
      flexGrow: 1,
    },
    route: {
      ...Typography.callout,
      color: c.textSecondary,
      marginBottom: Spacing.xxs,
    },
    reason: {
      ...Typography.footnote,
      color: c.textSecondary,
      fontWeight: '600',
    },
  });
