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
import { useFocusEffect } from 'expo-router';
import { Header } from '@/components/header';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useAuth } from '@/app/context/AuthContext';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { describeSavedFile } from '@/lib/folderSave';
import { formatAmount } from '@/lib/invoiceTotals';
import {
  BmdError,
  type BmdOverview,
  type BmdPlateAccount,
  decideExport,
  downloadBmdFile,
  getBmdOverview,
  saveAccounts,
  saveStartDatum,
  undoExport,
} from '@/app/services/bmdExportService';

/**
 * BMD-Export der Ausgangsrechnungen (app/services/bmdExportService.ts).
 *
 * Ablauf: Datei herunterladen, in BMD einspielen, hier bestätigen. Solange
 * eine Datei ohne Antwort ist, steht die Frage oben und es gibt keine neue
 * Datei — so weiß niemand von zwei Dateien, welche gilt.
 */
export default function BmdExportScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();

  const [overview, setOverview] = useState<BmdOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startDatum, setStartDatum] = useState('');
  const [accounts, setAccounts] = useState<BmdPlateAccount[]>([]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const loaded = await getBmdOverview();
      setOverview(loaded);
      setStartDatum(loaded.startDatum);
      setAccounts(loaded.accounts);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '');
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

  const errorText = (error: unknown) =>
    error instanceof BmdError && error.code
      ? t('bmdExport', `error_${error.code}`)
      : error instanceof Error
        ? error.message
        : t('common', 'error');

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      showAlert(t('common', 'error'), errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const decide = (exportId: string, imported: boolean) =>
    run(async () => {
      await decideExport(exportId, imported);
      await load();
    });

  const handleDownload = () => {
    if (!overview) return;
    run(async () => {
      const { saved, exportId } = await downloadBmdFile(overview.result);
      showToast(describeSavedFile(saved, t('savedFile', 'savedToFolder'), t('savedFile', 'downloaded')));
      await load();
      // Gleich fragen — bei "Später" steht die Frage oben, bis sie beantwortet ist.
      showConfirm(
        t('bmdExport', 'askImportedTitle'),
        t('bmdExport', 'askImportedMessage'),
        () => decide(exportId, true),
        {
          confirmText: t('bmdExport', 'askImportedYes'),
          cancelText: t('bmdExport', 'askImportedLater'),
        }
      );
    });
  };

  const confirmNotImported = (exportId: string) =>
    showConfirm(
      t('bmdExport', 'pendingNoTitle'),
      t('bmdExport', 'pendingNoMessage'),
      () => decide(exportId, false),
      { confirmText: t('bmdExport', 'pendingNo'), cancelText: t('common', 'cancel') }
    );

  const confirmUndo = (exportId: string, count: number) =>
    showConfirm(
      t('bmdExport', 'undoTitle'),
      t('bmdExport', 'undoMessage').replace('{count}', String(count)),
      () =>
        run(async () => {
          await undoExport(exportId);
          await load();
        }),
      { confirmText: t('bmdExport', 'undo'), cancelText: t('common', 'cancel'), destructive: true }
    );

  const handleSaveStart = () =>
    run(async () => {
      await saveStartDatum(startDatum);
      showToast(t('bmdExport', 'saved'));
      await load();
    });

  const handleSaveAccounts = () =>
    run(async () => {
      await saveAccounts(accounts);
      showToast(t('bmdExport', 'saved'));
      await load();
    });

  const setAccount = (key: string, field: 'inland' | 'eu') => (value: string) =>
    setAccounts((prev) => prev.map((a) => (a.key === key ? { ...a, [field]: value } : a)));

  const germanDateTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return `${date.toLocaleDateString('de-AT')} ${date.toLocaleTimeString('de-AT', {
      hour: '2-digit',
      minute: '2-digit',
    })}`;
  };

  const pending = overview?.pending ?? null;
  const included = overview?.result.included ?? [];
  const skipped = overview?.result.skipped ?? [];

  return (
    <View style={styles.container}>
      <Header title={t('bmdExport', 'title')} back code="CH" />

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
        <Text style={styles.hint}>{t('bmdExport', 'hint')}</Text>

        {isOfflineMode ? (
          <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
        ) : isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadError !== null || !overview ? (
          <>
            <Text style={styles.errorText}>{t('bmdExport', 'loadFailed')}</Text>
            {!!loadError && <Text style={styles.errorDetail}>{loadError}</Text>}
          </>
        ) : (
          <>
            {pending && (
              <View style={[styles.card, styles.pendingCard]}>
                <Text style={styles.cardTitle}>{t('bmdExport', 'pendingTitle')}</Text>
                <Text style={styles.text}>
                  {t('bmdExport', 'pendingText')
                    .replace('{date}', germanDateTime(pending.createdAt))
                    .replace('{count}', String(pending.invoiceCount))}
                </Text>
                <View style={styles.buttonRow}>
                  <FluidPressable
                    style={[styles.primaryButton, busy && styles.disabled]}
                    onPress={() => decide(pending.id, true)}
                    disabled={busy}
                  >
                    <Text style={styles.primaryButtonText}>{t('bmdExport', 'pendingYes')}</Text>
                  </FluidPressable>
                  <FluidPressable
                    style={[styles.secondaryButton, busy && styles.disabled]}
                    onPress={() => confirmNotImported(pending.id)}
                    disabled={busy}
                  >
                    <Text style={styles.secondaryButtonText}>{t('bmdExport', 'pendingNo')}</Text>
                  </FluidPressable>
                </View>
              </View>
            )}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>{t('bmdExport', 'readyTitle')}</Text>
              <Text style={styles.text}>
                {included.length === 0
                  ? t('bmdExport', 'readyEmpty')
                  : t('bmdExport', 'readyCount').replace('{count}', String(included.length))}
              </Text>
              {included.map(({ invoice }) => (
                <View key={invoice.id} style={styles.row}>
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle}>
                      {t('invoices', 'numberPrefix')} {invoice.belegnummer}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {invoice.empfaengerName || '—'} · {isoToGerman(invoice.rechnungsdatum)}
                    </Text>
                  </View>
                  <Text style={styles.amount}>
                    {invoice.end !== null ? `€ ${formatAmount(invoice.end)}` : '—'}
                  </Text>
                </View>
              ))}
              {pending && included.length > 0 && (
                <Text style={styles.warning}>{t('bmdExport', 'pendingBlocks')}</Text>
              )}
              <FluidPressable
                style={[
                  styles.primaryButton,
                  styles.downloadButton,
                  (busy || !!pending || included.length === 0) && styles.disabled,
                ]}
                onPress={handleDownload}
                disabled={busy || !!pending || included.length === 0}
              >
                {busy ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.primaryButtonText}>{t('bmdExport', 'download')}</Text>
                )}
              </FluidPressable>
            </View>

            {skipped.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>
                  {t('bmdExport', 'skippedTitle')} ({skipped.length})
                </Text>
                <Text style={styles.text}>{t('bmdExport', 'skippedHint')}</Text>
                {skipped.map(({ invoice, reason }) => (
                  <View key={invoice.id} style={styles.row}>
                    <View style={styles.rowMain}>
                      <Text style={styles.rowTitle}>
                        {invoice.belegnummer
                          ? `${t('invoices', 'numberPrefix')} ${invoice.belegnummer}`
                          : t('invoices', 'noNumber')}
                        {' · '}
                        {invoice.empfaengerName || '—'}
                      </Text>
                      <Text style={styles.reason}>{t('bmdExport', `reason_${reason}`)}</Text>
                    </View>
                  </View>
                ))}
              </View>
            )}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>{t('bmdExport', 'startTitle')}</Text>
              <Text style={styles.text}>{t('bmdExport', 'startHint')}</Text>
              <DateField
                value={startDatum}
                onChange={setStartDatum}
                placeholder={t('bmdExport', 'startTitle')}
              />
              <FluidPressable
                style={[styles.secondaryButton, busy && styles.disabled]}
                onPress={handleSaveStart}
                disabled={busy}
              >
                <Text style={styles.secondaryButtonText}>{t('bmdExport', 'saveStart')}</Text>
              </FluidPressable>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>{t('bmdExport', 'accountsTitle')}</Text>
              <Text style={styles.text}>{t('bmdExport', 'accountsHint')}</Text>
              {accounts.map((account) => (
                <View key={account.key} style={styles.accountRow}>
                  <Text style={styles.accountLabel}>
                    {account.key === '' ? t('bmdExport', 'accountGeneral') : account.label}
                  </Text>
                  <View style={styles.accountInputs}>
                    <View style={styles.accountField}>
                      <Text style={styles.fieldLabel}>{t('bmdExport', 'accountInland')}</Text>
                      <TextInput
                        style={styles.input}
                        value={account.inland}
                        onChangeText={setAccount(account.key, 'inland')}
                        keyboardType="number-pad"
                        placeholder="4000"
                        placeholderTextColor={c.placeholder}
                        keyboardAppearance={scheme}
                      />
                    </View>
                    <View style={styles.accountField}>
                      <Text style={styles.fieldLabel}>{t('bmdExport', 'accountEu')}</Text>
                      <TextInput
                        style={styles.input}
                        value={account.eu}
                        onChangeText={setAccount(account.key, 'eu')}
                        keyboardType="number-pad"
                        placeholder="4050"
                        placeholderTextColor={c.placeholder}
                        keyboardAppearance={scheme}
                      />
                    </View>
                  </View>
                </View>
              ))}
              <FluidPressable
                style={[styles.secondaryButton, busy && styles.disabled]}
                onPress={handleSaveAccounts}
                disabled={busy}
              >
                <Text style={styles.secondaryButtonText}>{t('bmdExport', 'saveAccounts')}</Text>
              </FluidPressable>
            </View>

            {overview.exports.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>{t('bmdExport', 'historyTitle')}</Text>
                {overview.exports.map((entry) => (
                  <View key={entry.id} style={styles.row}>
                    <View style={styles.rowMain}>
                      <Text style={styles.rowTitle}>{germanDateTime(entry.createdAt)}</Text>
                      <Text style={styles.rowSub}>
                        {entry.invoiceCount} · {t('bmdExport', `status_${entry.status}`)}
                      </Text>
                    </View>
                    {entry.status === 'eingespielt' && (
                      <FluidPressable
                        onPress={() => confirmUndo(entry.id, entry.invoiceCount)}
                        disabled={busy}
                      >
                        <Text style={styles.undoLink}>{t('bmdExport', 'undo')}</Text>
                      </FluidPressable>
                    )}
                  </View>
                ))}
              </View>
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
    content: u.column,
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
    card: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    pendingCard: {
      borderLeftWidth: 4,
      borderLeftColor: c.tint,
    },
    cardTitle: {
      ...Typography.headline,
      color: c.text,
      marginBottom: Spacing.xxs,
    },
    text: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginBottom: Spacing.sm,
    },
    warning: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
      marginTop: Spacing.sm,
    },
    buttonRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.sm,
    },
    primaryButton: {
      ...u.primaryButton,
      paddingHorizontal: Spacing.lg,
    },
    primaryButtonText: u.primaryButtonText,
    downloadButton: {
      marginTop: Spacing.md,
    },
    secondaryButton: {
      ...u.tintedButton,
      minHeight: 44,
      paddingHorizontal: Spacing.lg,
      alignSelf: 'flex-start',
    },
    secondaryButtonText: u.tintedButtonText,
    disabled: u.disabled,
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
    reason: {
      ...Typography.footnote,
      color: c.danger,
      marginTop: 2,
    },
    amount: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
      fontVariant: ['tabular-nums'],
    },
    accountRow: {
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    accountLabel: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
      marginBottom: Spacing.xs,
    },
    accountInputs: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    accountField: {
      flex: 1,
    },
    fieldLabel: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      marginBottom: Spacing.xxs,
    },
    input: {
      ...u.input,
      marginBottom: 0,
    },
    undoLink: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.danger,
    },
  });
};
