import { getDriverPlates, getDrivers } from '@/app/services/driverService';
import { getActiveVehicles } from '@/app/services/licensePlateService';
import { getAllOrders, type Order } from '@/app/services/orderService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { dateToIso, isoToGerman } from '@/lib/dateFormat';
import { plateKey } from '@/lib/plateKey';
import { addDaysIso, daysOfWeek, isoWeekNumber, mondayOf } from '@/lib/week';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { orderNrLabel } from '@/lib/orderNr';

type DayKind = 'loading' | 'unloading' | 'both' | 'transit';
/** Eine Station: Laden, Abladen oder ein Tag unterwegs. */
type StopKind = Exclude<DayKind, 'both'>;

interface DayItem {
  order: Order;
  kind: StopKind;
}

const STOP_RANK: Record<StopKind, number> = { loading: 0, transit: 1, unloading: 2 };

/**
 * Was an einem Tag zuerst passiert, wie in der Excel "Umsatzliste 2"
 * (export-weekly-revenue, compareStops): Der früher geladene Auftrag vor dem
 * späteren — an einem Tag also erst das Abladen des alten, dann das Laden des
 * neuen —, beim selben Auftrag das Laden vor dem Abladen.
 */
function compareItems(a: DayItem, b: DayItem): number {
  const sequence = (order: Order) => `${order.loadingDate || order.unloadingDate} ${order.loadingTimeFrom ?? ''}`;
  return (
    sequence(a.order).localeCompare(sequence(b.order)) ||
    a.order.orderNr.localeCompare(b.order.orderNr, 'de', { numeric: true }) ||
    STOP_RANK[a.kind] - STOP_RANK[b.kind]
  );
}

interface TruckWeek {
  key: string;
  /** Kennzeichen, oder leer bei "ohne LKW" / "nicht zugewiesen". */
  plate: string;
  label: string;
  drivers: Set<string>;
  /** Je Wochentag (Mo … So) die Aufträge an diesem Tag. */
  days: DayItem[][];
}

const NO_TRUCK = '__no_truck__';
const UNASSIGNED = '__unassigned__';

/**
 * An welchen Tagen der Woche ein Auftrag läuft: vom ersten Ladetag bis zum
 * letzten Entladetag, jeder Tag mit "Laden", "Entladen" oder "unterwegs".
 * Aufträge ohne Datum lassen sich keinem Tag zuordnen und fehlen hier.
 */
function daysOfOrder(order: Order, week: string[]): (DayKind | null)[] {
  const loadStart = order.loadingDate;
  const loadEnd = order.loadingDateUntil || loadStart;
  const unloadStart = order.unloadingDate;
  const unloadEnd = order.unloadingDateUntil || unloadStart;
  const start = loadStart || unloadStart;
  const end = unloadEnd || loadEnd || start;
  if (!start) return week.map(() => null);

  return week.map((day) => {
    if (day < start || day > end) return null;
    const loading = !!loadStart && day >= loadStart && day <= loadEnd;
    const unloading = !!unloadStart && day >= unloadStart && day <= unloadEnd;
    if (loading && unloading) return 'both';
    if (loading) return 'loading';
    if (unloading) return 'unloading';
    return 'transit';
  });
}

/**
 * Wochenübersicht der eigenen LKW für den Chef: je LKW Montag bis Sonntag,
 * welcher Auftrag an dem Tag geladen, entladen oder gefahren wird. Dieselbe
 * Zuordnung wie die Excel "Umsatzliste 2" (export-weekly-revenue): erledigte
 * Aufträge nach dem beim Erledigen festgehaltenen Kennzeichen, offene nach
 * dem heutigen LKW des Fahrers. Ohne Beträge — nur zur Planung.
 */
