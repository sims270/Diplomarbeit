import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAuth } from '@/app/context/AuthContext';
import { getCarPickerlStatus, getCars, type Car } from '@/app/services/carService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { isoToGerman } from '@/lib/dateFormat';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';

/**
 * Die PKW der Firma — nur wegen des Pickerls. Sie stehen in keiner
 * Tankliste, Umsatzliste oder Fahrer-Auswahl. Aufbau wie die Auflieger
 * (app/chef/trailers/index.tsx), ohne Genehmigungen.
 */
export default function ChefCarsScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, columns } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();

  const [cars, setCars] = useState<Car[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadCars = useCallback(async () => {
    setLoadError(null);

    // Offline gibt es kein JWT für die RLS-Policy.
    if (isOfflineMode) {
      setCars([]);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    try {
      setCars(await getCars());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [isOfflineMode]);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      loadCars();
    }, [loadCars])
  );

  const handleRefresh = () => {
    setIsRefreshing(true);
    loadCars();
  };

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('cars', 'headerSubtitle')} code="CH" />

      <View style={styles.content}>
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {t('cars', 'title')} ({cars.length})
          </Text>
          {!isOfflineMode && (
            <FluidPressable style={styles.addButton} onPress={() => router.push('/chef/cars/new')}>
              <Text style={styles.addButtonText}>{t('cars', 'newButton')}</Text>
            </FluidPressable>
          )}
        </View>

        {isOfflineMode ? (
          <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
        ) : isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadError !== null ? (
          <>
            <Text style={styles.errorText}>{t('cars', 'loadFailed')}</Text>
            {!!loadError && <Text style={styles.errorDetail}>{loadError}</Text>}
          </>
        ) : cars.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>{t('cars', 'emptyState')}</Text>
            <Text style={styles.emptyStateSub}>{t('cars', 'emptyStateSub')}</Text>
          </View>
        ) : (
          <FlatList
            // Auf Laptop/Desktop als Kartenraster; key erzwingt Neuaufbau beim Spaltenwechsel
            key={`grid-${columns}`}
            numColumns={columns}
            columnWrapperStyle={columns > 1 ? styles.gridRow : undefined}
            data={cars}
            keyExtractor={(item) => item.id}
            refreshControl={
              <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />
            }
            renderItem={({ item }) => {
              const pickerl = getCarPickerlStatus(item.pickerlDueDate);
              const pickerlDate = item.pickerlDueDate
                ? isoToGerman(item.pickerlDueDate)
                : t('vehicles', 'notSet');
              return (
                <FluidPressable
                  style={styles.carCard}
                  onPress={() =>
                    router.push({
                      pathname: '/chef/cars/[id]',
                      params: {
                        id: item.id,
                        plate: item.plate,
                        description: item.description,
                        yearBuilt: item.yearBuilt === null ? '' : String(item.yearBuilt),
                        pickerlDueDate: item.pickerlDueDate ?? '',
                        pickerlValidityYears: String(item.pickerlValidityYears),
                      },
                    })
                  }
                >
                  <View style={styles.avatar}>
                    <MaterialIcons name="directions-car" size={22} color={c.onTint} />
                  </View>
                  <View style={styles.info}>
                    <View style={styles.titleRow}>
                      <Text style={styles.plate}>{item.plate}</Text>
                      {pickerl?.isDue && (
                        <View style={styles.dueBadge}>
                          <Text style={styles.dueBadgeText}>
                            {t('vehicles', 'pickerlDueBadge')}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.infoLine} numberOfLines={1}>
                      {[
                        item.description || t('vehicles', 'notSet'),
                        item.yearBuilt ? `${t('vehicles', 'yearLabel')} ${item.yearBuilt}` : null,
                        `${t('vehicles', 'pickerlDueLabel')}: ${pickerlDate}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                  <Text style={styles.editLabel}>{t('vehicles', 'editButton')} ›</Text>
                </FluidPressable>
              );
            }}
          />
        )}
      </View>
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
    backButton: u.backButton,
    backButtonText: u.backButtonText,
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
    addButton: u.smallButton,
    addButtonText: u.smallButtonText,
    loading: {
      marginTop: Spacing.xl,
    },
    errorText: u.errorText,
    errorDetail: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xs - 2,
      fontStyle: 'italic',
    },
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    emptyStateSub: u.emptyStateSubtext,
    gridRow: u.gridRow,
    carCard: {
      ...u.gridItem,
      ...u.card,
      minHeight: 64,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      marginBottom: Spacing.xs,
      ...shadow(1, scheme),
    },
    avatar: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.tintFill,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: Spacing.sm,
    },
    info: {
      flex: 1,
    },
    titleRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    plate: {
      ...Typography.headline,
      color: c.text,
    },
    infoLine: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: 2,
    },
    dueBadge: {
      ...u.badge,
      backgroundColor: c.tintFill,
    },
    dueBadgeText: u.badgeText,
    editLabel: {
      ...Typography.subhead,
      color: c.tint,
      fontWeight: '600',
      paddingLeft: Spacing.xs,
    },
  });
};
