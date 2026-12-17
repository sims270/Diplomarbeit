import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { DirectionSection } from '@/components/DirectionSection';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { TankPricesSection } from '@/components/TankPricesSection';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useAuth } from '@/app/context/AuthContext';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showToast } from '@/lib/alert';
import { useRouter } from 'expo-router';
import { type ComponentProps, useEffect, useState } from 'react';
import { exportList, INVALID_YEAR, type ListKind } from '../../services/listExportService';
import { describeSavedFile, LISTS_FOLDER_KEY } from '@/lib/folderSave';
import {
  chooseRememberedFolder,
  getRememberedFolderName,
  SaveCancelledError,
  supportsRememberedFolder,
} from '@/lib/rememberedFile';
import { getVehicles } from '../../services/licensePlateService';
import { plateKey } from '@/lib/plateKey';

import { currentMonth } from '@/lib/month';
import { MonthPicker } from '@/components/MonthPicker';

type ListTab = 'prices' | 'directions';

// Listen-Tab des Chefs, von oben nach unten: Filter für Monat und Kennzeichen,
// die drei Excel-Exporte und darunter in zwei Reitern, was noch einzutragen
// ist — Tankpreise oder Richtungen.
export default function ChefTankTabScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const { isLoading, isAuthenticated } = useAuth();
  // Pull-to-Refresh lädt beide Abschnitte neu.
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Standardmäßig der laufende Monat; zurückblättern geht beliebig weit.
  const [month, setMonth] = useState(currentMonth);
  const [selectedPlate, setSelectedPlate] = useState<string | null>(null);
  const [plates, setPlates] = useState<string[]>([]);

  const [activeTab, setActiveTab] = useState<ListTab>('prices');
  // Was in jedem Reiter noch fehlt — steht als Zahl auf dem Reiter.
  const [missingPrices, setMissingPrices] = useState(0);
  const [missingDirections, setMissingDirections] = useState(0);

  // Auswahl aus den Fahrzeugen: Jedes Kennzeichen aus einer Tankung legt der
  // Trigger dort an (20260911110000_add_fleet_to_license_plates.sql).
  // Ausgeflottete bleiben drin — ihre alten Monate sollen filterbar bleiben.
  useEffect(() => {
    getVehicles()
      .then((vehicles) => setPlates(vehicles.map((vehicle) => vehicle.plate)))
      .catch(() => setPlates([]));
  }, [refreshSignal]);

  // Je Jahr eine eigene Excel-Datei je Liste (app/services/listExportService.ts).
  // Standard ist das laufende Jahr; im Jänner lässt sich so noch die Liste
  // des Vorjahres fertig machen.
  const [exportYear, setExportYear] = useState(() => new Date().getFullYear());
  // Welche Liste gerade exportiert wird — null, wenn keine.
  const [exportingKind, setExportingKind] = useState<ListKind | null>(null);
  // Gewählter Listen-Ordner auf diesem Laptop; null, solange keiner gewählt
  // ist oder der Browser das nicht kann.
  const [listsFolder, setListsFolder] = useState<string | null>(null);

  useEffect(() => {
    getRememberedFolderName(LISTS_FOLDER_KEY).then(setListsFolder);
  }, []);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.replace('/');
    }
  }, [isLoading, isAuthenticated, router]);

  // Direkt aus dem Klick heraus: Ordner-Dialog und Erlaubnisabfrage zeigt der
  // Browser nur unmittelbar nach einer Nutzeraktion (lib/rememberedFile.ts).
  const handleExport = async (kind: ListKind) => {
    setExportingKind(kind);
    try {
      const saved = await exportList(kind, exportYear);
      if (saved.savedTo === 'folder') {
        // Beim ersten Export wurde der Ordner eben erst gewählt.
        getRememberedFolderName(LISTS_FOLDER_KEY).then(setListsFolder);
      }
      showToast(describeSavedFile(saved, t('savedFile', 'savedToFolder'), t('savedFile', 'downloaded')));
    } catch (error) {
      // Dialog weggeklickt — der Chef weiß, dass er abgebrochen hat.
      if (error instanceof SaveCancelledError) return;
      const message = error instanceof Error ? error.message : '';
      // INVALID_YEAR kann nur bei einem Programmfehler kommen: dann die
      // allgemeine Meldung statt der Kennung.
      showAlert(
        t('common', 'error'),
        message && message !== INVALID_YEAR ? message : t('chefDashboard', 'exportTanklisteError')
      );
    } finally {
      setExportingKind(null);
    }
  };

  const handleChooseListsFolder = async () => {
    try {
      setListsFolder(await chooseRememberedFolder(LISTS_FOLDER_KEY));
    } catch (error) {
      if (error instanceof SaveCancelledError) return;
      showAlert(t('common', 'error'), error instanceof Error ? error.message : '');
    }
  };

  // Ab 2026 (Start der App) bis ins nächste Jahr, für Fahrten, die schon
  // für Jänner geplant sind.
  const currentYear = new Date().getFullYear();
  const exportYears = Array.from(
    { length: Math.max(1, currentYear + 1 - 2026 + 1) },
    (_, i) => 2026 + i
  );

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

  const tabs: { key: ListTab; label: string; missing: number }[] = [
    { key: 'prices', label: t('chefDashboard', 'listTabPrices'), missing: missingPrices },
    { key: 'directions', label: t('chefDashboard', 'listTabDirections'), missing: missingDirections },
  ];

  return (
    <View style={styles.container}>
      <Header
        title="TRANSLOG PRO"
        subtitle={t('chefTankliste', 'headerSubtitle')}
        code="CH"
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          style={styles.flex}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={false}
              onRefresh={() => setRefreshSignal((n) => n + 1)}
            />
          }
        >
          <MonthPlateFilter
            month={month}
            onMonthChange={setMonth}
            plates={plates}
            selectedPlate={selectedPlate}
            onPlateChange={setSelectedPlate}
          />

          <View style={styles.exports}>
            <Text style={styles.exportsTitle}>{t('chefDashboard', 'exportsTitle')}</Text>
            <View style={styles.exportOptions}>
              <View style={styles.plateRow}>
                <Text style={styles.exportOptionLabel}>{t('savedFile', 'yearLabel')}</Text>
                {exportYears.map((year) => {
                  const isActive = year === exportYear;
                  return (
                    <FluidPressable
                      key={year}
                      style={[styles.plateChip, isActive && styles.plateChipActive]}
                      onPress={() => setExportYear(year)}
                    >
                      <Text style={[styles.plateChipText, isActive && styles.plateChipTextActive]}>
                        {year}
                      </Text>
                    </FluidPressable>
                  );
                })}
              </View>
              {/* Nur wo der Browser in einen Ordner schreiben kann (Edge,
                  Chrome am Computer). Sonst geht der Export in "Downloads". */}
              {supportsRememberedFolder() && (
                <View style={styles.exportFileRow}>
                  <Text style={styles.exportFileText} numberOfLines={1}>
                    <MaterialIcons name="folder" size={14} />{' '}
                    {listsFolder
                      ? `${listsFolder}/${exportYear}`
                      : t('chefDashboard', 'exportNoFileShort')}
                  </Text>
                  <FluidPressable onPress={handleChooseListsFolder} disabled={exportingKind !== null}>
                    <Text style={styles.exportFileLink}>{t('chefDashboard', 'exportChangeShort')}</Text>
                  </FluidPressable>
                </View>
              )}
            </View>
            <View style={styles.exportGrid}>
              <ExportTile
                icon="local-gas-station"
                title={t('chefDashboard', 'exportTanklisteName')}
                description={t('chefDashboard', 'exportTanklisteDescription')}
                isExporting={exportingKind === 'tankliste'}
                disabled={exportingKind !== null}
                onExport={() => handleExport('tankliste')}
              />
              <ExportTile
                icon="bar-chart"
                title={t('chefDashboard', 'exportUmsatzlisteName')}
                description={t('chefDashboard', 'exportUmsatzlisteDescription')}
                isExporting={exportingKind === 'umsatzliste'}
                disabled={exportingKind !== null}
                onExport={() => handleExport('umsatzliste')}
              />
              <ExportTile
                icon="calendar-view-week"
                title={t('chefDashboard', 'exportUmsatzliste2Name')}
                description={t('chefDashboard', 'exportUmsatzliste2Description')}
                isExporting={exportingKind === 'umsatzliste2'}
                disabled={exportingKind !== null}
                onExport={() => handleExport('umsatzliste2')}
                openLabel={t('chefDashboard', 'exportUmsatzliste2Open')}
                onOpen={() => router.push('/chef/week')}
              />
              <ExportTile
                icon="trending-up"
                title={t('chefDashboard', 'exportGewinnlisteName')}
                description={t('chefDashboard', 'exportGewinnlisteDescription')}
                isExporting={exportingKind === 'gewinnliste'}
                disabled={exportingKind !== null}
                onExport={() => handleExport('gewinnliste')}
              />
              <ExportTile
                icon="euro"
                title={t('chefDashboard', 'exportReisekostenName')}
                description={t('chefDashboard', 'exportReisekostenDescription')}
                isExporting={exportingKind === 'reisekosten'}
                disabled={exportingKind !== null}
                onExport={() => handleExport('reisekosten')}
                openLabel={t('chefDashboard', 'exportReisekostenOpen')}
                onOpen={() => router.push('/chef/travel-costs')}
              />
            </View>
          </View>

          <View style={styles.tabs}>
            {tabs.map((tab) => {
              const isActive = tab.key === activeTab;
              return (
                <FluidPressable
                  key={tab.key}
                  style={[styles.tab, isActive && styles.tabActive]}
                  onPress={() => setActiveTab(tab.key)}
                >
                  <Text style={[styles.tabText, isActive && styles.tabTextActive]} numberOfLines={1}>
                    {tab.label}
                  </Text>
                  {tab.missing > 0 && (
                    <View style={styles.tabBadge}>
                      <Text style={styles.tabBadgeText}>{tab.missing}</Text>
                    </View>
                  )}
                </FluidPressable>
              );
            })}
          </View>

          {/* Beide bleiben geladen: So stimmen die Zahlen auf den Reitern, und
              halb getippte Preise gehen beim Wechseln nicht verloren. */}
          <View style={activeTab === 'prices' ? undefined : styles.hidden}>
            <TankPricesSection
              refreshSignal={refreshSignal}
              month={month}
              selectedPlate={selectedPlate}
              onMissingCount={setMissingPrices}
            />
          </View>
          <View style={activeTab === 'directions' ? undefined : styles.hidden}>
            <DirectionSection
              refreshSignal={refreshSignal}
              month={month}
              selectedPlate={selectedPlate}
              onMissingCount={setMissingDirections}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * Monat (‹ September 2026 ›) und Kennzeichen für beide Listen. Über den
 * laufenden Monat hinaus lässt sich nicht blättern — da gibt es noch nichts.
 */
