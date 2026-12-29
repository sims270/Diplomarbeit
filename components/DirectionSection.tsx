import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAuth } from '@/app/context/AuthContext';
import { getRevenueTrips, type RevenueTrip } from '@/app/services/revenueListService';
import { DirectionInput } from '@/components/DirectionInput';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { isoToGerman } from '@/lib/dateFormat';
import { plateKey } from '@/lib/plateKey';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

/**
 * Die Umsatzliste aus Sicht des Chefs: Hier trägt er zu jeder erledigten
 * Komplettladung die Richtung ein ("hin", "her", "FR - DE") — dasselbe
 * Prinzip wie die Preise in der Tankliste (components/TankPricesSection.tsx).
 * Nur was in der App steht, landet in jedem Export; in Excel Nachgetragenes
 * ginge beim nächsten Export verloren. Steht im Tankliste-Tab unter den
 * Preisen (app/chef/(tabs)/tank.tsx).
 *
 * Beilader haben in der Liste nur einen Betrag, also hier auch kein
 * Richtungsfeld. Fehlt einer Fahrt der Preis, führt ein Tippen zum Auftrag,
 * wo der Chef ihn in der Rechnung einträgt.
 */

const needsDirection = (trip: RevenueTrip) =>
  trip.cargoType === 'komplett' && !trip.direction.trim();

const isIncomplete = (trip: RevenueTrip) => needsDirection(trip) || trip.price === null;

const formatKm = (km: number | null) => (km === null ? '–' : km.toLocaleString('de-DE'));

export function DirectionSection({
  onMissingCount,
  refreshSignal,
  month,
  selectedPlate,
}: {
  /** Meldet, wie viele Fahrten noch unvollständig sind — steht auf dem Reiter. */
  onMissingCount?: (count: number) => void;
  /** Hochzählen lädt neu (Pull-to-Refresh der ScrollView im Tab). */
  refreshSignal: number;
  /** 'YYYY-MM' — nur Fahrten aus diesem Monat. */
  month: string;
  /** Schlüssel aus lib/plateKey.ts, null = alle Kennzeichen. */
  selectedPlate: string | null;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, columns } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();

  const [trips, setTrips] = useState<RevenueTrip[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [onlyMissing, setOnlyMissing] = useState(true);
  // Wie in der Tankliste: Der Filter richtet sich nach dem Stand beim Laden,
  // sonst verschwände eine Zeile beim Speichern unter dem Finger.
  const [missingAtLoad, setMissingAtLoad] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoadError(null);

    if (isOfflineMode) {
      setTrips([]);
      setIsLoading(false);
      return;
    }

    try {
      const loaded = await getRevenueTrips();
      setTrips(loaded);
      setMissingAtLoad(new Set(loaded.filter(isIncomplete).map((trip) => trip.orderId)));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '');
    } finally {
      setIsLoading(false);
    }
  }, [isOfflineMode]);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      load();
    }, [load])
  );

  useEffect(() => {
    if (refreshSignal === 0) return;
    setIsLoading(true);
    load();
    // Nur auf das Signal reagieren — das Laden beim Fokus übernimmt oben useFocusEffect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  // Monat und Kennzeichen aus der Leiste oben im Tab. Eine Fahrt gehört in den
  // Monat, in dem abgeladen wird (monthDate). Fahrten ohne Lade- und
  // Entladedatum lassen sich keinem Monat zuordnen — sie stehen deshalb in
  // jedem Monat, statt nirgends mehr aufzutauchen.
  const inScope = useMemo(
    () =>
      trips.filter(
        (trip) =>
          (!trip.monthDate || trip.monthDate.startsWith(month)) &&
          (selectedPlate === null ||
            (trip.licensePlate !== null && plateKey(trip.licensePlate) === selectedPlate))
      ),
    [trips, month, selectedPlate]
  );

  const visible = useMemo(
    () =>
      onlyMissing ? inScope.filter((trip) => missingAtLoad.has(trip.orderId)) : inScope,
    [inScope, missingAtLoad, onlyMissing]
  );

  // Kartenraster wie in components/TankPricesSection.tsx
  const rows = useMemo(() => {
    const out: RevenueTrip[][] = [];
    for (let i = 0; i < visible.length; i += columns) out.push(visible.slice(i, i + columns));
    return out;
  }, [visible, columns]);

  const missingCount = inScope.filter(isIncomplete).length;

  useEffect(() => {
    onMissingCount?.(missingCount);
  }, [missingCount, onMissingCount]);

  const handleSaved = (orderId: string, direction: string) =>
    setTrips((prev) =>
      prev.map((trip) => (trip.orderId === orderId ? { ...trip, direction } : trip))
    );

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>{t('chefUmsatzliste', 'title')}</Text>
          <Text style={styles.hint}>{t('chefUmsatzliste', 'hint')}</Text>
        </View>

        <View style={styles.filterRow}>
          <FluidPressable
            style={[styles.filterChip, onlyMissing && styles.filterChipActive]}
            onPress={() => setOnlyMissing(true)}
          >
            <Text style={[styles.filterText, onlyMissing && styles.filterTextActive]}>
              {`${t('chefUmsatzliste', 'filterMissing')} (${missingCount})`}
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.filterChip, !onlyMissing && styles.filterChipActive]}
            onPress={() => setOnlyMissing(false)}
          >
            <Text style={[styles.filterText, !onlyMissing && styles.filterTextActive]}>
              {`${t('chefUmsatzliste', 'filterAll')} (${inScope.length})`}
            </Text>
          </FluidPressable>
        </View>
      </View>

      {isOfflineMode ? (
        <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
      ) : isLoading ? (
        <ActivityIndicator style={styles.loading} color={c.tint} />
      ) : loadError !== null ? (
        <>
          <Text style={styles.errorText}>{t('chefUmsatzliste', 'loadFailed')}</Text>
          {!!loadError && <Text style={styles.errorDetail}>{loadError}</Text>}
        </>
      ) : visible.length === 0 ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateText}>
            {onlyMissing
              ? <><MaterialIcons name="check-circle" size={18} color={c.success} /> {t('chefUmsatzliste', 'emptyMissing')}</>
              : t('chefUmsatzliste', 'emptyAll')}
          </Text>
        </View>
      ) : (
        rows.map((row) => (
          <View key={row[0].orderId} style={columns > 1 ? styles.gridRow : undefined}>
            {row.map((item) => (
              <TripRow
                key={item.orderId}
                trip={item}
                onSaved={handleSaved}
                onOpenOrder={() =>
                  router.push({ pathname: '/chef/order/[id]', params: { id: item.orderId } })
                }
              />
            ))}
          </View>
        ))
      )}
    </View>
  );
}

