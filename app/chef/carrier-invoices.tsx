import { useAuth } from '@/app/context/AuthContext';
import {
  type BossCarrierOrder,
  type CarrierInvoice,
  carrierInvoiceErrorText,
  type CarrierInvoiceOverview,
  type CarrierInvoiceStatus,
  type CarrierOrder,
  getCarrierInvoiceFileUrl,
  getCarrierInvoiceOverview,
  setCarrierInvoiceNotNeeded,
  setCarrierInvoiceStatus,
  sumAgreed,
} from '@/app/services/carrierInvoiceService';
import { CarrierInvoiceForm } from '@/components/CarrierInvoiceForm';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { OrderPeriodFilter } from '@/components/OrderPeriodFilter';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { dateToIso, isoToGerman, timestampToGermanDate } from '@/lib/dateFormat';
import { openDownloadUrl } from '@/lib/download';
import { formatAmount } from '@/lib/invoiceTotals';
import { ALL_PERIOD, isDateInPeriod } from '@/lib/orderPeriod';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

type Tab = 'missing' | CarrierInvoiceStatus;

const EMPTY: CarrierInvoiceOverview = { invoices: [], missing: [], notNeeded: [] };

/**
 * Rechnungen der fremden Frächter an uns: welche fehlen, welche zu prüfen,
 * freigegeben oder bezahlt sind. Hochgeladen werden sie vom Frächter
 * (app/external/invoices.tsx); kommt eine per E-Mail, lädt sie der Chef hier
 * selbst hoch. Den Betrag vergleicht er im PDF mit der vereinbarten Summe. Die Rechnungen an Kunden stehen in app/chef/invoices.tsx.
 */
