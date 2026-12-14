import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAuth } from '@/app/context/AuthContext';
import { Driver, getDrivers } from '@/app/services/driverService';
import {
  assignOrder as assignExternalOrder,
  type ExternalAccess,
  getAccesses,
  neededExpiresOn,
} from '@/app/services/externalDriverAccessService';
import {
  type ExternalOrder,
  externalOrderTileStatus,
  getAllExternalOrders,
} from '@/app/services/externalOrderService';
import {
  type CancelledOrderNumber,
  getCancelledOrderNumbers,
  isCancelledOrderNumber,
} from '@/app/services/cancelledOrderService';
import { getBilledOrderIds } from '@/app/services/invoiceService';
import {
  assignOrderToDriver,
  getAllOrders,
  type Order,
  ownOrderTileStatus,
} from '@/app/services/orderService';
import { CancelledOrderCard } from '@/components/CancelledOrderCard';
import { SecondaryBadge } from '@/components/SecondaryBadge';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Colors, Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { listDrafts } from '@/lib/orderDrafts';
import { matchesSearch, parseSearch } from '@/lib/orderSearch';
import { OrderSearchField } from '@/components/OrderSearchField';
import { showAlert, showToast } from '@/lib/alert';
import { formatDateRange, isoToGerman, timestampToGermanDate } from '@/lib/dateFormat';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { currentMonth } from '@/lib/month';
import { ALL_PERIOD, isOrderInPeriod, isOrderPeriod } from '@/lib/orderPeriod';
import { offerAccessExtension } from '@/lib/offerAccessExtension';
import { compareByOrderNrDesc, orderNrLabel } from '@/lib/orderNr';
import { describeSavedPdf, type SavedPdf } from '@/lib/orderPdfFile';
import { exportOwnOrderPdf } from '@/lib/ownOrderExport';
import { exportTransportauftragPdf } from '@/lib/transportauftragExport';
import { OrderPeriodFilter } from '@/components/OrderPeriodFilter';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';