function TripRow({
  trip,
  onSaved,
  onOpenOrder,
}: {
  trip: RevenueTrip;
  onSaved: (orderId: string, direction: string) => void;
  onOpenOrder: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  const isBeilader = trip.cargoType === 'beilader';
  const complete = !isIncomplete(trip);

  return (
    <View style={[styles.card, complete && styles.cardComplete]}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardDate}>
          {trip.date ? isoToGerman(trip.date) : t('chefUmsatzliste', 'noDate')}
        </Text>
        <Text style={styles.cardPlate}>
          {trip.licensePlate ?? t('chefUmsatzliste', 'noTruck')}
        </Text>
      </View>

      <Text style={styles.cardMeta}>
        {/* Antippen öffnet den Auftrag — so sieht man, welcher es genau war. */}
        <Text
          style={styles.orderLink}
          onPress={onOpenOrder}
          accessibilityRole="link"
        >
          {`${t('chefUmsatzliste', 'orderLabel')} ${trip.orderNr}`}
        </Text>
        {` · ${
          isBeilader
            ? t('chefUmsatzliste', 'beilader')
            : `${formatKm(trip.freightKm)} km · ${formatKm(trip.emptyKm)} ${t('chefUmsatzliste', 'emptyKm')}`
        }`}
      </Text>

      <FluidPressable onPress={onOpenOrder} style={styles.priceLine}>
        {trip.price === null ? (
          <Text style={styles.priceMissing}>
            {t('chefUmsatzliste', 'priceMissing')}
          </Text>
        ) : (
          <Text style={styles.priceValue}>
            {`${t('chefUmsatzliste', 'priceLabel')}: € ${trip.price.toLocaleString('de-DE', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}`}
          </Text>
        )}
      </FluidPressable>

      {!isBeilader && (
        <DirectionInput
          orderId={trip.orderId}
          savedDirection={trip.direction}
          onSaved={(direction) => onSaved(trip.orderId, direction)}
        />
      )}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    section: {
      ...u.column,
      paddingTop: Spacing.lg,
    },
    // Überschrift links, Filter rechts; am Handy untereinander.
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
      gap: Spacing.sm,
      marginBottom: Spacing.md,
    },
    sectionHeading: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 320,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xxs,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
    },
    // Filter als iOS-Pills
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    filterChip: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.surfaceTertiary,
    },
    filterChipActive: {
      backgroundColor: c.tintFill,
    },
    filterText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    filterTextActive: {
      color: c.onTint,
    },
    loading: {
      marginTop: Spacing.lg,
    },
    errorText: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    errorDetail: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xs - 2,
      fontStyle: 'italic',
    },
    emptyState: u.emptyState,
    emptyStateText: {
      ...u.emptyStateSubtext,
      fontWeight: '600',
    },
    gridRow: {
      ...u.gridRow,
      flexDirection: 'row',
    },
    card: {
      ...u.gridItem,
      ...u.card,
      marginBottom: Spacing.sm,
      borderLeftWidth: 4,
      borderLeftColor: c.tintFill,
      ...shadow(1, scheme),
    },
    cardComplete: {
      borderLeftColor: c.success,
    },
    cardHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    cardDate: {
      ...Typography.headline,
      color: c.text,
    },
    cardPlate: {
      ...Typography.footnote,
      fontWeight: '700',
      color: c.tint,
      backgroundColor: c.tintSoft,
      paddingHorizontal: Spacing.xs,
      paddingVertical: 2,
      borderRadius: Radius.sm,
      overflow: 'hidden',
    },
    cardMeta: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
    orderLink: {
      fontWeight: '600',
      color: c.tint,
      textDecorationLine: 'underline',
    },
    priceLine: {
      alignSelf: 'flex-start',
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      marginBottom: Spacing.xs,
    },
    priceValue: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
      fontVariant: ['tabular-nums'],
    },
    priceMissing: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.tint,
    },
  });
};
