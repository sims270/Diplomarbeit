import { useAuth } from '@/app/context/AuthContext';
import { computeStatistics, getStatisticsData, type StatisticsData } from '@/app/services/statisticsService';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { OrderPeriodFilter } from '@/components/OrderPeriodFilter';
import { Colors, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { currentYear, isDateInPeriod, periodKind } from '@/lib/orderPeriod';
import { useFocusEffect } from 'expo-router';
import { type ComponentProps, useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

// Eigene Aufträge in der Farbe der App, Fremdaufträge im Blau von "zugewiesen".
const EXTERNAL_COLOR = Colors.ui.blue;

type IconName = ComponentProps<typeof MaterialIcons>['name'];

/**
 * Tab "Auswertung" des Chefs: Umsatz, Kilometer, Gewinn der Fremdaufträge
 * und Dieselkosten für einen Zeitraum. Die Zahlen rechnet
 * app/services/statisticsService.ts nach denselben Regeln wie die
 * Excel-Listen. Die Balken sind einfache Views — keine Diagramm-Bibliothek,
 * damit es im Web, am Handy und im Dark Mode gleich aussieht.
 */
export default function ChefStatisticsScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t, language } = useTranslation();
  const { isAuthenticated } = useAuth();

  // Standard: das laufende Jahr — ein Monat ist für Kunden und LKW zu kurz.
  const [period, setPeriod] = useState(currentYear);
  const [data, setData] = useState<StatisticsData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Angetippte Zeile in Verlauf bzw. Kundenliste: zeigt darunter die Details.
  const [openTimeline, setOpenTimeline] = useState<string | null>(null);
  const [openCustomer, setOpenCustomer] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      setData(await getStatisticsData());
    } catch {
      setLoadError(true);
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  // Beim Öffnen des Tabs neu laden: Inzwischen erledigte Aufträge sollen mitzählen.
  useFocusEffect(
    useCallback(() => {
      if (isAuthenticated) load();
    }, [isAuthenticated, load]),
  );

  const kind = periodKind(period);
  const stats = useMemo(() => {
    if (!data) return null;
    // Ohne Datum stünde ein Auftrag sonst in jedem Zeitraum.
    const inPeriod = (date: string) => !!date && isDateInPeriod(date, period);
    return computeStatistics(data, inPeriod, kind === 'year' ? 'month' : kind === 'all' ? 'year' : null);
  }, [data, period, kind]);

  const locale = language === 'en' ? 'en-GB' : 'de-AT';
  const euro = (value: number) =>
    value.toLocaleString(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const euroCents = (value: number) =>
    value.toLocaleString(locale, {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const number = (value: number) => Math.round(value).toLocaleString(locale);

  // Beim Jahr alle zwölf Monate, auch leere — sonst fehlen Lücken im Verlauf.
  const timeline = useMemo(() => {
    if (!stats) return [];
    if (kind !== 'year') return stats.timeline;
    return Array.from({ length: 12 }, (_, i) => {
      const key = `${period}-${String(i + 1).padStart(2, '0')}`;
      return stats.timeline.find((entry) => entry.key === key) ?? { key, own: 0, external: 0 };
    });
  }, [stats, kind, period]);

  const timelineLabel = (key: string) => {
    if (key.length === 4) return key;
    const [year, month] = key.split('-').map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString(locale, { month: 'short' });
  };

  const renderContent = () => {
    if (loadError) return <Text style={styles.errorText}>{t('statistics', 'loadFailed')}</Text>;
    if (!stats) return <ActivityIndicator style={styles.loading} color={c.tint} />;
    if (stats.ordersOwn + stats.ordersExternal === 0 && stats.fuelCost === 0) {
      return <Text style={styles.emptyText}>{t('statistics', 'empty')}</Text>;
    }

    const maxTimeline = Math.max(1, ...timeline.map((e) => e.own + e.external));
    // Bester Monat bzw. bestes Jahr — nur, wenn es überhaupt Umsatz gibt.
    const best = timeline.reduce<{ key: string; total: number } | null>((top, e) => {
      const total = e.own + e.external;
      return total > 0 && (!top || total > top.total) ? { key: e.key, total } : top;
    }, null);
    const totalRevenue = stats.revenueOwn + stats.revenueExternal;
    const percent = (part: number) =>
      `${totalRevenue > 0 ? ((part / totalRevenue) * 100).toLocaleString(locale, { maximumFractionDigits: 1 }) : 0} %`;
    const maxCustomer = Math.max(1, ...stats.customers.map((e) => e.revenue));
    const maxPlate = Math.max(1, ...stats.plates.map((e) => e.revenue));

    return (
      <>
        {/* Kennzahlen */}
        <View style={styles.tiles}>
          <Tile
            styles={styles}
            icon="euro"
            label={t('statistics', 'revenue')}
            value={euro(stats.revenueOwn + stats.revenueExternal)}
            sub={`${t('statistics', 'own')} ${euro(stats.revenueOwn)} · ${t('statistics', 'external')} ${euro(stats.revenueExternal)}`}
          />
          <Tile
            styles={styles}
            icon="local-shipping"
            label={t('statistics', 'orders')}
            value={number(stats.ordersOwn + stats.ordersExternal)}
            sub={`${t('statistics', 'own')} ${stats.ordersOwn} · ${t('statistics', 'external')} ${stats.ordersExternal}`}
          />
          <Tile
            styles={styles}
            icon="calculate"
            label={t('statistics', 'average')}
            value={stats.pricedOrders > 0 ? euro(totalRevenue / stats.pricedOrders) : '—'}
            sub={t('statistics', 'averageHint')}
          />
          <Tile
            styles={styles}
            icon="speed"
            label={t('statistics', 'perKm')}
            value={stats.revenuePerKm === null ? '—' : euroCents(stats.revenuePerKm)}
            sub={t('statistics', 'perKmHint')}
          />
          <Tile
            styles={styles}
            icon="trending-down"
            label={t('statistics', 'emptyShare')}
            value={
              stats.emptyShare === null
                ? '—'
                : `${(stats.emptyShare * 100).toLocaleString(locale, { maximumFractionDigits: 1 })} %`
            }
            sub={t('statistics', 'emptyShareHint')}
          />
          <Tile
            styles={styles}
            icon="trending-up"
            label={t('statistics', 'externalProfit')}
            value={euro(stats.externalProfit)}
            sub={t('statistics', 'externalProfitHint')}
          />
          <Tile
            styles={styles}
            icon="local-gas-station"
            label={t('statistics', 'fuelCost')}
            value={euro(stats.fuelCost)}
            sub={t('statistics', 'fuelCostHint')}
          />
        </View>

        {stats.missingPrices > 0 || stats.missingFuelPrices > 0 ? (
          <View style={styles.hintBox}>
            {stats.missingPrices > 0 ? (
              <Text style={styles.hintText}>
                {stats.missingPrices === 1
                  ? t('statistics', 'missingPricesOne')
                  : t('statistics', 'missingPrices').replace('{count}', String(stats.missingPrices))}
              </Text>
            ) : null}
            {stats.missingFuelPrices > 0 ? (
              <Text style={styles.hintText}>
                {stats.missingFuelPrices === 1
                  ? t('statistics', 'missingFuelOne')
                  : t('statistics', 'missingFuel').replace('{count}', String(stats.missingFuelPrices))}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.pair}>
          {/* Verlauf: nur bei Jahr (Monate) und Alle (Jahre) */}
          {timeline.length > 0 ? (
            <View style={styles.pairItem}>
              <Text style={styles.sectionTitle}>
                {t('statistics', kind === 'all' ? 'timelineYear' : 'timelineMonth')}
              </Text>
              <View style={styles.card}>
                <View style={styles.legend}>
                  <View style={[styles.legendDot, { backgroundColor: c.tintFill }]} />
                  <Text style={styles.legendText}>{t('statistics', 'own')}</Text>
                  <View style={[styles.legendDot, { backgroundColor: EXTERNAL_COLOR }]} />
                  <Text style={styles.legendText}>{t('statistics', 'external')}</Text>
                </View>
                {best ? (
                  <Text style={styles.bestText}>
                    ★ {t('statistics', kind === 'all' ? 'bestYear' : 'bestMonth')}: {timelineLabel(best.key)}{' '}
                    · {euro(best.total)}
                  </Text>
                ) : null}
                {timeline.map((entry) => (
                  <FluidPressable
                    key={entry.key}
                    onPress={() => setOpenTimeline((open) => (open === entry.key ? null : entry.key))}
                  >
                    <View style={styles.barRow}>
                      <Text style={[styles.barLabelShort, best?.key === entry.key && styles.bestLabel]}>
                        {timelineLabel(entry.key)}
                      </Text>
                      <View style={styles.barTrack}>
                        <View
                          style={[
                            styles.barFill,
                            { width: `${(entry.own / maxTimeline) * 100}%`, backgroundColor: c.tintFill },
                          ]}
                        />
                        <View
                          style={[
                            styles.barFill,
                            {
                              width: `${(entry.external / maxTimeline) * 100}%`,
                              backgroundColor: EXTERNAL_COLOR,
                            },
                          ]}
                        />
                      </View>
                      <Text style={[styles.barValue, best?.key === entry.key && styles.bestLabel]}>
                        {euro(entry.own + entry.external)}
                      </Text>
                    </View>
                    {openTimeline === entry.key ? (
                      <Text style={styles.detailText}>
                        {`${t('statistics', 'own')} ${euro(entry.own)} · ${t('statistics', 'external')} ${euro(entry.external)}`}
                      </Text>
                    ) : null}
                  </FluidPressable>
                ))}
                <Text style={styles.tapHint}>{t('statistics', 'tapHint')}</Text>
              </View>
            </View>
          ) : null}

          <View style={styles.pairItem}>
            <Text style={styles.sectionTitle}>{t('statistics', 'customers')}</Text>
            <View style={styles.card}>
              {stats.customers.length === 0 ? (
                <Text style={styles.noData}>{t('statistics', 'noData')}</Text>
              ) : (
                stats.customers.map((entry) => (
                  <FluidPressable
                    key={entry.name}
                    style={styles.barBlock}
                    onPress={() => setOpenCustomer((open) => (open === entry.name ? null : entry.name))}
                  >
                    <View style={styles.barHead}>
                      <Text style={styles.barName} numberOfLines={1}>
                        {entry.name}
                      </Text>
                      <Text style={styles.barValue}>{euro(entry.revenue)}</Text>
                    </View>
                    <View style={styles.barTrack}>
                      <View
                        style={[
                          styles.barFill,
                          { width: `${(entry.revenue / maxCustomer) * 100}%`, backgroundColor: c.tintFill },
                        ]}
                      />
                    </View>
                    {openCustomer === entry.name ? (
                      <Text style={styles.detailText}>
                        {(entry.orders === 1
                          ? t('statistics', 'customerDetailOne')
                          : t('statistics', 'customerDetail')
                        )
                          .replace('{count}', String(entry.orders))
                          .replace('{average}', euro(entry.revenue / entry.orders))
                          .replace('{share}', percent(entry.revenue))}
                      </Text>
                    ) : null}
                  </FluidPressable>
                ))
              )}
              {stats.customers.length > 0 ? (
                <Text style={styles.tapHint}>{t('statistics', 'tapHint')}</Text>
              ) : null}
            </View>
          </View>
        </View>

        {/* Pro LKW: eigene Aufträge und Tankungen je Kennzeichen */}
        <Text style={styles.sectionTitle}>{t('statistics', 'plates')}</Text>
        <View style={styles.card}>
          {stats.plates.length === 0 ? (
            <Text style={styles.noData}>{t('statistics', 'noData')}</Text>
          ) : (
            stats.plates.map((entry, index) => (
              <View key={entry.plate} style={[styles.plateRow, index > 0 && styles.plateRowBorder]}>
                <View style={styles.barHead}>
                  <Text style={styles.barName}>{entry.label}</Text>
                  <Text style={styles.barValue}>{euro(entry.revenue)}</Text>
                </View>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      { width: `${(entry.revenue / maxPlate) * 100}%`, backgroundColor: c.tintFill },
                    ]}
                  />
                </View>
                <Text style={styles.plateMeta}>
                  {[
                    `${t('statistics', 'plateFreightKm')} ${number(entry.freightKm)}`,
                    `${t('statistics', 'plateEmptyKm')} ${number(entry.emptyKm)}`,
                    entry.revenuePerKm === null ? null : `${euroCents(entry.revenuePerKm)}/km`,
                    `${t('statistics', 'plateFuel')} ${euro(entry.fuel)}`,
                    `${t('statistics', 'plateNet')} ${euro(entry.revenue - entry.fuel)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
            ))
          )}
        </View>
      </>
    );
  };

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('statistics', 'headerSubtitle')} code="CH" />
      <ScrollView
        style={styles.flex}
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
        <OrderPeriodFilter period={period} onChange={setPeriod} />
        {renderContent()}
      </ScrollView>
    </View>
  );
}

function Tile({
  styles,
  icon,
  label,
  value,
  sub,
}: {
  styles: ReturnType<typeof createStyles>;
  icon: IconName;
  label: string;
  value: string;
  sub: string;
}) {
  const { c } = useAppTheme();
  return (
    <View style={styles.tile}>
      <View style={styles.tileHead}>
        <View style={styles.tileIcon}>
          <MaterialIcons name={icon} size={18} color={c.tint} />
        </View>
        <Text style={styles.tileLabel} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={styles.tileSub}>{sub}</Text>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    flex: { flex: 1 },
    content: u.column,
    pair: u.pair,
    pairItem: u.pairItem,
    loading: { marginTop: Spacing.xl },
    errorText: u.errorText,
    emptyText: {
      ...Typography.callout,
      color: c.textSecondary,
      textAlign: 'center',
      marginTop: Spacing.xl,
    },
    sectionTitle: u.sectionTitle,
    card: { ...u.card, marginBottom: Spacing.sm },
    tiles: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.sm,
      marginTop: Spacing.sm,
    },
    tile: {
      ...u.card,
      flexGrow: 1,
      flexBasis: 160,
      minWidth: 150,
    },
    tileHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    tileIcon: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: c.tintSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tileLabel: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      flexShrink: 1,
    },
    bestText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
      marginBottom: Spacing.sm,
    },
    bestLabel: {
      color: c.tint,
      fontWeight: '700',
    },
    detailText: {
      ...Typography.caption1,
      color: c.textSecondary,
      marginTop: -Spacing.xxs,
      marginBottom: Spacing.xs,
      marginLeft: 0,
    },
    tapHint: {
      ...Typography.caption2,
      color: c.textTertiary,
      marginTop: Spacing.xxs,
    },
    tileValue: {
      ...Typography.title2,
      color: c.text,
      marginVertical: Spacing.xxs,
    },
    tileSub: {
      ...Typography.caption1,
      color: c.textSecondary,
    },
    hintBox: {
      marginTop: Spacing.sm,
      padding: Spacing.sm,
      borderRadius: Radius.md,
      backgroundColor: c.tintSoft,
      gap: Spacing.xxs,
    },
    hintText: {
      ...Typography.footnote,
      color: c.text,
    },
    legend: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.sm,
    },
    legendDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    legendText: {
      ...Typography.caption1,
      color: c.textSecondary,
      marginRight: Spacing.sm,
    },
    barRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    barLabelShort: {
      ...Typography.caption1,
      color: c.textSecondary,
      width: 40,
    },
    barTrack: {
      flex: 1,
      flexDirection: 'row',
      height: 12,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceSecondary,
      overflow: 'hidden',
    },
    barFill: {
      height: '100%',
    },
    barValue: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.text,
      minWidth: 72,
      textAlign: 'right',
    },
    barBlock: {
      marginBottom: Spacing.sm,
    },
    barHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.xxs,
    },
    barName: {
      ...Typography.callout,
      color: c.text,
      flexShrink: 1,
    },
    noData: {
      ...Typography.footnote,
      color: c.textSecondary,
    },
    plateRow: {
      paddingVertical: Spacing.sm,
    },
    plateRowBorder: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    plateMeta: {
      ...Typography.caption1,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
  });
};
