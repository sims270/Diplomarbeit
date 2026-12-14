import { useAuth } from '@/app/context/AuthContext';
import {
  completeOrder,
  getOrderById,
  getSuggestedStartOdometer,
  saveOrderOdometer,
  setOrderPallets,
  type OdometerReadings,
  type Order,
} from '@/app/services/orderService';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { OrderDocuments } from '@/components/OrderDocuments';
import { PalletExchangePicker } from '@/components/PalletExchangePicker';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Colors, Layout, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { formatDateRange, timestampToGerman } from '@/lib/dateFormat';
import { companyOf, formatStopTermin } from '@/lib/extraStops';
import { openRoute } from '@/lib/maps';
import { formatTimeWindow } from '@/lib/pdfLayout';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

const EMPTY = '—';

// Ganze Zahl ≥ 0 aus einem Eingabefeld — sonst null.
function parseOdometer(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const number = Number(trimmed);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

const formatKm = (km: number | null) => (km === null ? '' : `${km.toLocaleString('de-DE')} km`);

// Gespeicherter Stand als Text fürs Eingabefeld.
const odometerText = (km: number | null) => (km === null ? '' : String(km));

// Nach so vielen Millisekunden ohne Tippen wird der Zwischenstand gespeichert.
const DRAFT_SAVE_DELAY_MS = 800;

type DraftStatus = 'idle' | 'saving' | 'saved' | 'error' | 'invalid' | 'order' | 'tooHigh';

interface OdometerDraft {
  start: string;
  loading: string;
  unloading: string;
}

export default function DriverOrderDetailScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { user } = useAuth();

  // undefined = still loading, null = not found (or not this driver's order)
  const [order, setOrder] = useState<Order | undefined | null>(undefined);
  const [isCompleting, setIsCompleting] = useState(false);
  const [startOdometer, setStartOdometer] = useState('');
  const [loadingOdometer, setLoadingOdometer] = useState('');
  const [unloadingOdometer, setUnloadingOdometer] = useState('');
  const [draftStatus, setDraftStatus] = useState<DraftStatus>('idle');
  // Was zuletzt in der Datenbank steht bzw. gerade unterwegs ist — damit
  // unveränderte Stände nicht bei jedem Anlass neu gespeichert werden.
  const savedDraft = useRef<OdometerDraft | null>(null);
  const pendingDraft = useRef<OdometerDraft | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    getOrderById(id)
      .then((found) => {
        if (cancelled) return;
        // A driver may only open orders assigned to them — the id comes
        // straight from the URL, so it can't be trusted on its own.
        const visible = found && found.assignedTo === user?.id ? found : null;
        // Zwischenstand der Kilometerstände (save_order_odometer) wieder in
        // die Felder holen.
        if (visible && visible.cargoType === 'komplett' && visible.status !== 'completed') {
          const draft: OdometerDraft = {
            start: odometerText(visible.startOdometer),
            loading: odometerText(visible.loadingOdometer),
            unloading: odometerText(visible.unloadingOdometer),
          };
          savedDraft.current = draft;
          setStartOdometer(draft.start);
          setLoadingOdometer(draft.loading);
          setUnloadingOdometer(draft.unloading);
        }
        setOrder(visible);
      })
      .catch(() => {
        if (!cancelled) setOrder(null);
      });

    return () => {
      cancelled = true;
    };
  }, [id, user?.id]);

  // Start-Kilometerstand vorschlagen: der Abladestand des letzten Auftrags
  // mit diesem LKW. Nur solange der Fahrer noch nichts eingetragen hat —
  // ändern kann er ihn trotzdem.
  const needsOdometer = order?.cargoType === 'komplett' && order.status !== 'completed';
  useEffect(() => {
    if (!needsOdometer) return;
    let cancelled = false;

    getSuggestedStartOdometer()
      .then((suggested) => {
        if (cancelled || suggested === null) return;
        setStartOdometer((current) => current || String(suggested));
      })
      .catch(() => {
        // Ohne Vorschlag trägt der Fahrer den Stand eben selbst ein.
      });

    return () => {
      cancelled = true;
    };
  }, [needsOdometer]);

  // Live-Vorschau der errechneten Kilometer, sobald die Stände passen.
  const startValue = parseOdometer(startOdometer);
  const loadingValue = parseOdometer(loadingOdometer);
  const unloadingValue = parseOdometer(unloadingOdometer);

  // Zwischenstand speichern: Den Ladestand trägt der Fahrer an der
  // Ladestelle ein, den Abladestand oft erst Tage später — dazwischen darf
  // nichts verloren gehen. Unvollständige Stände sind erlaubt, nur was
  // eingetragen ist, muss passen.
  const saveDraft = async () => {
    if (!order || !needsOdometer || !savedDraft.current) return;
    const draft: OdometerDraft = {
      start: startOdometer.trim(),
      loading: loadingOdometer.trim(),
      unloading: unloadingOdometer.trim(),
    };
    const same = (other: OdometerDraft | null) =>
      other !== null &&
      other.start === draft.start &&
      other.loading === draft.loading &&
      other.unloading === draft.unloading;
    if (same(savedDraft.current) || same(pendingDraft.current)) return;

    const texts = [draft.start, draft.loading, draft.unloading];
    const values = [startValue, loadingValue, unloadingValue];
    if (texts.some((text, i) => text !== '' && values[i] === null)) {
      setDraftStatus('invalid');
      return;
    }
    const present = values.filter((value): value is number => value !== null);
    if (present.some((value, i) => i > 0 && present[i - 1] > value)) {
      setDraftStatus('order');
      return;
    }
    if (startValue !== null && unloadingValue !== null && unloadingValue - startValue > 10000) {
      setDraftStatus('tooHigh');
      return;
    }

    pendingDraft.current = draft;
    setDraftStatus('saving');
    try {
      await saveOrderOdometer(order.id, {
        startOdometer: startValue,
        loadingOdometer: loadingValue,
        unloadingOdometer: unloadingValue,
      });
      savedDraft.current = draft;
      setDraftStatus('saved');
    } catch (error) {
      // Feste Kennungen aus 20261126100000_save_order_odometer.sql.
      const message = error instanceof Error ? error.message : '';
      setDraftStatus(
        message === 'ORDER_KM_ORDER' ? 'order' : message === 'ORDER_KM_TOO_HIGH' ? 'tooHigh' : 'error'
      );
    } finally {
      if (pendingDraft.current === draft) pendingDraft.current = null;
    }
  };

  // Timer und Aufräumen brauchen die Fassung mit den neuesten Eingaben.
  const saveDraftRef = useRef(saveDraft);
  useEffect(() => {
    saveDraftRef.current = saveDraft;
  });

  // Kurz nach dem Tippen speichern …
  useEffect(() => {
    const timer = setTimeout(() => void saveDraftRef.current(), DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [startOdometer, loadingOdometer, unloadingOdometer]);

  // … und spätestens beim Verlassen der Seite.
  useEffect(() => () => void saveDraftRef.current(), []);

  const draftStatusText: Record<DraftStatus, string> = {
    idle: '',
    saving: t('driverOrderDetail', 'kmDraftSaving'),
    saved: t('driverOrderDetail', 'kmDraftSaved'),
    error: t('driverOrderDetail', 'kmDraftError'),
    invalid: t('driverOrderDetail', 'alertKmInvalid'),
    order: t('driverOrderDetail', 'alertKmOrder'),
    tooHigh: t('driverOrderDetail', 'alertKmTooHigh'),
  };
  const draftStatusIsProblem =
    draftStatus === 'error' || draftStatus === 'invalid' || draftStatus === 'order' || draftStatus === 'tooHigh';
  const previewEmptyKm =
    startValue !== null && loadingValue !== null && loadingValue >= startValue
      ? loadingValue - startValue
      : null;
  const previewFreightKm =
    loadingValue !== null && unloadingValue !== null && unloadingValue >= loadingValue
      ? unloadingValue - loadingValue
      : null;

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'assigned':
        return Colors.ui.orange;
      case 'in_progress':
        return Colors.ui.blue;
      case 'completed':
        return Colors.ui.green;
      default:
        return Colors.ui.darkGray;
    }
  };

  const getStatusText = (status: string) => {
    const statusMap: Record<string, string> = {
      assigned: t('driverDashboard', 'statusAssigned'),
      in_progress: t('driverDashboard', 'statusInProgress'),
      completed: t('driverDashboard', 'statusCompleted'),
      cancelled: t('driverDashboard', 'statusCancelled'),
    };
    return statusMap[status] || status;
  };

  const formatDate = (date: string, dateUntil = '') =>
    date ? formatDateRange(date, dateUntil) : EMPTY;

  const formatTimestamp = (timestamp: string) =>
    timestamp ? timestampToGerman(timestamp) : EMPTY;

  const handleComplete = () => {
    if (!order) return;

    // Tauschpaletten zuerst: Die Datenbank lehnt sonst mit
    // ORDER_PALLETS_MISSING ab (20261210140000_pallet_exchange.sql).
    if (order.palletExchange && order.palletsExchanged === null) {
      showAlert(t('common', 'error'), t('pallets', 'missingBeforeComplete'));
      return;
    }

    // Beim Beilader lassen sich der einzelnen Ladung keine Kilometer
    // zuordnen — dort wird gar nicht erst danach gefragt, und es geht
    // nichts zu prüfen. Bei einer Komplettladung sind alle drei
    // Kilometerstände Pflicht; die Datenbank besteht darauf ebenfalls
    // (complete_order) und errechnet daraus Leer- und Frachtkilometer. Das
    // hier ist die freundliche Fassung derselben Regel.
    let odometer: OdometerReadings = {
      startOdometer: null,
      loadingOdometer: null,
      unloadingOdometer: null,
    };

    if (order.cargoType === 'komplett') {
      if (!startOdometer.trim() || !loadingOdometer.trim() || !unloadingOdometer.trim()) {
        showAlert(t('common', 'error'), t('driverOrderDetail', 'alertKmRequired'));
        return;
      }

      if (startValue === null || loadingValue === null || unloadingValue === null) {
        showAlert(t('common', 'error'), t('driverOrderDetail', 'alertKmInvalid'));
        return;
      }

      if (startValue > loadingValue || loadingValue > unloadingValue) {
        showAlert(t('common', 'error'), t('driverOrderDetail', 'alertKmOrder'));
        return;
      }

      odometer = {
        startOdometer: startValue,
        loadingOdometer: loadingValue,
        unloadingOdometer: unloadingValue,
      };
    }

    showConfirm(
      t('driverOrderDetail', 'completeConfirmTitle'),
      t('driverOrderDetail', 'completeConfirmMessage'),
      async () => {
        setIsCompleting(true);
        try {
          setOrder(await completeOrder(order.id, odometer));
          showToast(t('driverOrderDetail', 'alertCompleted'));
        } catch (error) {
          // Feste Kennungen aus 20261119130000_complete_order_once.sql.
          const message = error instanceof Error ? error.message : '';
          const known: Record<string, string> = {
            ORDER_ALREADY_COMPLETED: t('driverOrderDetail', 'alertAlreadyCompleted'),
            ORDER_KM_TOO_HIGH: t('driverOrderDetail', 'alertKmTooHigh'),
            ORDER_PALLETS_MISSING: t('pallets', 'missingBeforeComplete'),
          };
          showAlert(
            t('common', 'error'),
            known[message] ?? (message || t('driverOrderDetail', 'alertCompleteFailed'))
          );
        } finally {
          setIsCompleting(false);
        }
      },
      {
        confirmText: t('driverOrderDetail', 'completeConfirmConfirm'),
        cancelText: t('driverOrderDetail', 'completeConfirmCancel'),
      }
    );
  };

  const renderRow = (label: string, value: string) => (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value || EMPTY}</Text>
    </View>
  );

  // Adresse mit "Route": öffnet die Karten-App mit Navigation (lib/maps.ts),
  // damit der Fahrer die Adresse nicht abtippen muss.
  const renderAddressRow = (label: string, company: string, address: string) => (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.addressValue}>
        <Text style={styles.value}>{address || EMPTY}</Text>
        {address?.trim() ? (
          <FluidPressable
            style={styles.routeLink}
            onPress={() => openRoute(company ?? '', address)}
            hitSlop={8}
            accessibilityRole="link"
            accessibilityLabel={`${t('driverOrderDetail', 'routeLink')}: ${address}`}
          >
            <MaterialIcons name="directions" size={16} color={c.tint} />
            <Text style={styles.routeLinkText}>{t('driverOrderDetail', 'routeLink')}</Text>
          </FluidPressable>
        ) : null}
      </View>
    </View>
  );

  const header = (
    <Header
      title={t('driverOrderDetail', 'headerSubtitle')} back
 
      code={user?.username?.[0]?.toUpperCase() || 'U'}
 />
  );

  if (order === undefined) {
    return (
      <View style={styles.container}>
        {header}
        <ActivityIndicator style={styles.loading} color={c.tint} />
      </View>
    );
  }

  if (order === null) {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateText}>{t('driverOrderDetail', 'notFound')}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {header}

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <View style={styles.orderHeaderCard}>
          <View>
            <Text style={styles.orderNumberLabel}>{t('driverOrderDetail', 'orderNumber')}</Text>
            <Text style={styles.orderNumber}>Nr. {order.orderNr}</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: getStatusColor(order.status) }]}>
            <Text style={styles.statusBadgeText}>{getStatusText(order.status)}</Text>
          </View>
        </View>

        {/* Laptop/Desktop: zwei Spalten nebeneinander */}
        <View style={styles.pair}>
          <View style={styles.pairItem}>
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{t('driverOrderDetail', 'pickupSection')}</Text>
              {renderRow(t('driverOrderDetail', 'companyLabel'), order.loadingCompany)}
              {renderAddressRow(t('driverOrderDetail', 'addressLabel'), order.loadingCompany, order.loadingAddress)}
              {renderRow(t('driverOrderDetail', 'dateLabel'), formatDate(order.loadingDate, order.loadingDateUntil))}
              {renderRow(
                t('driverOrderDetail', 'timeLabel'),
                formatTimeWindow(order.loadingTimeFrom, order.loadingTimeUntil)
              )}
              {/* Weitere Stellen derselben Firma (lib/extraStops.ts). */}
              {order.extraLoadingStops.map((stop, index) => (
                <View key={index}>
                  {renderRow(
                    t('extraStops', 'loadingStop').replace('{n}', String(index + 2)),
                    companyOf(stop, order.loadingCompany)
                  )}
                  {renderAddressRow(t('driverOrderDetail', 'addressLabel'), companyOf(stop, order.loadingCompany), stop.address)}
                  {renderRow(t('driverOrderDetail', 'dateLabel'), formatStopTermin(stop) || EMPTY)}
                  {stop.reference ? renderRow(t('driverOrderDetail', 'referenceNumberLabel'), stop.reference) : null}
                  {stop.cargo ? renderRow(t('driverOrderDetail', 'cargoDescriptionLabel'), stop.cargo) : null}
                </View>
              ))}
            </View>

          </View>
          <View style={styles.pairItem}>
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{t('driverOrderDetail', 'deliverySection')}</Text>
              {renderRow(t('driverOrderDetail', 'companyLabel'), order.unloadingCompany)}
              {renderAddressRow(t('driverOrderDetail', 'addressLabel'), order.unloadingCompany, order.unloadingAddress)}
              {renderRow(t('driverOrderDetail', 'dateLabel'), formatDate(order.unloadingDate, order.unloadingDateUntil))}
              {renderRow(
                t('driverOrderDetail', 'timeLabel'),
                formatTimeWindow(order.unloadingTimeFrom, order.unloadingTimeUntil)
              )}
              {/* Weitere Stellen derselben Firma (lib/extraStops.ts). */}
              {order.extraUnloadingStops.map((stop, index) => (
                <View key={index}>
                  {renderRow(
                    t('extraStops', 'unloadingStop').replace('{n}', String(index + 2)),
                    companyOf(stop, order.unloadingCompany)
                  )}
                  {renderAddressRow(t('driverOrderDetail', 'addressLabel'), companyOf(stop, order.unloadingCompany), stop.address)}
                  {renderRow(t('driverOrderDetail', 'dateLabel'), formatStopTermin(stop) || EMPTY)}
                  {stop.reference ? renderRow(t('driverOrderDetail', 'referenceNumberLabel'), stop.reference) : null}
                  {stop.cargo ? renderRow(t('driverOrderDetail', 'cargoDescriptionLabel'), stop.cargo) : null}
                </View>
              ))}
            </View>

          </View>
        </View>
        
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('driverOrderDetail', 'cargoSection')}</Text>
          {renderRow(t('driverOrderDetail', 'cargoDescriptionLabel'), order.cargoDescription)}
          {renderRow(t('driverOrderDetail', 'referenceNumberLabel'), order.referenceNumber)}
          {/* Keine Ladungslänge: Beim eigenen Auftrag gibt es sie nicht mehr,
              ein Wert stammt höchstens aus einem umgewandelten Fremdauftrag. */}
          {renderRow(
            t('driverOrderDetail', 'cargoTypeLabel'),
            t(
              'driverOrderDetail',
              order.cargoType === 'beilader' ? 'cargoTypeBeilader' : 'cargoTypeKomplett'
            )
          )}
        </View>

        {/* Nur wenn der Chef "Tauschpaletten" angehakt hat. Auswahl
            speichert sofort; nach dem Abschließen nur noch zum Nachlesen. */}
        {order.palletExchange ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('pallets', 'sectionTitle')}</Text>
            <PalletExchangePicker
              value={order.palletsExchanged}
              editable={order.status !== 'completed'}
              onSelect={async (count) => setOrder(await setOrderPallets(order.id, count))}
            />
          </View>
        ) : null}

        {/* Kilometer: bei einer Komplettladung vor dem Abschließen
            einzutragen, danach nur noch zum Nachlesen. Beim Beilader
            steht hier nur, warum nichts abgefragt wird. */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('driverOrderDetail', 'kmSection')}</Text>

          {/* Bei mehreren Stellen zählt die erste Ladestelle und die letzte
              Entladestelle; für die Stellen dazwischen gibt es kein Feld. */}
          {order.cargoType === 'beilader' ? (
            <Text style={styles.kmNote}>{t('driverOrderDetail', 'kmBeilader')}</Text>
          ) : order.status === 'completed' ? (
            <>
              {renderRow(t('driverOrderDetail', 'startOdometerLabel'), formatKm(order.startOdometer))}
              {renderRow(
                t('driverOrderDetail', order.extraLoadingStops.length ? 'loadingOdometerLabelFirst' : 'loadingOdometerLabel'),
                formatKm(order.loadingOdometer)
              )}
              {renderRow(
                t('driverOrderDetail', order.extraUnloadingStops.length ? 'unloadingOdometerLabelLast' : 'unloadingOdometerLabel'),
                formatKm(order.unloadingOdometer)
              )}
              {renderRow(t('driverOrderDetail', 'emptyKmLabel'), formatKm(order.emptyKm))}
              {renderRow(t('driverOrderDetail', 'freightKmLabel'), formatKm(order.freightKm))}
            </>
          ) : (
            <>
              <Text style={styles.kmLabel}>{t('driverOrderDetail', 'startOdometerLabel')}</Text>
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.kmInput}
                value={startOdometer}
                onChangeText={setStartOdometer}
                onBlur={() => void saveDraft()}
                placeholder={t('driverOrderDetail', 'startOdometerPlaceholder')}
                keyboardType="numeric"
                editable={!isCompleting}
              />

              <Text style={styles.kmLabel}>
                {t('driverOrderDetail', order.extraLoadingStops.length ? 'loadingOdometerLabelFirst' : 'loadingOdometerLabel')}
              </Text>
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.kmInput}
                value={loadingOdometer}
                onChangeText={setLoadingOdometer}
                onBlur={() => void saveDraft()}
                placeholder={t('driverOrderDetail', 'loadingOdometerPlaceholder')}
                keyboardType="numeric"
                editable={!isCompleting}
              />

              <Text style={styles.kmLabel}>
                {t('driverOrderDetail', order.extraUnloadingStops.length ? 'unloadingOdometerLabelLast' : 'unloadingOdometerLabel')}
              </Text>
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.kmInput}
                value={unloadingOdometer}
                onChangeText={setUnloadingOdometer}
                onBlur={() => void saveDraft()}
                placeholder={t(
                  'driverOrderDetail',
                  order.extraUnloadingStops.length
                    ? 'unloadingOdometerPlaceholderLast'
                    : 'unloadingOdometerPlaceholder'
                )}
                keyboardType="numeric"
                editable={!isCompleting}
              />

              {previewEmptyKm !== null || previewFreightKm !== null ? (
                <Text style={styles.kmPreview}>
                  {`${t('driverOrderDetail', 'emptyKmLabel')}: ${formatKm(previewEmptyKm) || EMPTY} · ${t('driverOrderDetail', 'freightKmLabel')}: ${formatKm(previewFreightKm) || EMPTY}`}
                </Text>
              ) : null}

              {draftStatus !== 'idle' ? (
                <Text style={[styles.kmNote, draftStatusIsProblem && styles.kmDraftProblem]}>
                  {draftStatusText[draftStatus]}
                </Text>
              ) : null}

              <Text style={styles.kmNote}>{t('driverOrderDetail', 'kmHint')}</Text>
            </>
          )}
        </View>

        <OrderDocuments
          orderId={order.id}
          canUpload
          canDelete={order.status !== 'completed'}
          note={t('orderDocuments', 'visibleAfterCompletion')}
        />

        {order.status === 'completed' ? (
          <Text style={styles.completedNote}>
            ✓ {t('driverOrderDetail', 'alreadyCompleted')}
            {order.completedAt ? `\n${t('driverOrderDetail', 'completedAtLabel')}: ${formatTimestamp(order.completedAt)}` : ''}
          </Text>
        ) : null}
      </ScrollView>

      {/* Fest unten statt am Ende der langen Seite: Der wichtigste Knopf
          ist immer sichtbar. Die Tab-Leiste darunter hält den Safe-Area-Abstand. */}
      {order.status !== 'completed' && (
        <View style={styles.bottomBar}>
          <FluidPressable
            style={[styles.completeButton, isCompleting && styles.completeButtonDisabled]}
            onPress={handleComplete}
            disabled={isCompleting}
          >
            {isCompleting ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.completeButtonText}>
                {t('driverOrderDetail', 'completeButton')}
              </Text>
            )}
          </FluidPressable>
        </View>
      )}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    pair: u.pair,
    pairItem: u.pairItem,
    container: u.screen,
    content: {
      flex: 1,
    },
    contentInner: u.formColumn,
    loading: {
      marginTop: Spacing.xl,
    },
    orderHeaderCard: {
      ...u.card,
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
      marginBottom: Spacing.md,
    },
    orderNumberLabel: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: 2,
    },
    orderNumber: {
      ...Typography.title2,
      color: c.text,
    },
    statusBadge: {
      ...u.badge,
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.xxs + 1,
    },
    statusBadgeText: u.badgeText,
    section: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xs,
    },
    // iOS-Listenzeile: Bezeichnung links, Wert rechts, Haarlinie dazwischen
    row: {
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.separator,
      gap: Spacing.md,
    },
    label: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    value: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
      flexShrink: 1,
      textAlign: 'right',
    },
    emptyState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.lg,
    },
    emptyStateText: {
      ...u.emptyStateText,
      marginBottom: Spacing.sm,
    },
    kmLabel: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xs - 2,
      marginTop: Spacing.xs,
    },
    kmInput: {
      ...u.input,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
    },
    kmNote: {
      ...u.hint,
      marginTop: 0,
    },
    kmDraftProblem: {
      color: c.danger,
    },
    kmPreview: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
      marginBottom: Spacing.xs,
    },
    completeButton: {
      ...u.primaryButton,
      minHeight: 56,
      width: '100%',
      maxWidth: Layout.contentMaxWidth,
    },
    bottomBar: {
      alignItems: 'center',
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      backgroundColor: c.barSolid,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    addressValue: {
      flexShrink: 1,
      alignItems: 'flex-end',
      gap: Spacing.xxs,
    },
    routeLink: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingVertical: 2,
    },
    routeLinkText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.tint,
    },
    completeButtonDisabled: u.disabled,
    completeButtonText: u.primaryButtonText,
    completedNote: {
      ...Typography.callout,
      textAlign: 'center',
      fontWeight: '600',
      color: c.success,
      paddingVertical: Spacing.xs,
    },
  });
};