export default function CarrierInvoicesScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const { isOfflineMode } = useAuth();

  // Zu prüfen zuerst: Das ist es, worauf der Frächter wartet.
  const [tab, setTab] = useState<Tab>('submitted');
  const [period, setPeriod] = useState(ALL_PERIOD);
  const [data, setData] = useState<CarrierInvoiceOverview>(EMPTY);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  // Frächter, dessen Eingabeformular gerade offen ist.
  const [entryFor, setEntryFor] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);
  const [showNotNeeded, setShowNotNeeded] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await getCarrierInvoiceOverview());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!isOfflineMode) load();
    }, [isOfflineMode, load])
  );

  const missing = data.missing.filter((order) =>
    isDateInPeriod(order.unloadingDate || order.loadingDate, period)
  );
  // Es zählt der Tag des Hochladens, das Rechnungsdatum steht nur im PDF.
  const invoices = data.invoices.filter((invoice) =>
    isDateInPeriod(dateToIso(new Date(invoice.uploadedAt)), period)
  );

  const groups = new Map<string, BossCarrierOrder[]>();
  for (const order of missing) {
    groups.set(order.carrier, [...(groups.get(order.carrier) ?? []), order]);
  }
  const sortedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'missing', label: t('carrierInvoices', 'tabMissing'), count: missing.length },
    ...(
      [
        ['submitted', 'tabSubmitted'],
        ['approved', 'tabApproved'],
        ['paid', 'tabPaid'],
        ['rejected', 'tabRejected'],
      ] as const
    ).map(([key, label]) => ({
      key,
      label: t('carrierInvoices', label),
      count: invoices.filter((invoice) => invoice.status === key).length,
    })),
  ];

  const run = async (action: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await action();
      await load();
    } catch (error) {
      showAlert(t('common', 'error'), carrierInvoiceErrorText(error, t));
      // Vielleicht hat ein anderer Chef inzwischen etwas geändert.
      load();
    } finally {
      setIsBusy(false);
    }
  };

  const changeStatus = (invoice: CarrierInvoice, status: CarrierInvoiceStatus) =>
    run(() => setCarrierInvoiceStatus(invoice.id, status));

  const reject = async () => {
    if (!rejecting) return;
    if (!rejecting.reason.trim()) {
      showAlert(t('common', 'error'), t('carrierInvoices', 'errorReasonMissing'));
      return;
    }
    await run(async () => {
      await setCarrierInvoiceStatus(rejecting.id, 'rejected', rejecting.reason);
      setRejecting(null);
    });
  };

  const openFile = async (invoice: CarrierInvoice) => {
    try {
      await openDownloadUrl(await getCarrierInvoiceFileUrl(invoice));
    } catch {
      showAlert(t('common', 'error'), t('orderDocuments', 'downloadFailed'));
    }
  };

  const markNotNeeded = (orders: CarrierOrder[]) =>
    showConfirm(
      t('carrierInvoices', 'notNeededTitle'),
      t('carrierInvoices', 'notNeededMessage').replace(
        '{orders}',
        orders.map((order) => order.orderNr).join(', ')
      ),
      () =>
        run(() =>
          setCarrierInvoiceNotNeeded(
            orders.map((order) => order.id),
            true
          )
        ),
      { confirmText: t('carrierInvoices', 'notNeeded'), cancelText: t('common', 'cancel') }
    );

  const openOrder = (id: string) =>
    router.push({ pathname: '/chef/external-order/[id]', params: { id, from: 'invoices' } });

  const renderOrder = (order: CarrierOrder, action?: { label: string; onPress: () => void }) => (
    <View key={order.id} style={styles.row}>
      <FluidPressable style={styles.rowMain} onPress={() => openOrder(order.id)}>
        <Text style={styles.rowTitle}>
          Nr. {order.orderNr}
          {order.unloadingDate ? ` · ${isoToGerman(order.unloadingDate)}` : ''}
        </Text>
        <Text style={styles.rowSub} numberOfLines={1}>
          {order.loadingCompany || '—'} → {order.unloadingCompany || '—'}
        </Text>
        {!order.hasDocuments && (
          <Text style={styles.warning}>{t('carrierInvoices', 'cmrMissing')}</Text>
        )}
      </FluidPressable>
      <View style={styles.rowRight}>
        <Text style={styles.amount}>
          {order.agreed !== null ? `€ ${formatAmount(order.agreed)}` : '—'}
        </Text>
        {action && (
          <FluidPressable
            style={[styles.textButton, isBusy && styles.disabled]}
            onPress={action.onPress}
            disabled={isBusy}
          >
            <Text style={styles.textButtonText}>{action.label}</Text>
          </FluidPressable>
        )}
      </View>
    </View>
  );

  const renderGroup = (carrier: string, orders: BossCarrierOrder[]) => {
    const isOpen = entryFor === carrier;
    return (
      <View key={carrier} style={styles.card}>
        <Text style={styles.cardTitle}>{carrier || t('carrierInvoices', 'noCarrier')}</Text>
        <View style={styles.actions}>
          <FluidPressable
            style={styles.textButton}
            onPress={() => setEntryFor(isOpen ? null : carrier)}
          >
            <Text style={styles.textButtonText}>
              {isOpen ? t('common', 'cancel') : t('carrierInvoices', 'enterInvoice')}
            </Text>
          </FluidPressable>
          {!isOpen && orders.length > 1 && (
            <FluidPressable
              style={[styles.textButton, isBusy && styles.disabled]}
              onPress={() => markNotNeeded(orders)}
              disabled={isBusy}
            >
              <Text style={styles.textButtonText}>{t('carrierInvoices', 'notNeededAll')}</Text>
            </FluidPressable>
          )}
        </View>
        {isOpen ? (
          <CarrierInvoiceForm
            orders={orders}
            uploader="boss"
            onSaved={() => {
              setEntryFor(null);
              load();
            }}
          />
        ) : (
          orders.map((order) =>
            renderOrder(order, {
              label: t('carrierInvoices', 'notNeeded'),
              onPress: () => markNotNeeded([order]),
            })
          )
        )}
      </View>
    );
  };

  const renderButton = (label: string, onPress: () => void, primary = false) => (
    <FluidPressable
      style={[primary ? styles.primaryButton : styles.secondaryButton, isBusy && styles.disabled]}
      onPress={onPress}
      disabled={isBusy}
    >
      <Text style={primary ? styles.primaryButtonText : styles.secondaryButtonText}>{label}</Text>
    </FluidPressable>
  );

  const renderInvoice = (invoice: CarrierInvoice) => {
    const agreed = sumAgreed(invoice.orders);
    const isRejecting = rejecting?.id === invoice.id;
    return (
      <View key={invoice.id} style={styles.card}>
        <Text style={styles.cardTitle}>{invoice.carrier || t('carrierInvoices', 'noCarrier')}</Text>
        <Text style={styles.rowSub}>
          {t('carrierInvoices', 'uploadedOn')} {timestampToGermanDate(invoice.uploadedAt)}
          {invoice.paidAt
            ? ` · ${t('carrierInvoices', 'paidOn')} ${timestampToGermanDate(invoice.paidAt)}`
            : ''}
        </Text>

        <View style={styles.agreedRow}>
          <Text style={styles.rowSub}>{t('carrierInvoices', 'agreedSum')}</Text>
          <Text style={styles.amount}>
            {agreed !== null ? `€ ${formatAmount(agreed)}` : t('carrierInvoices', 'agreedUnknown')}
          </Text>
        </View>
        {invoice.status === 'submitted' && (
          <Text style={styles.hint}>{t('carrierInvoices', 'approveHint')}</Text>
        )}

        {invoice.status === 'rejected' && (
          <Text style={styles.warning}>
            {t('carrierInvoices', 'rejectedBecause')} {invoice.rejectionReason}
          </Text>
        )}

        {invoice.orders.map((order) => renderOrder(order))}

        {isRejecting ? (
          <>
            <TextInput
              style={styles.input}
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              placeholder={t('carrierInvoices', 'reasonPlaceholder')}
              value={rejecting.reason}
              onChangeText={(reason) => setRejecting({ id: invoice.id, reason })}
              autoFocus
            />
            <Text style={styles.hint}>{t('carrierInvoices', 'rejectHint')}</Text>
            <View style={styles.buttons}>
              {renderButton(t('common', 'cancel'), () => setRejecting(null))}
              {renderButton(t('carrierInvoices', 'reject'), reject, true)}
            </View>
          </>
        ) : (
          <View style={styles.buttons}>
            {renderButton(t('carrierInvoices', 'openFile'), () => openFile(invoice))}
            {invoice.status === 'submitted' && (
              <>
                {renderButton(t('carrierInvoices', 'reject'), () =>
                  setRejecting({ id: invoice.id, reason: '' })
                )}
                {renderButton(
                  t('carrierInvoices', 'approve'),
                  () => changeStatus(invoice, 'approved'),
                  true
                )}
              </>
            )}
            {invoice.status === 'approved' && (
              <>
                {renderButton(t('carrierInvoices', 'undoApprove'), () =>
                  changeStatus(invoice, 'submitted')
                )}
                {renderButton(
                  t('carrierInvoices', 'markPaid'),
                  () => changeStatus(invoice, 'paid'),
                  true
                )}
              </>
            )}
            {invoice.status === 'paid' &&
              renderButton(t('carrierInvoices', 'undoPaid'), () =>
                changeStatus(invoice, 'approved')
              )}
          </View>
        )}
      </View>
    );
  };

  const renderContent = () => {
    if (isOfflineMode) {
      return <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>;
    }
    if (isLoading) return <ActivityIndicator style={styles.loading} color={c.tint} />;
    if (loadFailed) {
      return <Text style={styles.errorText}>{t('carrierInvoices', 'loadFailed')}</Text>;
    }

    const empty = (
      <View style={styles.emptyState}>
        <Text style={styles.emptyStateText}>
          {t('carrierInvoices', tab === 'missing' ? 'emptyMissing' : 'emptyInvoices')}
        </Text>
      </View>
    );

    if (tab !== 'missing') {
      const visible = invoices.filter((invoice) => invoice.status === tab);
      return visible.length === 0 ? empty : visible.map(renderInvoice);
    }

    return (
      <>
        {sortedGroups.length === 0 ? (
          empty
        ) : (
          <>
            <Text style={styles.hint}>{t('carrierInvoices', 'missingHint')}</Text>
            {sortedGroups.map(([carrier, orders]) => renderGroup(carrier, orders))}
          </>
        )}
        {data.notNeeded.length > 0 && (
          <>
            <FluidPressable
              style={styles.textButton}
              onPress={() => setShowNotNeeded(!showNotNeeded)}
            >
              <Text style={styles.textButtonText}>
                {t('carrierInvoices', showNotNeeded ? 'hideNotNeeded' : 'showNotNeeded')} (
                {data.notNeeded.length})
              </Text>
            </FluidPressable>
            {showNotNeeded && (
              <View style={styles.card}>
                {data.notNeeded.map((order) =>
                  renderOrder(order, {
                    label: t('carrierInvoices', 'undoNotNeeded'),
                    onPress: () => run(() => setCarrierInvoiceNotNeeded([order.id], false)),
                  })
                )}
              </View>
            )}
          </>
        )}
      </>
    );
  };

  return (
    <View style={styles.container}>
      <Header title={t('carrierInvoices', 'title')} back code="CH" />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              setIsRefreshing(true);
              load();
            }}
          />
        }
      >
        <View style={styles.tabs}>
          {tabs.map(({ key, label, count }) => (
            <FluidPressable
              key={key}
              style={[styles.tab, tab === key && styles.tabActive]}
              onPress={() => setTab(key)}
            >
              <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>
                {label} ({count})
              </Text>
            </FluidPressable>
          ))}
        </View>
        <OrderPeriodFilter period={period} onChange={setPeriod} />
        {renderContent()}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, isDesktop } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: u.column,
    tabs: {
      ...u.segmented,
      flexWrap: 'wrap',
      marginBottom: Spacing.md,
    },
    // Fünf Reiter: am Laptop nebeneinander, am Handy zwei je Zeile.
    tab: { ...u.segment, flex: undefined, flexGrow: 1, flexBasis: isDesktop ? '18%' : '45%' },
    tabActive: u.segmentActive,
    tabText: { ...u.segmentText, textAlign: 'center' },
    tabTextActive: u.segmentTextActive,
    hint: {
      ...u.hint,
      marginBottom: Spacing.md,
    },
    loading: {
      marginTop: Spacing.xl,
    },
    errorText: u.errorText,
    emptyState: u.emptyState,
    emptyStateText: {
      ...Typography.headline,
      color: c.textSecondary,
      textAlign: 'center',
    },
    card: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    cardTitle: {
      ...Typography.headline,
      color: c.text,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: Spacing.lg,
    },
    textButton: {
      paddingVertical: Spacing.xs,
      alignSelf: 'flex-start',
    },
    textButtonText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    rowMain: {
      flex: 1,
      minWidth: 0,
    },
    rowTitle: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
    },
    rowSub: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: 2,
    },
    rowRight: {
      alignItems: 'flex-end',
    },
    amount: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
      fontVariant: ['tabular-nums'],
    },
    agreedRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      gap: Spacing.sm,
      paddingVertical: Spacing.sm,
    },
    warning: {
      ...Typography.footnote,
      color: c.danger,
    },
    input: {
      ...u.input,
      marginTop: Spacing.sm,
    },
    buttons: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
      marginTop: Spacing.sm,
    },
    primaryButton: {
      ...u.primaryButton,
      flexGrow: 1,
    },
    primaryButtonText: u.primaryButtonText,
    secondaryButton: {
      ...u.secondaryButton,
      flexGrow: 1,
    },
    secondaryButtonText: u.secondaryButtonText,
    disabled: u.disabled,
  });
};