export default function OrdersListScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, columns } = useAppTheme();
  const router = useRouter();
  // Anzahl der Entwürfe für den Button neben "Neu" — beim Zurückkommen neu gezählt.
  const [draftCount, setDraftCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      listDrafts().then((drafts) => setDraftCount(drafts.filter((d) => d.kind === 'own').length));
    }, [])
  );
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [externalOrders, setExternalOrders] = useState<ExternalOrder[]>([]);
  // Stornierte Nummern gelöschter oder umgewandelter Aufträge (graue Zeilen).
  const [cancelled, setCancelled] = useState<CancelledOrderNumber[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [accesses, setAccesses] = useState<ExternalAccess[]>([]);
  // Verrechnete Aufträge (Rechnung oder Gutschrift) für das zweite Abzeichen.
  const [billedIds, setBilledIds] = useState<Set<string>>(new Set());
  const [selectedOrder, setSelectedOrder] = useState<Order | ExternalOrder | null>(null);
  const [selectedDriver, setSelectedDriver] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Aufträge des gewählten Zeitraums, standardmäßig des laufenden Monats.
  // Von einer Kachel des Dashboards kommen Status und dort gewählter Zeitraum
  // mit (app/chef/(tabs)/index.tsx); ohne Parameter alle Status. Von einer
  // Kachel-Hälfte kommt zusätzlich die Art: nur eigene oder nur fremde.
  const params = useLocalSearchParams<{ status?: string; period?: string; kind?: string }>();
  const [period, setPeriod] = useState(() =>
    isOrderPeriod(params.period) ? params.period : currentMonth()
  );
  const statusFilter = params.status ?? null;
  const kindFilter = params.kind === 'own' || params.kind === 'external' ? params.kind : null;

  // Suche: durchsucht alle Zeiträume, solange etwas im Feld steht — sonst
  // fände man einen Auftrag aus einem anderen Monat nie.
  const [search, setSearch] = useState('');
  const searchWords = useMemo(() => parseSearch(search), [search]);
  const isSearching = searchWords.length > 0;
  const showsExternalOrders =
    (statusFilter === 'pending' || statusFilter === 'assigned' || statusFilter === 'completed') &&
    kindFilter !== 'own';
  // Storno-Zeilen nur in der vollen Liste, nicht hinter einer Status-Kachel.
  const showsCancelled = statusFilter === null && kindFilter !== 'external';

  // Von einer Kachel aus stehen auch die passenden Fremdaufträge in der
  // Liste — neueste zuerst, gemischt mit den eigenen.
  const monthOrders = useMemo<(Order | ExternalOrder | CancelledOrderNumber)[]>(() => {
    const inPeriod = (o: Order | ExternalOrder | CancelledOrderNumber) => isSearching || isOrderInPeriod(o, period);
    const ownMatches = (o: Order) =>
      matchesSearch(
        searchWords,
        [
          o.orderNr,
          o.loadingCompany,
          o.loadingAddress,
          o.unloadingCompany,
          o.unloadingAddress,
          o.cargoDescription,
          o.loadingMeters,
          o.referenceNumber,
          o.clientCompany,
          drivers.find((d) => d.id === o.assignedTo)?.username,
        ],
        [o.loadingDate, o.loadingDateUntil, o.unloadingDate, o.unloadingDateUntil]
      );
    const externalMatches = (o: ExternalOrder) =>
      matchesSearch(searchWords, ((o: ExternalOrder) =>
  [
    o.orderNr,
    o.recipientCompany,
    o.recipientContact,
    o.recipientAddress,
    o.loadingCompany,
    o.loadingAddress,
    o.loadingNumber,
    o.unloadingCompany,
    o.unloadingAddress,
    o.cargoDescription,
    o.loadingMeters,
    o.clientCompany,
    o.licensePlate,
    o.driverName,
    o.vehicleType,
    o.notes,
  ])(o), [o.loadingDate, o.loadingDateUntil, o.unloadingDate, o.unloadingDateUntil]);

    // Höchste Nummer oben, "Ohne Nr." ganz oben (lib/orderNr.ts).
    const byNr = compareByOrderNrDesc<Order | ExternalOrder | CancelledOrderNumber>((item) =>
      isCancelledOrderNumber(item) ? item.kind === 'external' : 'recipientCompany' in item
    );
    const own = kindFilter === 'external' ? [] : orders.filter(
      (o) =>
        inPeriod(o) &&
        // Wie die Kachel: "unterwegs" steht unter "zugewiesen".
        (statusFilter === null || ownOrderTileStatus(o) === statusFilter) &&
        ownMatches(o)
    );
    if (!showsExternalOrders) {
      if (!showsCancelled) return own.sort(byNr);
      // Storno-Zeilen werden wie die Aufträge nach ihrer Nummer einsortiert.
      const stornos = cancelled.filter(
        (c) =>
          inPeriod(c) &&
          matchesSearch(
            searchWords,
            [c.orderNr, c.loadingCompany, c.unloadingCompany, t('orderNumber', 'storno')],
            [c.loadingDate, c.loadingDateUntil, c.unloadingDate, c.unloadingDateUntil]
          )
      );
      return [...own, ...stornos].sort(byNr);
    }

    const external = externalOrders.filter(
      (o) => externalOrderTileStatus(o) === statusFilter && inPeriod(o) && externalMatches(o)
    );
    return [...own, ...external].sort(byNr);
  }, [orders, externalOrders, cancelled, showsCancelled, t, period, statusFilter, kindFilter, showsExternalOrders, isSearching, searchWords, drivers]);

  const loadOrders = useCallback(async () => {
    setLoadError(false);
    try {
      const [own, external, cancelledNumbers, billed] = await Promise.all([
        getAllOrders(),
        showsExternalOrders ? getAllExternalOrders() : Promise.resolve([]),
        // Fehlen sie, fehlen nur die grauen Zeilen.
        showsCancelled
          ? getCancelledOrderNumbers('own').catch(() => [] as CancelledOrderNumber[])
          : Promise.resolve([] as CancelledOrderNumber[]),
        // Fehlt das, fehlt nur das Abzeichen — die Liste lädt trotzdem.
        getBilledOrderIds().catch(() => new Set<string>()),
      ]);
      setOrders(own);
      setExternalOrders(external);
      setCancelled(cancelledNumbers);
      setBilledIds(billed);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [showsExternalOrders, showsCancelled]);

  // Real drivers a boss created via Fahrerverwaltung.
  const loadDrivers = useCallback(async () => {
    if (isOfflineMode) {
      setDrivers([]);
      return;
    }
    try {
      setDrivers(await getDrivers());
    } catch {
      setDrivers([]);
    }
  }, [isOfflineMode]);

  // Zugänge der fremden Fahrer: zum Zuweisen in "Offen" und für den Namen
  // auf den Karten der zugewiesenen und erledigten Fremdaufträge.
  const loadAccesses = useCallback(async () => {
    if (!showsExternalOrders) return;
    try {
      setAccesses(await getAccesses());
    } catch {
      setAccesses([]);
    }
  }, [showsExternalOrders]);

  // Refresh every time this screen becomes active (e.g. after creating or
  // editing an order and navigating back).
  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      loadOrders();
      loadDrivers();
      loadAccesses();
    }, [loadOrders, loadDrivers, loadAccesses])
  );

  const handleRefresh = () => {
    setIsRefreshing(true);
    loadOrders();
  };

  // Zweites Abzeichen neben dem Status: verrechnet (Rechnung oder Gutschrift)
  // und bei Fremdaufträgen "angenommen", solange sie noch offen sind.
  const extraBadges = (item: Order | ExternalOrder) => {
    const accepted =
      'recipientCompany' in item &&
      item.status !== 'completed' &&
      !!item.assignedExternalUserId &&
      !!item.confirmedAt;
    const billed = billedIds.has(item.id);
    // Der CMR kam per E-Mail statt über die App des fremden Fahrers.
    const cmrByEmail = 'recipientCompany' in item && item.cmrByEmailAt !== null;
    if (!accepted && !billed && !cmrByEmail) return null;
    return (
      <>
        {accepted && <SecondaryBadge tone="accepted" label={`✓ ${t('chefOrdersList', 'badgeAccepted')}`} />}
        {cmrByEmail && <SecondaryBadge tone="neutral" label={`✉ ${t('chefOrdersList', 'badgeCmrByEmail')}`} />}
        {billed && <SecondaryBadge tone="billed" label={`€ ${t('chefOrdersList', 'badgeBilled')}`} />}
      </>
    );
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending':
        return Colors.ui.orange;
      case 'assigned':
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
      pending: t('chefDashboard', 'statusPending'),
      assigned: t('chefDashboard', 'statusAssigned'),
      in_progress: t('chefDashboard', 'statusInProgress'),
      completed: t('chefDashboard', 'statusCompleted'),
      cancelled: t('chefDashboard', 'statusCancelled'),
    };
    return statusMap[status] || status;
  };

  // Im Chip dieselben Wörter wie auf den Kacheln ("OFFEN" statt "AUSSTEHEND").
  const getStatusFilterLabel = (status: string) => {
    const tileLabels: Record<string, string> = {
      pending: t('chefDashboard', 'statusOpen'),
      assigned: t('chefDashboard', 'statusAssigned'),
      completed: t('chefDashboard', 'statusCompleted'),
    };
    return tileLabels[status] ?? getStatusText(status);
  };

  // Eigene Aufträge gehen an eigene Fahrer, Fremdaufträge an einen gültigen
  // Zugang eines fremden Fahrers.
  const isExternalSelection = selectedOrder !== null && 'recipientCompany' in selectedOrder;
  const assignOptions = isExternalSelection
    ? accesses
        .filter((access) => access.isActive)
        .map((access) => {
          // Wie in ExternalAccessChooser: zu kurze Zugänge schon in der Auswahl markieren.
          const needed = neededExpiresOn(
            access,
            (selectedOrder as ExternalOrder).unloadingDate,
            (selectedOrder as ExternalOrder).unloadingDateUntil
          );
          return {
            id: access.userId,
            name: access.label ? `${access.label} · ${access.username}` : access.username,
            warning: needed
              ? t('externalAccess', 'tooShortForOrder').replace('{date}', isoToGerman(needed))
              : null,
          };
        })
    : drivers.map((driver) => ({ id: driver.id, name: driver.username, warning: null }));

  // Ein erledigter Fremdauftrag kann ohne Zugang gefahren worden sein: Dann
  // steht dort nur, dass es ein Fremdauftrag ist.
  const externalCardText = (order: ExternalOrder) => {
    const badge = t('invoices', 'externalBadge');
    if (!order.assignedExternalUserId) return badge;

    const access = accesses.find((a) => a.userId === order.assignedExternalUserId);
    const name = access?.label || access?.username || t('common', 'unknown');
    return `${badge} · ${t('chefDashboard', 'assignedTo')}: ${name}`;
  };

  // Einen neuen Zugang legt der Fremdauftrag selbst an: Dort gibt es Name,
  // Benutzername, Gültigkeit und die Anzeige des Passworts.
  const openExternalOrder = () => {
    if (!selectedOrder) return;
    const id = selectedOrder.id;
    setShowAssignModal(false);
    router.push({ pathname: '/chef/external-order/[id]', params: { id } });
  };

  const openAssignModal = (order: Order | ExternalOrder) => {
    setSelectedOrder(order);
    setSelectedDriver(null);
    setShowAssignModal(true);
  };

  const handleAssignOrder = async () => {
    if (!selectedOrder || !selectedDriver) {
      showAlert(t('common', 'error'), t('chefDashboard', 'alertSelectDriver'));
      return;
    }

    setIsSubmitting(true);
    try {
      // Beim ersten Zuweisen vergibt die Datenbank die Nummer
      // (20261210150000_order_nr_on_assign.sql), mit ihr entsteht jetzt das
      // PDF — direkt nach dem Klick, wegen des Ordner-Dialogs im Browser.
      let orderNr: string;
      let saved: SavedPdf | null;
      if (isExternalSelection) {
        const updated = await assignExternalOrder(selectedOrder.id, selectedDriver);
        orderNr = updated.orderNr;
        saved = await exportTransportauftragPdf(updated);
      } else {
        const updated = await assignOrderToDriver(selectedOrder.id, selectedDriver);
        orderNr = updated.orderNr;
        saved = await exportOwnOrderPdf(
          updated,
          drivers.find((d) => d.id === selectedDriver)?.username
        );
      }
      await loadOrders();
      setShowAssignModal(false);
      setSelectedOrder(null);
      setSelectedDriver(null);
      const assignedText = `${t('chefDashboard', 'orderPrefix')} ${orderNrLabel(orderNr, t)} ${t('chefDashboard', 'alertAssignedSuccess')}`;
      showToast(
        saved
          ? `${assignedText}\n${describeSavedPdf(saved, t('orderPdf', 'savedToFolder'), t('orderPdf', 'downloaded'))}`
          : assignedText
      );
      if (isExternalSelection) {
        offerAccessExtension(
          accesses.find((access) => access.userId === selectedDriver),
          selectedOrder as ExternalOrder,
          t,
          loadAccesses
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(t('common', 'error'), message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <View style={styles.container}>
      <Header title={t('chefOrdersList', 'headerSubtitle')} back code="CH" />

      <View style={styles.content}>
        <OrderSearchField value={search} onChange={setSearch} />
        <OrderPeriodFilter period={period} onChange={setPeriod} />

        {/* Der Status kommt von einer Kachel — das X führt zurück zu den Kacheln.
            canGoBack(): Im Web lässt sich die Liste direkt über ihre URL
            öffnen, dann gibt es keinen Eintrag, zu dem back() springen könnte. */}
        {statusFilter !== null && (
          <FluidPressable
            style={styles.statusFilterChip}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/chef'))}
          >
            <Text style={styles.statusFilterChipText}>
              {getStatusFilterLabel(statusFilter)}
              {kindFilter !== null &&
                ` · ${t('chefOrdersList', kindFilter === 'own' ? 'kindOwn' : 'kindExternal')}`}{' '}
              <MaterialIcons name="close" size={14} />
            </Text>
          </FluidPressable>
        )}

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {t('chefOrdersList', 'title')} ({monthOrders.filter((o) => !isCancelledOrderNumber(o)).length})
          </Text>
          <View style={styles.headerButtons}>
            {/* Angefangene, noch nicht gespeicherte Aufträge (app/chef/drafts.tsx). */}
            <FluidPressable
              style={styles.draftsButton}
              onPress={() => router.push({ pathname: '/chef/drafts', params: { kind: 'own' } })}
            >
              <Text style={styles.draftsButtonText}>
                {t('orderDraft', 'button')}{draftCount > 0 ? ` (${draftCount})` : ''}
              </Text>
            </FluidPressable>
            <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/order/new')}>
              <Text style={styles.addButtonText}>{t('chefOrdersList', 'addButton')}</Text>
            </FluidPressable>
          </View>
        </View>

        {isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadError ? (
          <Text style={styles.errorText}>{t('chefOrdersList', 'loadFailed')}</Text>
        ) : monthOrders.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>
              {isSearching
                ? t('orderSearch', 'noResults').replace('{query}', search.trim())
                : t('chefOrdersList', period === ALL_PERIOD ? 'emptyState' : 'emptyPeriod')}
            </Text>
            <Text style={styles.emptyStateSubtext}>
              {isSearching
                ? t('orderSearch', 'noResultsSub')
                : t('chefOrdersList', period === ALL_PERIOD ? 'emptyStateSub' : 'emptyPeriodSub')}
            </Text>
          </View>
        ) : (
          <FlatList
            // Auf Laptop/Desktop als Kartenraster; key erzwingt Neuaufbau beim Spaltenwechsel
            key={`grid-${columns}`}
            numColumns={columns}
            columnWrapperStyle={columns > 1 ? styles.gridRow : undefined}
            data={monthOrders}
            keyExtractor={(item) => item.id}
            refreshControl={
              <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />
            }
            renderItem={({ item }) => isCancelledOrderNumber(item) ? (
              <CancelledOrderCard item={item} style={styles.orderCard} />
            ) : 'recipientCompany' in item ? (
              <FluidPressable
                style={styles.orderCard}
                onPress={() =>
                  router.push({ pathname: '/chef/external-order/[id]', params: { id: item.id } })
                }
              >
                <View style={styles.orderCardHeader}>
                  <Text style={styles.orderNr}>{orderNrLabel(item.orderNr, t)}</Text>
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: getStatusColor(externalOrderTileStatus(item)) },
                    ]}
                  >
                    <Text style={styles.statusBadgeText}>
                      {getStatusText(externalOrderTileStatus(item))}
                    </Text>
                  </View>
                  {extraBadges(item)}
                </View>
                <Text style={styles.route}>
                  {(item.loadingCompany || '—')} → {(item.unloadingCompany || '—')}
                </Text>
                {item.loadingDate ? (
                  <Text style={styles.date}>
                    {t('chefOrdersList', 'loadingOn')} {formatDateRange(item.loadingDate, item.loadingDateUntil)}
                  </Text>
                ) : null}
                {item.completedAt ? (
                  <Text style={styles.completedAt}>
                    ✓ {t('chefOrdersList', 'completedOn')} {timestampToGermanDate(item.completedAt)}
                  </Text>
                ) : null}
                {externalOrderTileStatus(item) === 'pending' ? (
                  <>
                    <Text style={styles.externalHint}>{t('chefOrdersList', 'externalUnassigned')}</Text>
                    <FluidPressable style={styles.assignButton} onPress={() => openAssignModal(item)}>
                      <Text style={styles.assignButtonText}>{t('chefDashboard', 'assignButton')}</Text>
                    </FluidPressable>
                  </>
                ) : (
                  <Text style={styles.externalHint}>{externalCardText(item)}</Text>
                )}
              </FluidPressable>
            ) : (
              <FluidPressable
                style={styles.orderCard}
                onPress={() =>
                  router.push({ pathname: '/chef/order/[id]', params: { id: item.id } })
                }
              >
                <View style={styles.orderCardHeader}>
                  <Text style={styles.orderNr}>{orderNrLabel(item.orderNr, t)}</Text>
                  <View style={[styles.statusBadge, { backgroundColor: getStatusColor(item.status) }]}>
                    <Text style={styles.statusBadgeText}>{getStatusText(item.status)}</Text>
                  </View>
                  {extraBadges(item)}
                </View>
                <Text style={styles.route}>
                  {(item.loadingCompany || '—')} → {(item.unloadingCompany || '—')}
                </Text>
                {item.loadingDate ? (
                  <Text style={styles.date}>
                    {t('chefOrdersList', 'loadingOn')} {formatDateRange(item.loadingDate, item.loadingDateUntil)}
                  </Text>
                ) : null}
                {item.completedAt ? (
                  <Text style={styles.completedAt}>
                    ✓ {t('chefOrdersList', 'completedOn')} {timestampToGermanDate(item.completedAt)}
                  </Text>
                ) : null}
                {item.assignedTo ? (
                  <Text style={styles.assignedDriver}>
                    {t('chefDashboard', 'assignedTo')}: {drivers.find((d) => d.id === item.assignedTo)?.username || t('common', 'unknown')}
                  </Text>
                ) : (
                  <FluidPressable style={styles.assignButton} onPress={() => openAssignModal(item)}>
                    <Text style={styles.assignButtonText}>{t('chefDashboard', 'assignButton')}</Text>
                  </FluidPressable>
                )}
              </FluidPressable>
            )}
          />
        )}
      </View>

      <Modal
        visible={showAssignModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAssignModal(false)}
      >
        <View style={styles.modalOverlay}>
          <BlurSurface
            intensity={30}
            tint="dark"
            fallbackColor="rgba(0,0,0,0.6)"
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('chefDashboard', 'modalTitle')}</Text>
              <FluidPressable onPress={() => setShowAssignModal(false)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>

            {selectedOrder && (
              <>
                <Text style={styles.orderInfoTitle}>{orderNrLabel(selectedOrder.orderNr, t)}</Text>
                <Text style={styles.orderInfo}>
                  {(selectedOrder.loadingCompany || '—')} → {(selectedOrder.unloadingCompany || '—')}
                </Text>

                <Text style={styles.driversTitle}>
                  {isExternalSelection
                    ? t('chefOrdersList', 'selectExternalAccess')
                    : t('chefDashboard', 'selectDriver')}
                </Text>
                {assignOptions.length === 0 ? (
                  <Text style={styles.noDriversText}>
                    {isExternalSelection
                      ? t('chefOrdersList', 'noExternalAccess')
                      : t('chefDashboard', 'noDriversYet')}
                  </Text>
                ) : (
                  <FlatList
                    scrollEnabled={false}
                    data={assignOptions}
                    keyExtractor={(item) => item.id}
                    renderItem={({ item }) => (
                      <FluidPressable
                        style={[
                          styles.driverOption,
                          selectedDriver === item.id && styles.driverOptionSelected,
                        ]}
                        onPress={() => setSelectedDriver(item.id)}
                      >
                        <View
                          style={[
                            styles.driverRadio,
                            selectedDriver === item.id && styles.driverRadioSelected,
                          ]}
                        >
                          {selectedDriver === item.id && (
                            <Text style={styles.driverRadioMark}>●</Text>
                          )}
                        </View>
                        <View style={styles.driverText}>
                          <Text style={styles.driverName}>{item.name}</Text>
                          {item.warning ? (
                            <Text style={styles.driverWarning}>{item.warning}</Text>
                          ) : null}
                        </View>
                      </FluidPressable>
                    )}
                  />
                )}

                {isExternalSelection && (
                  <FluidPressable style={styles.assignButton} onPress={openExternalOrder}>
                    <Text style={styles.assignButtonText}>
                      {t('chefOrdersList', 'createExternalAccess')}
                    </Text>
                  </FluidPressable>
                )}

                <View style={styles.modalButtonContainer}>
                  <FluidPressable
                    style={[styles.modalButton, styles.cancelButton]}
                    onPress={() => setShowAssignModal(false)}
                    disabled={isSubmitting}
                  >
                    <Text style={styles.cancelButtonText}>{t('common', 'cancel')}</Text>
                  </FluidPressable>

                  <FluidPressable
                    style={[
                      styles.modalButton,
                      styles.submitButton,
                      (!selectedDriver || isSubmitting) && styles.submitButtonDisabled,
                    ]}
                    onPress={handleAssignOrder}
                    disabled={!selectedDriver || isSubmitting}
                  >
                    {isSubmitting ? (
                      <ActivityIndicator color="white" />
                    ) : (
                      <Text style={styles.submitButtonText}>{t('chefDashboard', 'assign')}</Text>
                    )}
                  </FluidPressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: {
      ...u.column,
      flex: 1,
    },
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
      marginBottom: Spacing.md,
    },
    sectionTitle: {
      ...Typography.title2,
      color: c.text,
      flexShrink: 1,
    },
    statusFilterChip: {
      alignSelf: 'flex-start',
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.tintFill,
      marginBottom: Spacing.sm,
    },
    statusFilterChipText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.onTint,
    },
    headerButtons: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    draftsButton: {
      ...u.smallButton,
      backgroundColor: theme.c.surfaceSecondary,
    },
    draftsButtonText: {
      ...u.smallButtonText,
      color: theme.c.text,
    },
    addButton: u.smallButton,
    addButtonText: u.smallButtonText,
    loading: {
      marginTop: Spacing.xl,
    },
    errorText: u.errorText,
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    emptyStateSubtext: u.emptyStateSubtext,
    gridRow: u.gridRow,
    orderCard: {
      ...u.gridItem,
      ...u.card,
      marginBottom: Spacing.sm,
      borderLeftWidth: 4,
      borderLeftColor: c.tintFill,
      ...shadow(2, scheme),
    },
    orderCardHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    orderNr: {
      ...Typography.headline,
      color: c.text,
      // Schiebt Status und zweites Abzeichen nach rechts.
      flexGrow: 1,
    },
    statusBadge: u.badge,
    statusBadgeText: u.badgeText,
    route: {
      ...Typography.callout,
      fontWeight: '600',
      color: c.text,
      marginBottom: Spacing.xxs,
    },
    date: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginBottom: Spacing.xs,
    },
    completedAt: {
      ...Typography.footnote,
      color: c.success,
      fontWeight: '600',
      marginBottom: Spacing.xs,
    },
    externalHint: {
      ...Typography.footnote,
      color: c.tint,
      fontWeight: '600',
    },
    assignedDriver: {
      ...Typography.footnote,
      color: c.text,
      fontWeight: '600',
    },
    assignButton: {
      ...u.tintedButton,
      minHeight: Layout.minTouch,
      marginTop: Spacing.xs,
    },
    assignButtonText: {
      ...u.tintedButtonText,
      ...Typography.subhead,
      fontWeight: '600',
    },
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: {
      ...u.modalHeader,
      marginBottom: Spacing.lg,
    },
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    orderInfoTitle: {
      ...Typography.headline,
      color: c.text,
      marginBottom: Spacing.xxs,
    },
    orderInfo: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginBottom: Spacing.xxs,
    },
    driversTitle: {
      ...u.sectionTitle,
      marginTop: Spacing.lg,
    },
    noDriversText: {
      ...u.emptyStateSubtext,
      paddingVertical: Spacing.sm,
    },
    driverOption: {
      ...u.option,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-start',
      borderWidth: 2,
      borderColor: 'transparent',
    },
    driverOptionSelected: {
      backgroundColor: c.tintSoft,
      borderColor: c.tint,
    },
    driverRadio: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 2,
      borderColor: c.textTertiary,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: Spacing.sm,
    },
    driverRadioSelected: {
      borderColor: c.tint,
    },
    driverRadioMark: {
      color: c.tint,
      fontSize: 12,
      lineHeight: 14,
    },
    driverText: {
      flex: 1,
    },
    driverName: u.optionText,
    driverWarning: {
      ...u.optionSubtext,
      color: c.danger,
    },
    modalButtonContainer: {
      flexDirection: 'row',
      gap: Spacing.sm,
      marginTop: Spacing.lg,
    },
    modalButton: {
      ...u.primaryButton,
      flex: 1,
      paddingHorizontal: Spacing.sm,
    },
    cancelButton: {
      backgroundColor: c.surfaceSecondary,
    },
    cancelButtonText: u.secondaryButtonText,
    submitButton: {
      backgroundColor: c.tintFill,
    },
    submitButtonDisabled: u.disabled,
    submitButtonText: u.primaryButtonText,
  });
};
