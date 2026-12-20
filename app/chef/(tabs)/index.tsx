import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { StatusCard } from '@/components/status-card';
import { Colors, Radius, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useAuth } from '@/app/context/AuthContext';
import { useTranslation } from '@/hooks/use-translation';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { countCarrierInvoicesToReview } from '../../services/carrierInvoiceService';
import { getBilledOrderIds } from '../../services/invoiceService';
import { getAllOrders, type Order, ownOrderTileStatus } from '../../services/orderService';
import {
  type ExternalOrder,
  externalOrderTileStatus,
  getAllExternalOrders,
} from '../../services/externalOrderService';
import {
  ALL_PERIOD,
  formatPeriod,
  isOrderInPeriod,
  TODAY_PERIOD,
} from '@/lib/orderPeriod';
import { DashboardOrders } from '@/components/DashboardOrders';
import { OrderPeriodFilter } from '@/components/OrderPeriodFilter';
import { ReminderGroups } from '@/components/ReminderGroups';
import { type Driver, getDrivers } from '../../services/driverService';
import { refreshReminders, useReminders } from '@/hooks/use-reminders';

export default function ChefDashboardScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t, language } = useTranslation();
  const router = useRouter();
  const { isLoading, isAuthenticated, isOfflineMode } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [externalOrders, setExternalOrders] = useState<ExternalOrder[]>([]);
  // Verrechnete Aufträge für das Abzeichen in der Liste unten.
  const [billedIds, setBilledIds] = useState<Set<string>>(new Set());
  // Hochgeladene Frächter-Rechnungen, die noch zu prüfen sind.
  const [carrierInvoiceCount, setCarrierInvoiceCount] = useState(0);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  // Ohne diesen Merker stünden bei einem Ladefehler alle Kacheln auf 0, und
  // der Chef könnte "nichts offen" nicht von "nicht geladen" unterscheiden.
  const [loadFailed, setLoadFailed] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Kacheln und Auftragsliste zeigen denselben Zeitraum, beim Öffnen den
  // heutigen Tag (siehe lib/orderPeriod.ts).
  const [period, setPeriod] = useState(TODAY_PERIOD);
  const stats = useMemo(() => {
    const own = orders.filter((o) => isOrderInPeriod(o, period));
    // Fremdaufträge zählen in denselben Kacheln wie die eigenen.
    const external = externalOrders.filter((o) => isOrderInPeriod(o, period));
    // Eigene und fremde getrennt: Die Kachel zeigt oben die Summe und
    // darunter beide Arten gleich groß, jede einzeln antippbar.
    const count = (status: 'pending' | 'assigned' | 'completed') => ({
      own: own.filter((o) => ownOrderTileStatus(o) === status).length,
      external: external.filter((o) => externalOrderTileStatus(o) === status).length,
    });
    return {
      pending: count('pending'),
      assigned: count('assigned'),
      completed: count('completed'),
    };
  }, [orders, externalOrders, period]);
  // Tankliste und Umsatzliste haben einen eigenen Tab (app/chef/(tabs)/tank.tsx).

  // Erinnerungen (Service, Pickerl, Genehmigungen, abgelaufene Zugänge)
  // stehen alle hinter dem 🔔-Button im Header. Hier nur die, die heute zum
  // ersten Mal da sind — damit der Chef eine neue sofort sieht, ohne dass
  // das Dashboard von alten zugestellt wird.
  const { reminders, newToday } = useReminders();
  const newReminders = useMemo(
    () => reminders.filter((r) => newToday.has(r.key)),
    [reminders, newToday]
  );

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.replace('/');
    }
  }, [isLoading, isAuthenticated, router]);

  // Für die Fahrernamen in "Aufträge heute". Im Offline-Modus fehlt das
  // JWT, das die Edge Function list-drivers verlangt.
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

  // Auf Fokus statt nur beim Mounten: so zählt die Kachel "erledigt"
  // auch die Aufträge mit, die ein Fahrer gerade abgeschlossen hat.
  // Erinnerungen bei jedem Öffnen neu: Der Kilometerstand wächst durch die
  // Tankungen der Fahrer, auch wenn der Chef die App gar nicht offen hat.
  useFocusEffect(
    useCallback(() => {
      if (isAuthenticated) {
        loadStats();
        loadDrivers();
        refreshReminders();
      }
    }, [isAuthenticated, loadDrivers])
  );
  // Tippen auf eine Kachel öffnet die Auftragsliste mit genau diesen
  // Aufträgen: derselbe Status, derselbe Zeitraum. Die Summe zeigt eigene und
  // fremde, die Hälften darunter nur eine Art.
  type TileStatus = 'pending' | 'assigned' | 'completed';
  const openOrders = (status: TileStatus, kind?: 'own' | 'external') =>
    router.push({
      pathname: '/chef/order',
      params: kind ? { status, period, kind } : { status, period },
    });

  const ordersTitle =
    period === TODAY_PERIOD
      ? t('chefDashboard', 'ordersToday')
      : period === ALL_PERIOD
        ? t('chefDashboard', 'ordersAll')
        : `${t('chefDashboard', 'ordersInPeriod')} · ${formatPeriod(period, language).toUpperCase()}`;

  const loadStats = async () => {
    try {
      setOrders(await getAllOrders());
      setExternalOrders(await getAllExternalOrders());
      // Fehlt das, fehlt nur das Abzeichen bzw. die Zahl am Knopf.
      setBilledIds(await getBilledOrderIds().catch(() => new Set<string>()));
      setCarrierInvoiceCount(await countCarrierInvoicesToReview().catch(() => 0));
      setLoadFailed(false);
    } catch {
      // Das restliche Dashboard bleibt bedienbar, oben steht ein Hinweis.
      setLoadFailed(true);
    }
  };

  const reloadAll = () => {
    loadStats();
    loadDrivers();
    refreshReminders();
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    refreshReminders();
    await Promise.all([loadStats(), loadDrivers()]);
    setIsRefreshing(false);
  };

  // "–" statt 0, solange nicht geladen werden konnte.
  const tileProps = (status: TileStatus) => {
    const split = stats[status];
    const shown = (n: number) => (loadFailed ? '–' : n);
    return {
      count: loadFailed ? '–' : split.own + split.external,
      onPress: () => openOrders(status),
      split: {
        own: {
          count: shown(split.own),
          label: t('chefDashboard', 'splitOwn'),
          onPress: () => openOrders(status, 'own'),
        },
        external: {
          count: shown(split.external),
          label: t('chefDashboard', 'splitExternal'),
          onPress: () => openOrders(status, 'external'),
        },
      },
    };
  };

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={c.tint} />
      </View>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return (
    <View style={styles.container}>
      <Header
        title="TRANSLOG PRO"
        subtitle={t('chefDashboard', 'headerSubtitle')}
        code="CH"
      />

      <ScrollView
        style={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={c.tint} />
        }
      >
        {/* Die Fahrerverwaltung erreicht der Chef über den 👤-Button im
            Header (components/header.tsx) — hier stand sie doppelt. */}
        <View style={styles.monthBar}>
          <OrderPeriodFilter period={period} onChange={setPeriod} />
        </View>

        {loadFailed && (
          <FluidPressable
            style={styles.errorBanner}
            onPress={reloadAll}
            accessibilityRole="button"
          >
            <Text style={styles.errorBannerText}>
              {t('common', 'loadFailed')}{' '}
              <Text style={styles.errorBannerAction}>{t('common', 'retry')}</Text>
            </Text>
          </FluidPressable>
        )}

        <View style={styles.statusContainer}>
          <StatusCard
            {...tileProps('pending')}
            label={t('chefDashboard', 'statusOpen')}
            color={Colors.ui.orange}
          />
          <StatusCard
            {...tileProps('assigned')}
            label={t('chefDashboard', 'statusAssigned')}
            color={Colors.ui.blue}
          />
          <StatusCard
            {...tileProps('completed')}
            label={t('chefDashboard', 'statusCompleted')}
            color={Colors.ui.green}
          />
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{ordersTitle}</Text>
            <View style={styles.sectionHeaderButtons}>
              <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/order')}>
                <Text style={styles.addButtonText}>{t('chefDashboard', 'addOrderButton')}</Text>
              </FluidPressable>
              <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/external-order')}>
                <Text style={styles.addButtonText}>{t('chefDashboard', 'externalOrderButton')}</Text>
              </FluidPressable>
              <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/invoices')}>
                <Text style={styles.addButtonText}>{t('invoices', 'dashboardButton')}</Text>
              </FluidPressable>
              <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/carrier-invoices')}>
                <Text style={styles.addButtonText}>
                  {t('carrierInvoices', 'title')}
                  {carrierInvoiceCount > 0 ? ` (${carrierInvoiceCount})` : ''}
                </Text>
              </FluidPressable>
            </View>
          </View>
          {/* key: Beim Wechsel des Zeitraums beginnt die Liste wieder oben. */}
          <DashboardOrders
            key={period}
            orders={orders}
            externalOrders={externalOrders}
            drivers={drivers}
            period={period}
            billedIds={billedIds}
          />
        </View>

        {/* Neue Erinnerungen ganz unten — Aufträge und Rechnungen bleiben
            oben, wo der Chef täglich hinschaut. */}
        {newReminders.length > 0 && (
          <View style={styles.reminders}>
            <ReminderGroups
              reminders={newReminders}
              variant="compact"
              onChanged={refreshReminders}
            />
          </View>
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
    loadingContainer: {
      ...u.screen,
      justifyContent: 'center',
      alignItems: 'center',
    },
    content: {
      flex: 1,
    },
    monthBar: {
      ...u.inset,
      marginTop: Spacing.md,
    },
    errorBanner: {
      ...u.inset,
      marginTop: Spacing.md,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderRadius: Radius.md,
      backgroundColor: c.dangerSoft,
    },
    errorBannerText: {
      ...Typography.subhead,
      color: c.danger,
    },
    errorBannerAction: {
      fontWeight: '700',
      textDecorationLine: 'underline',
    },
    statusContainer: {
      ...u.inset,
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.sm,
      paddingVertical: Spacing.lg,
    },
    reminders: {
      ...u.inset,
      paddingBottom: Spacing.xl,
    },
    section: {
      ...u.inset,
      paddingBottom: Spacing.xl,
    },
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    sectionTitle: {
      ...Typography.title2,
      color: c.text,
    },
    sectionHeaderButtons: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    addButton: u.smallButton,
    addButtonText: u.smallButtonText,
  });
};
