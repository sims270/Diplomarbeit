import { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Header } from '@/components/header';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Colors, Spacing, Typography } from '@/constants/theme';
import { translations } from '@/constants/translations';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { dateToIso, dateToTimeString, isoToGerman, timestampToGerman } from '@/lib/dateFormat';
import {
  AUDIT_PAGE_SIZE,
  type AuditAction,
  type AuditArea,
  type AuditEntry,
  type AuditTable,
  getAuditLogPage,
} from '@/app/services/auditLogService';

type FieldKey = keyof typeof translations.de.auditFields;

// Spalten mit Konto- oder Datensatz-ids: Die Werte sagen dem Chef nichts,
// es reicht "Fahrer geändert".
const ID_COLUMN = /(^id$|_id$|^assigned_to$|^created_by$|^confirmed_by$)/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;
// Beim Löschen steht die ganze alte Zeile im Protokoll; gezeigt werden nur
// diese Felder, damit man den Eintrag wiedererkennt.
const DELETE_SUMMARY: string[] = [
  'loading_company',
  'unloading_company',
  'loading_date',
  'client_company',
  'empfaenger_name',
  'end_betrag',
  'preis',
];
const FILTERS: AuditArea[] = ['all', 'orders', 'external_orders', 'invoices'];

/**
 * Änderungsprotokoll für Aufträge und Rechnungen — erreichbar über das
 * ⋮-Menü im Header. Daten: app/services/auditLogService.ts.
 */