function MonthPlateFilter({
  month,
  onMonthChange,
  plates,
  selectedPlate,
  onPlateChange,
}: {
  month: string;
  onMonthChange: (month: string) => void;
  plates: string[];
  selectedPlate: string | null;
  onPlateChange: (plate: string | null) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  return (
    <View style={styles.filterBar}>
      <View style={styles.filterCard}>
        <View style={styles.filterMonth}>
          <MonthPicker month={month} onChange={onMonthChange} />
        </View>

        <ScrollView
          horizontal
          style={styles.flexShrink}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.plateRow}
        >
          {[null, ...plates].map((plate) => {
            const key = plate === null ? null : plateKey(plate);
            const isActive = key === selectedPlate;
            return (
              <FluidPressable
                key={key ?? 'all'}
                style={[styles.plateChip, isActive && styles.plateChipActive]}
                onPress={() => onPlateChange(key)}
              >
                <Text style={[styles.plateChipText, isActive && styles.plateChipTextActive]}>
                  {plate ?? t('chefTankliste', 'filterPlateAll')}
                </Text>
              </FluidPressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

/** Eine Excel-Liste: wofür sie ist und der Export-Button. */
function ExportTile({
  icon,
  title,
  description,
  isExporting,
  disabled,
  onExport,
  openLabel,
  onOpen,
}: {
  icon: ComponentProps<typeof MaterialIcons>['name'];
  title: string;
  description: string;
  isExporting: boolean;
  /** Eine andere Liste wird gerade exportiert. */
  disabled: boolean;
  onExport: () => void;
  /** Optional ein zweiter Knopf, etwa zum Prüfen der Werte vor dem Export. */
  openLabel?: string;
  onOpen?: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();

  return (
    <View style={styles.exportTile}>
      <View style={styles.exportHead}>
        <View style={styles.exportIcon}>
          <MaterialIcons name={icon} size={22} color={c.tint} />
        </View>
        <View style={styles.exportHeadText}>
          <Text style={styles.exportTitle} numberOfLines={1}>{title}</Text>
          <Text style={styles.exportDescription} numberOfLines={2}>{description}</Text>
        </View>
      </View>

      <FluidPressable
        style={[styles.exportButton, disabled && styles.exportButtonDisabled]}
        onPress={onExport}
        disabled={disabled}
      >
        {isExporting ? (
          <ActivityIndicator size="small" color={c.onTint} />
        ) : (
          <>
            <MaterialIcons name="file-download" size={18} color={c.onTint} />
            <Text style={styles.exportButtonText}>{t('chefDashboard', 'exportButton')}</Text>
          </>
        )}
      </FluidPressable>

      {onOpen && openLabel ? (
        <FluidPressable style={styles.exportOpenButton} onPress={onOpen}>
          <MaterialIcons name="edit" size={18} color={c.tint} />
          <Text style={styles.exportOpenButtonText}>{openLabel}</Text>
        </FluidPressable>
      ) : null}

    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, isTablet, isDesktop } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    loadingContainer: {
      ...u.screen,
      justifyContent: 'center',
      alignItems: 'center',
    },
    flex: {
      flex: 1,
    },
    flexShrink: {
      flexShrink: 1,
      minWidth: 0,
    },
    hidden: {
      display: 'none',
    },
    filterBar: {
      ...u.column,
      paddingBottom: 0,
    },
    filterCard: {
      ...u.card,
      flexDirection: isDesktop ? 'row' : 'column',
      alignItems: isDesktop ? 'center' : 'stretch',
      gap: isDesktop ? Spacing.lg : Spacing.xs,
    },
    filterMonth: {
      width: isDesktop ? 280 : undefined,
      // Der Monatswähler bringt seinen eigenen Abstand nach unten mit.
      marginBottom: isDesktop ? -Spacing.sm : 0,
    },
    plateRow: {
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    plateChip: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.surfaceTertiary,
    },
    plateChipActive: {
      backgroundColor: c.tintFill,
    },
    plateChipText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    plateChipTextActive: {
      color: c.onTint,
    },
    exports: {
      ...u.inset,
      marginTop: Spacing.lg,
    },
    exportsTitle: {
      ...u.sectionTitle,
      marginTop: 0,
    },
    // Laptop: vier nebeneinander, Tablet: zwei mal zwei, Handy: untereinander.
    exportGrid: {
      flexDirection: isTablet ? 'row' : 'column',
      flexWrap: isTablet && !isDesktop ? 'wrap' : 'nowrap',
      gap: Spacing.sm,
    },
    exportTile: {
      ...u.card,
      flexGrow: isTablet ? 1 : 0,
      flexBasis: isDesktop ? 0 : isTablet ? '45%' : 'auto',
      minWidth: 0,
      gap: Spacing.sm,
    },
    exportHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    exportIcon: {
      width: 44,
      height: 44,
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.tintSoft,
    },
    exportHeadText: {
      flex: 1,
      minWidth: 0,
    },
    exportTitle: {
      ...Typography.headline,
      color: c.text,
    },
    exportDescription: {
      ...Typography.footnote,
      color: c.textSecondary,
    },
    exportButton: {
      ...u.primaryButton,
      minHeight: 44,
      paddingHorizontal: Spacing.sm,
    },
    exportButtonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.onTint,
    },
    exportButtonDisabled: u.disabled,
    exportOpenButton: {
      ...u.tintedButton,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.xs,
      marginTop: -Spacing.xs,
    },
    exportOpenButtonText: u.tintedButtonText,
    exportOptions: {
      gap: Spacing.xs,
      marginBottom: Spacing.sm,
    },
    exportOptionLabel: {
      ...Typography.subhead,
      color: c.textSecondary,
      alignSelf: 'center',
      marginRight: Spacing.xs,
    },
    exportFileRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.xs,
      minHeight: Layout.minTouch,
      marginVertical: -Spacing.xs,
    },
    exportFileText: {
      ...Typography.footnote,
      flex: 1,
      color: c.textSecondary,
    },
    exportFileLink: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
      minHeight: Layout.minTouch,
      lineHeight: Layout.minTouch,
      paddingLeft: Spacing.xs,
    },
    tabs: {
      ...u.segmented,
      marginTop: Spacing.xl,
      marginBottom: 0,
    },
    tab: {
      ...u.segment,
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    tabActive: u.segmentActive,
    tabText: {
      ...u.segmentText,
      flexShrink: 1,
    },
    tabTextActive: u.segmentTextActive,
    tabBadge: {
      minWidth: 20,
      height: 20,
      paddingHorizontal: 6,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.tintFill,
    },
    tabBadgeText: {
      ...Typography.caption2,
      fontWeight: '700',
      color: c.onTint,
    },
  });
};