export default function ChefWeekScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();

  const today = dateToIso(new Date());
  const [monday, setMonday] = useState(() => mondayOf(today));
  const [orders, setOrders] = useState<Order[]>([]);
  const [driverNames, setDriverNames] = useState<Map<string, string>>(new Map());
  const [driverPlates, setDriverPlates] = useState<Map<string, string>>(new Map());
  const [fleet, setFleet] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const [allOrders, plates, vehicles, drivers] = await Promise.all([
        getAllOrders(),
        getDriverPlates(),
        getActiveVehicles(),
        // Namen kommen über eine Edge Function; fehlen sie, steht der LKW trotzdem da.
        getDrivers().catch(() => []),
      ]);
      setOrders(allOrders.filter((order) => order.status !== 'cancelled'));
      setDriverPlates(plates);
      setFleet(vehicles.map((vehicle) => vehicle.plate));
      setDriverNames(new Map(drivers.map((driver) => [driver.id, driver.username])));
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      load();
    }, [load])
  );

  const week = useMemo(() => daysOfWeek(monday), [monday]);

  const trucks = useMemo(() => {
    const byKey = new Map<string, TruckWeek>();
    const truckFor = (key: string, plate: string, label: string) => {
      let truck = byKey.get(key);
      if (!truck) {
        truck = { key, plate, label, drivers: new Set(), days: week.map(() => []) };
        byKey.set(key, truck);
      }
      return truck;
    };

    // Die ganze Flotte steht immer da, auch ohne Auftrag in der Woche.
    for (const plate of fleet) truckFor(plateKey(plate), plate, plate);
    for (const [driverId, plate] of driverPlates) {
      const name = driverNames.get(driverId);
      if (plate && name) truckFor(plateKey(plate), plate, plate).drivers.add(name);
    }

    for (const order of orders) {
      const kinds = daysOfOrder(order, week);
      if (kinds.every((kind) => kind === null)) continue;

      let truck: TruckWeek;
      if (!order.assignedTo && !order.licensePlate) {
        truck = truckFor(UNASSIGNED, '', t('weekOverview', 'unassigned'));
      } else {
        const plate =
          order.licensePlate.trim() || (order.assignedTo ? driverPlates.get(order.assignedTo) ?? '' : '');
        truck = plate
          ? truckFor(plateKey(plate), plate, plate)
          : truckFor(NO_TRUCK, '', t('weekOverview', 'noTruck'));
        const name = order.assignedTo ? driverNames.get(order.assignedTo) : undefined;
        if (name) truck.drivers.add(name);
      }
      kinds.forEach((kind, index) => {
        if (kind === 'both') {
          truck.days[index].push({ order, kind: 'loading' }, { order, kind: 'unloading' });
        } else if (kind) {
          truck.days[index].push({ order, kind });
        }
      });
    }
    for (const truck of byKey.values()) {
      for (const items of truck.days) items.sort(compareItems);
    }

    const rank = (truck: TruckWeek) => (truck.key === UNASSIGNED ? 2 : truck.key === NO_TRUCK ? 1 : 0);
    return [...byKey.values()].sort(
      (a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, 'de')
    );
  }, [orders, fleet, driverPlates, driverNames, week, t]);

  const weekdayNames = t('weekOverview', 'weekdays').split(',');
  const kindLabel: Record<StopKind, string> = {
    loading: t('weekOverview', 'kindLoading'),
    unloading: t('weekOverview', 'kindUnloading'),
    transit: t('weekOverview', 'kindTransit'),
  };
  // Laden zeigt den Ladeort, Abladen den Entladeort, unterwegs die Strecke.
  const placeOf = ({ order, kind }: DayItem) =>
    kind === 'loading'
      ? order.loadingCompany || '—'
      : kind === 'unloading'
        ? order.unloadingCompany || '—'
        : `${order.loadingCompany || '—'} → ${order.unloadingCompany || '—'}`;
  const shortDate = (iso: string) => isoToGerman(iso).slice(0, 6);

  return (
    <View style={styles.container}>
      <Header title={t('weekOverview', 'headerSubtitle')} back code="CH" />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}
      >
        <View style={styles.weekCard}>
          <View style={styles.weekRow}>
            <FluidPressable
              style={styles.weekButton}
              onPress={() => setMonday(addDaysIso(monday, -7))}
              accessibilityLabel={t('weekOverview', 'prevWeek')}
            >
              <Text style={styles.weekButtonText}>‹</Text>
            </FluidPressable>
            <View style={styles.weekLabel}>
              <Text style={styles.weekTitle}>
                {t('weekOverview', 'weekLabel').replace('{n}', String(isoWeekNumber(monday)))}
              </Text>
              <Text style={styles.weekRange}>
                {`${shortDate(monday)}–${isoToGerman(addDaysIso(monday, 6))}`}
              </Text>
            </View>
            <FluidPressable
              style={styles.weekButton}
              onPress={() => setMonday(addDaysIso(monday, 7))}
              accessibilityLabel={t('weekOverview', 'nextWeek')}
            >
              <Text style={styles.weekButtonText}>›</Text>
            </FluidPressable>
          </View>
          {monday !== mondayOf(today) && (
            <FluidPressable style={styles.todayButton} onPress={() => setMonday(mondayOf(today))}>
              <Text style={styles.todayButtonText}>{t('weekOverview', 'thisWeek')}</Text>
            </FluidPressable>
          )}
          <Text style={styles.hint}>{t('weekOverview', 'hint')}</Text>
        </View>

        {isLoading ? (
          <ActivityIndicator style={styles.loading} size="large" color={c.tint} />
        ) : loadError ? (
          <Text style={styles.errorText}>{t('weekOverview', 'loadError')}</Text>
        ) : trucks.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>{t('weekOverview', 'empty')}</Text>
          </View>
        ) : (
          trucks.map((truck) => (
            <View key={truck.key} style={styles.truckCard}>
              <Text style={styles.truckTitle}>{truck.label}</Text>
              {truck.drivers.size > 0 && (
                <Text style={styles.truckDrivers}>{[...truck.drivers].join(', ')}</Text>
              )}
              {week.map((day, index) => {
                const items = truck.days[index];
                const isToday = day === today;
                return (
                  <View key={day} style={[styles.dayRow, isToday && styles.dayRowToday]}>
                    <Text style={[styles.dayLabel, isToday && styles.dayLabelToday]}>
                      {`${weekdayNames[index] ?? ''} ${shortDate(day)}`}
                    </Text>
                    <View style={styles.dayItems}>
                      {items.length === 0 ? (
                        <Text style={styles.free}>—</Text>
                      ) : (
                        // Wie in der Excel: zwei nebeneinander, das Frühere links.
                        items.map((item) => (
                          <FluidPressable
                            key={`${item.order.id}-${item.kind}`}
                            style={styles.stop}
                            onPress={() =>
                              router.push({ pathname: '/chef/order/[id]', params: { id: item.order.id } })
                            }
                          >
                            <Text style={styles.stopKind}>
                              {kindLabel[item.kind]} · {orderNrLabel(item.order.orderNr, t)}
                            </Text>
                            <Text style={styles.item} numberOfLines={2}>
                              {placeOf(item)}
                            </Text>
                          </FluidPressable>
                        ))
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          ))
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
    flex: { flex: 1 },
    content: { ...u.column, paddingBottom: Spacing.xl },
    weekCard: { ...u.card, gap: Spacing.xs, marginBottom: Spacing.sm },
    weekRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
    weekButton: {
      width: Layout.minTouch,
      height: Layout.minTouch,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceTertiary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    weekButtonText: { ...Typography.title3, color: c.text },
    weekLabel: { alignItems: 'center', flexShrink: 1 },
    weekTitle: { ...Typography.headline, color: c.text },
    weekRange: { ...Typography.footnote, color: c.textSecondary, fontVariant: ['tabular-nums'] },
    todayButton: { alignSelf: 'center', paddingVertical: Spacing.xs },
    todayButtonText: { ...Typography.subhead, color: c.tint, fontWeight: '600' },
    hint: { ...Typography.footnote, color: c.textSecondary },
    loading: { marginTop: Spacing.lg },
    errorText: { ...Typography.subhead, color: c.danger },
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    truckCard: { ...u.card, marginBottom: Spacing.md },
    truckTitle: { ...Typography.title3, color: c.text },
    truckDrivers: { ...Typography.subhead, color: c.textSecondary, marginBottom: Spacing.xs },
    dayRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    dayRowToday: { backgroundColor: c.surfaceSecondary, borderRadius: Radius.sm },
    dayLabel: { ...Typography.subhead, color: c.textSecondary, width: 72, fontVariant: ['tabular-nums'] },
    dayLabelToday: { color: c.tint, fontWeight: '700' },
    dayItems: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
    stop: {
      flexBasis: '47%',
      flexGrow: 1,
      minWidth: 0,
      paddingVertical: 2,
      paddingHorizontal: Spacing.xs,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceSecondary,
    },
    stopKind: { ...Typography.caption1, color: c.textSecondary, fontWeight: '600' },
    free: { ...Typography.subhead, color: c.textSecondary },
    item: { ...Typography.subhead, color: c.text },
  });
};