export default function AuditLogScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();

  const [area, setArea] = useState<AuditArea>('all');
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadFirstPage = useCallback(async (filter: AuditArea) => {
    try {
      const page = await getAuditLogPage(filter);
      setEntries(page);
      setHasMore(page.length === AUDIT_PAGE_SIZE);
      setLoadFailed(false);
    } catch {
      setEntries([]);
      setHasMore(false);
      setLoadFailed(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      loadFirstPage(area).finally(() => setIsLoading(false));
    }, [area, loadFirstPage])
  );

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await loadFirstPage(area);
    setIsRefreshing(false);
  };

  const loadMore = async () => {
    const last = entries[entries.length - 1];
    if (!last) return;
    setIsLoadingMore(true);
    try {
      const page = await getAuditLogPage(area, last.id);
      setEntries((prev) => [...prev, ...page]);
      setHasMore(page.length === AUDIT_PAGE_SIZE);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const filterLabel: Record<AuditArea, string> = {
    all: t('auditLog', 'filterAll'),
    orders: t('auditLog', 'filterOrders'),
    external_orders: t('auditLog', 'filterExternal'),
    invoices: t('auditLog', 'filterInvoices'),
  };
  const tableLabel: Record<AuditTable, string> = {
    orders: t('auditLog', 'tableOrders'),
    external_orders: t('auditLog', 'tableExternalOrders'),
    invoices: t('auditLog', 'tableInvoices'),
    invoice_items: t('auditLog', 'tableInvoiceItems'),
    credit_notes: t('auditLog', 'tableCreditNotes'),
  };
  const actionLabel: Record<AuditAction, string> = {
    insert: t('auditLog', 'actionInsert'),
    update: t('auditLog', 'actionUpdate'),
    delete: t('auditLog', 'actionDelete'),
  };
  const actionColor: Record<AuditAction, string> = {
    insert: Colors.ui.green,
    update: Colors.ui.blue,
    delete: c.danger,
  };

  const fieldLabel = (column: string) =>
    column in translations.de.auditFields ? t('auditFields', column as FieldKey) : column;

  const statusLabel = (value: string) => {
    switch (value) {
      case 'pending':
        return t('chefDashboard', 'statusOpen');
      case 'assigned':
        return t('driverDashboard', 'statusAssigned');
      case 'in_progress':
        return t('driverDashboard', 'statusInProgress');
      case 'completed':
        return t('driverDashboard', 'statusCompleted');
      case 'cancelled':
        return t('driverDashboard', 'statusCancelled');
      default:
        return value;
    }
  };

  const formatValue = (column: string, value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (column === 'status' && typeof value === 'string') return statusLabel(value);
    if (typeof value === 'boolean') return value ? '✓' : '✗';
    if (typeof value === 'string') {
      if (ISO_DATE.test(value)) return isoToGerman(value);
      if (ISO_TIMESTAMP.test(value)) return timestampToGerman(value);
      return value;
    }
    if (typeof value === 'number') return String(value);
    return JSON.stringify(value);
  };

  const changeLines = (entry: AuditEntry): string[] => {
    const changes = entry.changes ?? {};
    if (entry.action === 'update') {
      return Object.entries(changes).map(([column, pair]) => {
        if (ID_COLUMN.test(column) || !Array.isArray(pair)) {
          return `${fieldLabel(column)} ${t('auditLog', 'changed')}`;
        }
        return `${fieldLabel(column)}: ${formatValue(column, pair[0])} → ${formatValue(column, pair[1])}`;
      });
    }
    if (entry.action === 'delete') {
      return DELETE_SUMMARY.filter((column) => {
        const value = changes[column];
        return value !== null && value !== undefined && value !== '';
      }).map((column) => `${fieldLabel(column)}: ${formatValue(column, changes[column])}`);
    }
    return [];
  };

  const dayOf = (at: string) => isoToGerman(dateToIso(new Date(at)));

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('auditLog', 'headerSubtitle')} code="CH" />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={c.tint} />
        }
      >
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <Text style={styles.sectionTitle}>{t('auditLog', 'title')}</Text>
        <Text style={styles.hint}>{t('auditLog', 'hint')}</Text>

        <View style={styles.tabsContainer}>
          {FILTERS.map((filter) => (
            <FluidPressable
              key={filter}
              style={[styles.tab, area === filter && styles.tabActive]}
              onPress={() => setArea(filter)}
              accessibilityRole="tab"
              accessibilityState={{ selected: area === filter }}
            >
              <Text
                style={[styles.tabText, area === filter && styles.tabTextActive]}
                numberOfLines={1}
              >
                {filterLabel[filter]}
              </Text>
            </FluidPressable>
          ))}
        </View>

        {isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadFailed && entries.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.errorTitle}>{t('auditLog', 'loadFailed')}</Text>
            <FluidPressable style={styles.smallButton} onPress={handleRefresh}>
              <Text style={styles.smallButtonText}>{t('common', 'retry')}</Text>
            </FluidPressable>
          </View>
        ) : entries.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>{t('auditLog', 'empty')}</Text>
            <Text style={styles.emptyStateSubtext}>{t('auditLog', 'emptySub')}</Text>
          </View>
        ) : (
          <>
            {entries.map((entry, index) => {
              const day = dayOf(entry.at);
              const showDay = index === 0 || dayOf(entries[index - 1].at) !== day;
              const lines = changeLines(entry);
              return (
                <View key={entry.id}>
                  {showDay && <Text style={styles.dayHeader}>{day}</Text>}
                  <View style={styles.card}>
                    <View style={styles.cardHeader}>
                      <Text style={styles.cardTitle} numberOfLines={1}>
                        {tableLabel[entry.table] ?? entry.table}
                        {entry.label ? ` ${entry.label}` : ''}
                      </Text>
                      <View style={[styles.badge, { backgroundColor: actionColor[entry.action] }]}>
                        <Text style={styles.badgeText}>{actionLabel[entry.action]}</Text>
                      </View>
                    </View>
                    <Text style={styles.meta}>
                      {dateToTimeString(new Date(entry.at))} ·{' '}
                      {entry.actorName ?? t('auditLog', 'unknownActor')}
                    </Text>
                    {lines.map((line) => (
                      <Text key={line} style={styles.change} numberOfLines={2}>
                        {line}
                      </Text>
                    ))}
                  </View>
                </View>
              );
            })}

            {hasMore && (
              <FluidPressable
                style={[styles.smallButton, styles.loadMore]}
                onPress={loadMore}
                disabled={isLoadingMore}
              >
                {isLoadingMore ? (
                  <ActivityIndicator color={c.tint} />
                ) : (
                  <Text style={styles.smallButtonText}>{t('auditLog', 'loadMore')}</Text>
                )}
              </FluidPressable>
            )}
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
    content: {
      ...u.column,
      paddingBottom: Spacing.xl,
    },
    backButton: u.backButton,
    backButtonText: u.backButtonText,
    sectionTitle: u.sectionTitle,
    hint: {
      ...u.hint,
      marginBottom: Spacing.md,
    },
    tabsContainer: {
      ...u.segmented,
      marginHorizontal: 0,
      marginTop: 0,
      marginBottom: Spacing.md,
    },
    tab: u.segment,
    tabActive: u.segmentActive,
    tabText: u.segmentText,
    tabTextActive: u.segmentTextActive,
    loading: {
      marginTop: Spacing.xl,
    },
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    emptyStateSubtext: u.emptyStateSubtext,
    errorTitle: {
      ...u.emptyStateText,
      color: c.danger,
      marginBottom: Spacing.md,
    },
    dayHeader: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: Spacing.md,
      marginBottom: Spacing.xs,
    },
    card: {
      ...u.card,
      marginBottom: Spacing.sm,
    },
    cardHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    cardTitle: {
      ...Typography.headline,
      color: c.text,
      flexShrink: 1,
    },
    badge: u.badge,
    badgeText: u.badgeText,
    meta: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
      marginBottom: Spacing.xs,
    },
    change: {
      ...Typography.subhead,
      color: c.text,
      marginTop: 2,
    },
    smallButton: u.smallButton,
    smallButtonText: u.smallButtonText,
    loadMore: {
      alignSelf: 'center',
      marginTop: Spacing.md,
    },
  });
};
