import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Header } from '@/components/header';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { OrderPeriodFilter } from '@/components/OrderPeriodFilter';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useAuth } from '@/app/context/AuthContext';
import { showAlert, showConfirm } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { formatAmount } from '@/lib/invoiceTotals';
import { ALL_PERIOD, isDateInPeriod } from '@/lib/orderPeriod';
import {
  type BillableOrder,
  getBillableOrders,
  getInvoiceSummaries,
  getPendingCreditNoteOrders,
  getReceivedCreditNotes,
  type InvoiceSummary,
  type ReceivedCreditNote,
} from '@/app/services/invoiceService';
import { setCompanyCreditNote } from '@/app/services/creditNoteService';

type Tab = 'open' | 'credit' | 'created' | 'received';

/**
 * Rechnungen im Überblick: was noch verrechnet gehört und was schon
 * verrechnet ist. Angelegt und bearbeitet wird eine Rechnung weiterhin im
 * Auftrag (components/InvoiceForm.tsx) — ein Tipp hier öffnet ihn.
 */
export default function InvoicesScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const { isOfflineMode } = useAuth();
  const params = useLocalSearchParams<{ tab?: string }>();

  const [tab, setTab] = useState<Tab>(
    params.tab === 'created' || params.tab === 'credit' || params.tab === 'received'
      ? params.tab
      : 'open'
  );
  const [billable, setBillable] = useState<BillableOrder[]>([]);
  // Gutschrift-Aufträge, deren Gutschrift noch fehlt (creditNoteService).
  const [pendingCredit, setPendingCredit] = useState<BillableOrder[]>([]);
  // Eingetragene Gutschriften — das Gegenstück zu den erstellten Rechnungen.
  const [received, setReceived] = useState<ReceivedCreditNote[]>([]);
  const [isSwitching, setIsSwitching] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Startet mit allen: Ein älterer, noch nicht verrechneter Auftrag darf nicht
  // hinter einem Monatsfilter verschwinden.
  const [period, setPeriod] = useState(ALL_PERIOD);

  // Zu verrechnen zählt das Datum des Auftrags, bei Rechnungen das Rechnungsdatum.
  const visibleBillable = useMemo(
    () => billable.filter((order) => isDateInPeriod(order.date, period)),
    [billable, period]
  );
  const visibleCredit = useMemo(
    () => pendingCredit.filter((order) => isDateInPeriod(order.date, period)),
    [pendingCredit, period]
  );
  const visibleInvoices = useMemo(
    () => invoices.filter((invoice) => isDateInPeriod(invoice.rechnungsdatum, period)),
    [invoices, period]
  );
  const visibleReceived = useMemo(
    () => received.filter((note) => isDateInPeriod(note.datum, period)),
    [received, period]
  );

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [open, credit, created, receivedNotes] = await Promise.all([
        getBillableOrders(),
        getPendingCreditNoteOrders(),
        getInvoiceSummaries(),
        getReceivedCreditNotes(),
      ]);
      setBillable(open);
      setPendingCredit(credit);
      setInvoices(created);
      setReceived(receivedNotes);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  // Bei jedem Öffnen neu: Wer im Auftrag eine Rechnung anlegt und
  // zurückkommt, soll ihn hier nicht mehr unter "zu verrechnen" sehen.
  useFocusEffect(
    useCallback(() => {
      if (!isOfflineMode) load();
    }, [isOfflineMode, load])
  );

  // Nach Kunde gruppiert: Sammelrechnungen gehen an einen Kunden, so sieht
  // der Chef auf einen Blick, was zusammen auf eine Rechnung passt.
  const groupByCompany = useCallback(
    (orders: BillableOrder[]) => {
      const map = new Map<string, BillableOrder[]>();
      for (const order of orders) {
        const key = order.billingCompany || t('common', 'unknown');
        const list = map.get(key);
        if (list) list.push(order);
        else map.set(key, [order]);
      }
      return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    },
    [t]
  );
  const groups = useMemo(() => groupByCompany(visibleBillable), [groupByCompany, visibleBillable]);
  const creditGroups = useMemo(
    () => groupByCompany(visibleCredit),
    [groupByCompany, visibleCredit]
  );

  // Kunde auf Gutschrift umstellen (oder zurück): gilt für alle seine
  // Standorte und seine noch nicht verrechneten Aufträge.
  const switchCompany = (company: string, toCreditNote: boolean) => {
    showConfirm(
      t('creditNote', toCreditNote ? 'markCreditNoteTitle' : 'markInvoiceTitle'),
      t('creditNote', toCreditNote ? 'markCreditNoteMessage' : 'markInvoiceMessage').replace(
        '{company}',
        company
      ),
      async () => {
        setIsSwitching(true);
        try {
          await setCompanyCreditNote(company, toCreditNote);
          await load();
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('creditNote', 'markFailed')
          );
        } finally {
          setIsSwitching(false);
        }
      },
      {
        confirmText: t('creditNote', toCreditNote ? 'markCreditNote' : 'markInvoice'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  // Eine Kundengruppe mit ihren Aufträgen — gleich in "Offen" und
  // "Gutschrift ausstehend", nur der Knopf im Kopf schaltet in die andere
  // Richtung.
  const renderGroup = (company: string, orders: BillableOrder[], toCreditNote: boolean) => (
    <View key={company} style={styles.card}>
      <View style={styles.groupHeader}>
        <Text style={styles.groupTitle}>{company}</Text>
        <Text style={styles.groupCount}>
          {orders.length === 1
            ? t('invoices', 'orderCountOne')
            : `${orders.length} ${t('invoices', 'orderCountMany')}`}
        </Text>
      </View>
      {company !== t('common', 'unknown') && (
        <FluidPressable
          style={[styles.switchButton, isSwitching && styles.disabled]}
          onPress={() => switchCompany(company, toCreditNote)}
          disabled={isSwitching}
        >
          <Text style={styles.switchButtonText}>
            {t('creditNote', toCreditNote ? 'markCreditNote' : 'markInvoice')}
          </Text>
        </FluidPressable>
      )}
      {orders.map((order) => (
        <FluidPressable
          key={order.id}
          style={styles.row}
          onPress={() => openOrder(order.id, order.external)}
        >
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle}>
              Nr. {order.orderNr}
              {order.referenceNumber
                ? ` · ${t('invoices', 'referenceShort')} ${order.referenceNumber}`
                : ''}
              {order.external ? ` · ${t('invoices', 'externalBadge')}` : ''}
            </Text>
            <Text style={styles.rowSub} numberOfLines={1}>
              {order.loadingCompany || '—'} → {order.unloadingCompany || '—'}
            </Text>
          </View>
          <Text style={styles.rowDate}>{order.date ? isoToGerman(order.date) : '—'}</Text>
        </FluidPressable>
      ))}
    </View>
  );

  // from: Die Auftragsseite blendet dann Duplizieren und Löschen aus.
  const openOrder = (id: string, external: boolean) =>
    router.push(
      external
        ? { pathname: '/chef/external-order/[id]', params: { id, from: 'invoices' } }
        : { pathname: '/chef/order/[id]', params: { id, from: 'invoices' } }
    );

  return (
    <View style={styles.container}>
      <Header title={t('invoices', 'headerSubtitle')} back code="CH" />

      <ScrollView
        contentContainerStyle={styles.content}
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
        {/* Rechnungen an uns, und wie die der Hauptkunden aussehen (Nummernzeilen usw.). */}
        <View style={styles.links}>
          <FluidPressable style={styles.templatesLink} onPress={() => router.push('/chef/carrier-invoices')}>
            <Text style={styles.templatesLinkText}>{t('carrierInvoices', 'title')}</Text>
          </FluidPressable>
          <FluidPressable style={styles.templatesLink} onPress={() => router.push('/chef/invoice-templates')}>
            <Text style={styles.templatesLinkText}>{t('invoiceTemplates', 'link')}</Text>
          </FluidPressable>
          {/* Ausgangsrechnungen als Buchungsdatei für BMD (app/chef/bmd-export.tsx). */}
          <FluidPressable style={styles.templatesLink} onPress={() => router.push('/chef/bmd-export')}>
            <Text style={styles.templatesLinkText}>{t('bmdExport', 'link')}</Text>
          </FluidPressable>
        </View>

        {/* Pönale, Terminzuschlag, Material …: Rechnungen, die zu keinem Auftrag gehören. */}
        <FluidPressable style={styles.newFreeButton} onPress={() => router.push('/chef/free-invoice')}>
          <Text style={styles.newFreeButtonText}>{t('freeInvoice', 'newButton')}</Text>
        </FluidPressable>

        <View style={styles.tabs}>
          <FluidPressable
            style={[styles.tab, tab === 'open' && styles.tabActive]}
            onPress={() => setTab('open')}
          >
            <Text style={[styles.tabText, tab === 'open' && styles.tabTextActive]}>
              {t('invoices', 'tabOpen')} ({visibleBillable.length})
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.tab, tab === 'credit' && styles.tabActive]}
            onPress={() => setTab('credit')}
          >
            <Text style={[styles.tabText, tab === 'credit' && styles.tabTextActive]}>
              {t('creditNote', 'tab')} ({visibleCredit.length})
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.tab, tab === 'created' && styles.tabActive]}
            onPress={() => setTab('created')}
          >
            <Text style={[styles.tabText, tab === 'created' && styles.tabTextActive]}>
              {t('invoices', 'tabCreated')} ({visibleInvoices.length})
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.tab, tab === 'received' && styles.tabActive]}
            onPress={() => setTab('received')}
          >
            <Text style={[styles.tabText, tab === 'received' && styles.tabTextActive]}>
              {t('creditNote', 'tabReceived')} ({visibleReceived.length})
            </Text>
          </FluidPressable>
        </View>

        <OrderPeriodFilter period={period} onChange={setPeriod} />

        {isOfflineMode ? (
          <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
        ) : isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadError !== null ? (
          <>
            <Text style={styles.errorText}>{t('invoices', 'loadFailed')}</Text>
            {!!loadError && <Text style={styles.errorDetail}>{loadError}</Text>}
          </>
        ) : tab === 'open' ? (
          groups.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateText}>
                {period === ALL_PERIOD
                  ? t('invoices', 'openEmpty')
                  : t('invoices', 'periodEmpty')}
              </Text>
            </View>
          ) : (
            <>
              <Text style={styles.hint}>{t('invoices', 'openHint')}</Text>
              {groups.map(([company, orders]) => renderGroup(company, orders, true))}
            </>
          )
        ) : tab === 'credit' ? (
          creditGroups.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateText}>
                {period === ALL_PERIOD ? t('creditNote', 'tabEmpty') : t('invoices', 'periodEmpty')}
              </Text>
            </View>
          ) : (
            <>
              <Text style={styles.hint}>{t('creditNote', 'tabHint')}</Text>
              {creditGroups.map(([company, orders]) => renderGroup(company, orders, false))}
            </>
          )
        ) : tab === 'received' ? (
          visibleReceived.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateText}>
                {period === ALL_PERIOD
                  ? t('creditNote', 'tabReceivedEmpty')
                  : t('invoices', 'periodEmpty')}
              </Text>
            </View>
          ) : (
            <View style={styles.card}>
              {visibleReceived.map((note, index) => (
                <FluidPressable
                  key={note.id}
                  style={[styles.row, index === 0 && styles.rowFirst]}
                  onPress={() => openOrder(note.order.id, note.order.external)}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle}>
                      {t('creditNote', 'title')} {note.nummer || '—'}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {note.company || '—'} · Nr. {note.orderNr || '—'}
                      {note.order.external ? ` · ${t('invoices', 'externalBadge')}` : ''}
                    </Text>
                  </View>
                  <View style={styles.rowRight}>
                    <Text style={styles.amount}>
                      {note.amount !== null ? `€ ${formatAmount(note.amount)}` : '—'}
                    </Text>
                    <Text style={styles.rowDate}>{isoToGerman(note.datum)}</Text>
                  </View>
                </FluidPressable>
              ))}
            </View>
          )
        ) : visibleInvoices.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>
              {period === ALL_PERIOD
                ? t('invoices', 'createdEmpty')
                : t('invoices', 'periodEmpty')}
            </Text>
          </View>
        ) : (
          <View style={styles.card}>
            {visibleInvoices.map((invoice, index) => (
              <FluidPressable
                key={invoice.id}
                style={[styles.row, index === 0 && styles.rowFirst]}
                disabled={!invoice.firstOrder && !invoice.ohneAuftrag}
                onPress={() =>
                  invoice.ohneAuftrag
                    ? router.push({ pathname: '/chef/free-invoice', params: { id: invoice.id } })
                    : invoice.firstOrder &&
                      openOrder(invoice.firstOrder.id, invoice.firstOrder.external)
                }
              >
                <View style={styles.rowMain}>
                  <Text style={styles.rowTitle}>
                    {invoice.belegnummer
                      ? `${t('invoices', 'numberPrefix')} ${invoice.belegnummer}`
                      : t('invoices', 'noNumber')}
                  </Text>
                  <Text style={styles.rowSub} numberOfLines={1}>
                    {invoice.empfaengerName || '—'} ·{' '}
                    {invoice.ohneAuftrag
                      ? t('freeInvoice', 'badge')
                      : invoice.itemCount === 1
                        ? t('invoices', 'orderCountOne')
                        : `${invoice.itemCount} ${t('invoices', 'orderCountMany')}`}
                  </Text>
                </View>
                <View style={styles.rowRight}>
                  <Text style={styles.amount}>
                    {invoice.total !== null ? `€ ${formatAmount(invoice.total)}` : '—'}
                  </Text>
                  <Text style={styles.rowDate}>
                    {invoice.rechnungsdatum ? isoToGerman(invoice.rechnungsdatum) : '—'}
                  </Text>
                </View>
              </FluidPressable>
            ))}
          </View>
        )}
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
    links: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      columnGap: Spacing.lg,
    },
    templatesLink: {
      paddingVertical: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    templatesLinkText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.tint,
    },
    newFreeButton: {
      ...u.tintedButton,
      minHeight: 44,
      marginBottom: Spacing.md,
    },
    newFreeButtonText: u.tintedButtonText,
    tabs: {
      ...u.segmented,
      flexWrap: 'wrap',
      marginBottom: Spacing.md,
    },
    // Vier Reiter: am Laptop nebeneinander, am Handy zwei mal zwei.
    tab: { ...u.segment, flex: undefined, flexGrow: 1, flexBasis: isDesktop ? '22%' : '45%' },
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
    errorText: {
      ...Typography.subhead,
      color: c.danger,
      textAlign: 'center',
      marginTop: Spacing.lg,
    },
    errorDetail: {
      ...Typography.footnote,
      color: c.textSecondary,
      textAlign: 'center',
      marginTop: Spacing.xs,
    },
    emptyState: {
      ...u.card,
      alignItems: 'center',
      paddingVertical: Spacing.xl,
    },
    emptyStateText: {
      ...Typography.headline,
      color: c.textSecondary,
      textAlign: 'center',
    },
    card: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    groupHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      gap: Spacing.sm,
      marginBottom: Spacing.xxs,
    },
    groupTitle: {
      ...Typography.headline,
      color: c.text,
      flexShrink: 1,
    },
    switchButton: {
      alignSelf: 'flex-start',
      paddingVertical: Spacing.xxs,
      marginBottom: Spacing.xs,
    },
    switchButtonText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
    },
    disabled: u.disabled,
    groupCount: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    rowFirst: {
      borderTopWidth: 0,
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
    rowDate: {
      ...Typography.footnote,
      color: c.textSecondary,
      fontVariant: ['tabular-nums'],
    },
  });
};
