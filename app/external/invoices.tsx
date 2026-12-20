import {
  type CarrierInvoiceStatus,
  type CarrierOrder,
  getMyCarrierInvoices,
  getMyOpenCarrierOrders,
  type MyCarrierInvoice,
} from '@/app/services/carrierInvoiceService';
import { CarrierInvoiceForm } from '@/components/CarrierInvoiceForm';
import { Header } from '@/components/header';
import { Colors, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { timestampToGermanDate } from '@/lib/dateFormat';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

/**
 * Rechnungen des fremden Frächters: oben eine neue hochladen (einzeln oder
 * Sammelrechnung), darunter seine bisherigen mit ihrem Stand. Vom Auftrag aus
 * geöffnet (orderId), ist dieser schon angehakt.
 */
export default function ExternalInvoicesScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const { orderId } = useLocalSearchParams<{ orderId?: string }>();
  const [orders, setOrders] = useState<CarrierOrder[] | null>(null);
  const [invoices, setInvoices] = useState<MyCarrierInvoice[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const [open, mine] = await Promise.all([getMyOpenCarrierOrders(), getMyCarrierInvoices()]);
      setOrders(open);
      setInvoices(mine);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // Geprüft oder freigegeben ist für den Frächter dasselbe: noch nicht bezahlt.
  // Die Zwischenschritte sind intern und würden ihn nur verwirren.
  const statusText: Record<CarrierInvoiceStatus, string> = {
    submitted: t('carrierInvoices', 'statusUnpaid'),
    approved: t('carrierInvoices', 'statusUnpaid'),
    rejected: t('carrierInvoices', 'statusRejected'),
    paid: t('carrierInvoices', 'statusPaid'),
  };

  const statusColor: Record<CarrierInvoiceStatus, string> = {
    submitted: Colors.ui.orange,
    approved: Colors.ui.orange,
    rejected: c.danger,
    paid: Colors.ui.green,
  };

  return (
    <View style={styles.container}>
      <Header title={t('carrierInvoices', 'myTitle')} back />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {loadFailed ? (
          <Text style={styles.errorText}>{t('carrierInvoices', 'loadFailed')}</Text>
        ) : orders === null ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : (
          <>
            <Text style={styles.sectionTitle}>{t('carrierInvoices', 'newTitle')}</Text>
            <View style={styles.card}>
              {orders.length === 0 ? (
                <Text style={styles.empty}>{t('carrierInvoices', 'noOpenOrders')}</Text>
              ) : (
                <CarrierInvoiceForm
                  orders={orders}
                  initialOrderIds={orderId ? [orderId] : []}
                  uploader="carrier"
                  onSaved={load}
                />
              )}
            </View>

            <Text style={styles.sectionTitle}>{t('carrierInvoices', 'myInvoices')}</Text>
            <View style={styles.card}>
              {invoices.length === 0 ? (
                <Text style={styles.empty}>{t('carrierInvoices', 'noInvoices')}</Text>
              ) : (
                invoices.map((invoice, index) => (
                  <View key={invoice.id} style={[styles.row, index === 0 && styles.rowFirst]}>
                    <View style={styles.rowHead}>
                      <Text style={styles.rowTitle}>Nr. {invoice.orderNrs.join(', ')}</Text>
                      <View
                        style={[styles.badge, { backgroundColor: statusColor[invoice.status] }]}
                      >
                        <Text style={styles.badgeText}>{statusText[invoice.status]}</Text>
                      </View>
                    </View>
                    <Text style={styles.rowSub}>
                      {t('carrierInvoices', 'uploadedOn')}{' '}
                      {timestampToGermanDate(invoice.uploadedAt)}
                    </Text>
                    {invoice.status === 'rejected' && (
                      <Text style={styles.reason}>
                        {t('carrierInvoices', 'rejectedBecause')} {invoice.rejectionReason}{' '}
                        {t('carrierInvoices', 'rejectedResend')}
                      </Text>
                    )}
                  </View>
                ))
              )}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: u.column,
    sectionTitle: {
      ...Typography.title2,
      color: c.text,
      marginTop: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    loading: {
      marginTop: Spacing.xl,
    },
    errorText: u.errorText,
    card: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    empty: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    row: {
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    rowFirst: {
      borderTopWidth: 0,
    },
    rowHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    rowTitle: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
      flexShrink: 1,
    },
    rowSub: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: 2,
    },
    reason: {
      ...Typography.footnote,
      color: c.danger,
      marginTop: Spacing.xxs,
    },
    badge: u.badge,
    badgeText: u.badgeText,
  });
};
