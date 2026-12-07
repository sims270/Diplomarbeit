import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { parseGermanNumber } from '@/app/services/tankEntryService';
import {
  deleteTravelCost,
  getTravelCostRates,
  getTravelCostsForMonth,
  setTravelCostAmounts,
  TRAVEL_BORDERS,
  TRAVEL_COUNTRIES,
  type TravelCostEntry,
  updateTravelCost,
} from '@/app/services/travelCostService';
import { ComboField } from '@/components/ComboField';
import { DateField } from '@/components/DateField';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { MonthPicker } from '@/components/MonthPicker';
import { Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { currentMonth } from '@/lib/month';
import {
  calculateTravelCosts,
  matchRateCountry,
  normalizeTime,
  sortEntriesOfDay,
  type TravelCostAmounts,
  type TravelCostRate,
  validateTravelCostInput,
} from '@/lib/travelCosts';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

const AMOUNT_FIELDS: (keyof TravelCostAmounts)[] = ['inland', 'abroad', 'nightAbroad', 'nightInland'];
const EMPTY_AMOUNTS: TravelCostAmounts = { inland: null, abroad: null, nightAbroad: null, nightInland: null };

const formatEuro = (value: number | null) =>
  value === null || value === 0
    ? '—'
    : value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const effective = (entry: TravelCostEntry, computed: TravelCostAmounts, field: keyof TravelCostAmounts) =>
  entry.overrides[field] ?? computed[field];

interface EditState {
  entry: TravelCostEntry;
  entryDate: string;
  licensePlate: string;
  inlandFrom: string;
  inlandUntil: string;
  inlandPlace: string;
  border: string;
  abroadPlace: string;
  country: string;
  abroadFrom: string;
  abroadUntil: string;
  /** Eingetippte Beträge; leer = berechnen. */
  amounts: Record<keyof TravelCostAmounts, string>;
}

/**
 * Reisekosten aller Fahrer für den Chef: je Monat und Fahrer, was der Fahrer
 * eingetragen hat und was daraus berechnet wird (lib/travelCosts.ts). Jeden
 * Betrag kann der Chef überschreiben; leer heißt wieder berechnen. Dieselben
 * Werte schreibt der Excel-Export (export-travel-costs).
 */
export default function ChefTravelCostsScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();

  const [month, setMonth] = useState(currentMonth);
  const [entries, setEntries] = useState<TravelCostEntry[]>([]);
  const [rates, setRates] = useState<TravelCostRate[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selectedDriver, setSelectedDriver] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const [rows, rateRows] = await Promise.all([getTravelCostsForMonth(month), getTravelCostRates()]);
      setEntries(rows);
      setRates(rateRows);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, [month]);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      load();
    }, [load])
  );

  // Je Fahrer: Einträge nach Tag und Uhrzeit, berechnete Beträge, Summen.
  const drivers = useMemo(() => {
    const byDriver = new Map<string, { key: string; name: string; entries: TravelCostEntry[] }>();
    for (const entry of entries) {
      const key = entry.driverId ?? `name:${entry.driverName}`;
      const group = byDriver.get(key) ?? { key, name: entry.driverName || '?', entries: [] };
      group.entries.push(entry);
      byDriver.set(key, group);
    }
    return [...byDriver.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((group) => {
        const computed = calculateTravelCosts(group.entries, rates);
        const byDay = new Map<string, TravelCostEntry[]>();
        for (const entry of group.entries) {
          byDay.set(entry.entryDate, [...(byDay.get(entry.entryDate) ?? []), entry]);
        }
        const sorted = [...byDay.keys()].sort().flatMap((day) => sortEntriesOfDay(byDay.get(day)!));
        const totals = { ...EMPTY_AMOUNTS, inland: 0, abroad: 0, nightAbroad: 0, nightInland: 0 } as Record<
          keyof TravelCostAmounts,
          number
        >;
        for (const entry of sorted) {
          const calc = computed.get(entry.id) ?? EMPTY_AMOUNTS;
          for (const field of AMOUNT_FIELDS) totals[field] += effective(entry, calc, field) ?? 0;
        }
        return { ...group, entries: sorted, computed, totals };
      });
  }, [entries, rates]);

  const visibleDrivers = drivers.filter((driver) => !selectedDriver || driver.key === selectedDriver);

  const openEdit = (entry: TravelCostEntry) => {
    const toText = (value: number | null) =>
      value === null ? '' : value.toLocaleString('de-DE', { minimumFractionDigits: 2, useGrouping: false });
    setEdit({
      entry,
      entryDate: entry.entryDate,
      licensePlate: entry.licensePlate,
      inlandFrom: entry.inlandFrom ?? '',
      inlandUntil: entry.inlandUntil ?? '',
      inlandPlace: entry.inlandPlace,
      abroadPlace: entry.abroadPlace,
      border: entry.border,
      country: entry.country,
      abroadFrom: entry.abroadFrom ?? '',
      abroadUntil: entry.abroadUntil ?? '',
      amounts: {
        inland: toText(entry.overrides.inland),
        abroad: toText(entry.overrides.abroad),
        nightAbroad: toText(entry.overrides.nightAbroad),
        nightInland: toText(entry.overrides.nightInland),
      },
    });
  };

  const handleSave = async () => {
    if (!edit) return;
    const times = {
      inlandFrom: normalizeTime(edit.inlandFrom),
      inlandUntil: normalizeTime(edit.inlandUntil),
      abroadFrom: normalizeTime(edit.abroadFrom),
      abroadUntil: normalizeTime(edit.abroadUntil),
    };
    const input = {
      entryDate: edit.entryDate,
      licensePlate: edit.licensePlate,
      inlandFrom: times.inlandFrom || null,
      inlandUntil: times.inlandUntil || null,
      inlandPlace: edit.inlandPlace,
      abroadPlace: edit.abroadPlace,
      border: edit.border,
      country: edit.country,
      abroadFrom: times.abroadFrom || null,
      abroadUntil: times.abroadUntil || null,
    };
    const problem = validateTravelCostInput(input);
    if (problem) {
      setEdit({ ...edit, ...times });
      showAlert(t('common', 'error'), t('travelCosts', problem));
      return;
    }

    const amounts = { ...EMPTY_AMOUNTS };
    for (const field of AMOUNT_FIELDS) {
      const text = edit.amounts[field].trim();
      if (!text) continue;
      const value = parseGermanNumber(text);
      if (value === null || value < 0) {
        showAlert(t('common', 'error'), t('travelCosts', 'errorAmount'));
        return;
      }
      amounts[field] = Math.round(value * 100) / 100;
    }

    setIsSaving(true);
    try {
      await updateTravelCost(edit.entry.id, input);
      await setTravelCostAmounts(edit.entry.id, amounts);
      setEdit(null);
      await load();
    } catch (error) {
      showAlert(t('common', 'error'), error instanceof Error ? error.message : t('travelCosts', 'saveError'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = () => {
    if (!edit) return;
    const entry = edit.entry;
    showConfirm(
      t('travelCosts', 'deleteConfirmTitle'),
      t('travelCosts', 'deleteConfirmMessage').replace('{date}', isoToGerman(entry.entryDate)),
      async () => {
        try {
          await deleteTravelCost(entry.id);
          setEdit(null);
          await load();
        } catch (error) {
          showAlert(t('common', 'error'), error instanceof Error ? error.message : t('travelCosts', 'deleteError'));
        }
      },
      { confirmText: t('travelCosts', 'deleteButton'), cancelText: t('common', 'cancel'), destructive: true }
    );
  };

  const amountLabel = (field: keyof TravelCostAmounts) =>
    t('travelCosts', `amount_${field}` as 'amount_inland');

  const span = (from: string | null, until: string | null) => (from && until ? `${from}–${until}` : '');

  // Berechneter Wert der gerade bearbeiteten Zeile, als Platzhalter im Feld.
  const editComputed = edit
    ? drivers.find((driver) => driver.computed.has(edit.entry.id))?.computed.get(edit.entry.id) ?? EMPTY_AMOUNTS
    : EMPTY_AMOUNTS;

  const field = (key: Exclude<keyof EditState, 'entry' | 'amounts' | 'entryDate'>, label: string, isTime = false) => (
    <View style={isTime ? styles.timeField : undefined}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={[styles.input, isTime && styles.timeInput]}
        value={edit?.[key] ?? ''}
        onChangeText={(value) => setEdit((prev) => (prev ? { ...prev, [key]: value } : prev))}
        onBlur={
          isTime
            ? () => setEdit((prev) => (prev ? { ...prev, [key]: normalizeTime(prev[key]) } : prev))
            : undefined
        }
        keyboardType={isTime ? 'numbers-and-punctuation' : 'default'}
        autoCapitalize={key === 'licensePlate' ? 'characters' : 'sentences'}
        maxLength={isTime ? 5 : undefined}
      />
    </View>
  );

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('travelCosts', 'chefHeaderSubtitle')} code="CH" />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}
      >
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <View style={styles.filterCard}>
          <MonthPicker month={month} onChange={setMonth} />
          {drivers.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {[null, ...drivers.map((driver) => driver.key)].map((key) => {
                const isActive = key === selectedDriver;
                const name = key === null ? t('travelCosts', 'allDrivers') : drivers.find((d) => d.key === key)?.name;
                return (
                  <FluidPressable
                    key={key ?? 'all'}
                    style={[styles.chip, isActive && styles.chipActive]}
                    onPress={() => setSelectedDriver(key)}
                  >
                    <Text style={[styles.chipText, isActive && styles.chipTextActive]}>{name}</Text>
                  </FluidPressable>
                );
              })}
            </ScrollView>
          )}
        </View>

        <Text style={styles.hint}>{t('travelCosts', 'chefHint')}</Text>

        {isLoading ? (
          <ActivityIndicator style={styles.loading} size="large" color={c.tint} />
        ) : loadError ? (
          <Text style={styles.errorText}>{t('travelCosts', 'loadError')}</Text>
        ) : visibleDrivers.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>{t('travelCosts', 'emptyChef')}</Text>
          </View>
        ) : (
          visibleDrivers.map((driver) => (
            <View key={driver.key} style={styles.driverCard}>
              <Text style={styles.driverName}>{driver.name}</Text>
              <View style={styles.totalsRow}>
                {AMOUNT_FIELDS.map((key) => (
                  <View key={key} style={styles.totalCell}>
                    <Text style={styles.totalLabel}>{amountLabel(key)}</Text>
                    <Text style={styles.totalValue}>{formatEuro(driver.totals[key])}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.grandTotal}>
                {`${t('travelCosts', 'total')}: € ${formatEuro(
                  AMOUNT_FIELDS.reduce((sum, key) => sum + driver.totals[key], 0)
                )}`}
              </Text>

              {driver.entries.map((entry) => {
                const calc = driver.computed.get(entry.id) ?? EMPTY_AMOUNTS;
                const amounts = AMOUNT_FIELDS.filter((key) => effective(entry, calc, key));
                return (
                  <FluidPressable key={entry.id} style={styles.entryRow} onPress={() => openEdit(entry)}>
                    <View style={styles.entryMain}>
                      <Text style={styles.entryDate}>{isoToGerman(entry.entryDate)}</Text>
                      <Text style={styles.entryTimes}>
                        {[
                          entry.inlandFrom &&
                            `${[t('travelCosts', 'inlandShort'), entry.inlandPlace].filter(Boolean).join(', ')} ${span(entry.inlandFrom, entry.inlandUntil)}`,
                          entry.abroadFrom &&
                            `${[entry.country, entry.abroadPlace].filter(Boolean).join(', ')} ${span(entry.abroadFrom, entry.abroadUntil)}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                      {Boolean(entry.abroadFrom) && !matchRateCountry(entry.country, rates) && (
                        <Text style={styles.warningText}>{t('travelCosts', 'unknownCountry')}</Text>
                      )}
                      {amounts.length > 0 && (
                        <Text style={styles.entryAmounts}>
                          {amounts.map((key) => {
                            const isOverride = entry.overrides[key] !== null;
                            return (
                              <Text key={key} style={isOverride ? styles.overrideText : undefined}>
                                {`${amountLabel(key)} ${formatEuro(effective(entry, calc, key))}${isOverride ? ' ✎' : ''}   `}
                              </Text>
                            );
                          })}
                        </Text>
                      )}
                    </View>
                    <MaterialIcons name="edit" size={20} color={c.textSecondary} />
                  </FluidPressable>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>

      <Modal visible={edit !== null} transparent animationType="slide" onRequestClose={() => setEdit(null)}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalOverlay}>
            <BlurSurface
              intensity={30}
              tint="dark"
              fallbackColor="rgba(0,0,0,0.6)"
              style={StyleSheet.absoluteFillObject}
            />
            <View style={styles.modalSheet}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  {edit ? `${edit.entry.driverName} · ${isoToGerman(edit.entry.entryDate)}` : ''}
                </Text>
                <FluidPressable onPress={() => setEdit(null)}>
                  <MaterialIcons name="close" style={styles.closeButton} />
                </FluidPressable>
              </View>
              {edit && (
                <ScrollView keyboardShouldPersistTaps="handled">
                  <Text style={styles.label}>{t('travelCosts', 'fieldDate')}</Text>
                  <DateField
                    value={edit.entryDate}
                    onChange={(value) => setEdit((prev) => (prev ? { ...prev, entryDate: value } : prev))}
                    placeholder={t('travelCosts', 'fieldDate')}
                  />
                  {field('licensePlate', t('travelCosts', 'fieldLicensePlate'))}
                  <Text style={styles.groupTitle}>{t('travelCosts', 'inlandTitle')}</Text>
                  <View style={styles.timeRow}>
                    {field('inlandFrom', t('travelCosts', 'from'), true)}
                    {field('inlandUntil', t('travelCosts', 'until'), true)}
                  </View>
                  {field('inlandPlace', t('travelCosts', 'fieldPlace'))}
                  <Text style={styles.groupTitle}>{t('travelCosts', 'abroadTitle')}</Text>
                  {(['border', 'country'] as const).map((key) => (
                    <View key={key}>
                      <Text style={styles.label}>
                        {t('travelCosts', key === 'border' ? 'fieldBorder' : 'fieldCountry')}
                      </Text>
                      <ComboField
                        value={edit[key]}
                        onChange={(value) => setEdit((prev) => (prev ? { ...prev, [key]: value } : prev))}
                        options={key === 'border' ? TRAVEL_BORDERS : TRAVEL_COUNTRIES}
                        title={t('travelCosts', key === 'border' ? 'fieldBorder' : 'fieldCountry')}
                      />
                    </View>
                  ))}
                  {field('abroadPlace', t('travelCosts', 'fieldPlace'))}
                  <View style={styles.timeRow}>
                    {field('abroadFrom', t('travelCosts', 'from'), true)}
                    {field('abroadUntil', t('travelCosts', 'until'), true)}
                  </View>

                  <Text style={styles.groupTitle}>{t('travelCosts', 'amountsTitle')}</Text>
                  <Text style={styles.hint}>{t('travelCosts', 'amountsHint')}</Text>
                  <View style={styles.amountGrid}>
                    {AMOUNT_FIELDS.map((key) => (
                      <View key={key} style={styles.amountField}>
                        <Text style={styles.label}>{amountLabel(key)}</Text>
                        <TextInput
                          placeholderTextColor={c.placeholder}
                          keyboardAppearance={scheme}
                          style={[styles.input, styles.amountInput]}
                          value={edit.amounts[key]}
                          onChangeText={(value) =>
                            setEdit((prev) => (prev ? { ...prev, amounts: { ...prev.amounts, [key]: value } } : prev))
                          }
                          placeholder={formatEuro(editComputed[key])}
                          keyboardType="decimal-pad"
                        />
                      </View>
                    ))}
                  </View>

                  <FluidPressable
                    style={[styles.saveButton, isSaving && styles.disabled]}
                    onPress={handleSave}
                    disabled={isSaving}
                  >
                    {isSaving ? (
                      <ActivityIndicator size="small" color="white" />
                    ) : (
                      <Text style={styles.saveButtonText}>{t('travelCosts', 'editSave')}</Text>
                    )}
                  </FluidPressable>
                  <FluidPressable style={styles.deleteButton} onPress={handleDelete} disabled={isSaving}>
                    <Text style={styles.deleteButtonText}>{t('travelCosts', 'deleteButton')}</Text>
                  </FluidPressable>
                </ScrollView>
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
    backButton: u.backButton,
    backButtonText: u.backButtonText,
    filterCard: { ...u.card, gap: Spacing.sm, marginBottom: Spacing.sm },
    chipRow: { gap: Spacing.xs },
    chip: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: Spacing.sm,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceSecondary,
    },
    chipActive: { backgroundColor: c.tint },
    chipText: { ...Typography.subhead, color: c.text },
    chipTextActive: { color: c.onTint, fontWeight: '600' },
    hint: { ...Typography.footnote, color: c.textSecondary, marginBottom: Spacing.sm },
    loading: { marginTop: Spacing.lg },
    errorText: { ...Typography.subhead, color: c.danger },
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    driverCard: { ...u.card, marginBottom: Spacing.md },
    driverName: { ...Typography.title3, color: c.text, marginBottom: Spacing.xs },
    totalsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
    totalCell: {
      flexGrow: 1,
      minWidth: 120,
      padding: Spacing.xs,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceSecondary,
    },
    totalLabel: { ...Typography.caption1, color: c.textSecondary },
    totalValue: { ...Typography.headline, color: c.text, fontVariant: ['tabular-nums'] },
    grandTotal: { ...Typography.headline, color: c.tint, marginTop: Spacing.sm, marginBottom: Spacing.xs },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    entryMain: { flex: 1, gap: 2 },
    entryDate: { ...Typography.subhead, fontWeight: '600', color: c.text },
    entryTimes: { ...Typography.footnote, color: c.textSecondary, fontVariant: ['tabular-nums'] },
    entryAmounts: { ...Typography.footnote, color: c.text, fontVariant: ['tabular-nums'] },
    overrideText: { color: c.tint, fontWeight: '600' },
    warningText: { ...Typography.footnote, color: c.tint, fontWeight: '600' },
    modalOverlay: u.modalOverlay,
    modalSheet: { ...u.modalSheet, maxHeight: '90%' },
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xs - 2,
      marginTop: Spacing.xs,
    },
    groupTitle: { ...Typography.headline, color: c.text, marginTop: Spacing.md },
    input: { ...u.input, backgroundColor: c.surfaceSecondary, borderColor: 'transparent' },
    timeRow: { flexDirection: 'row', gap: Spacing.sm },
    timeField: { flex: 1 },
    timeInput: { textAlign: 'center', fontVariant: ['tabular-nums'] },
    amountGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
    amountField: { flexGrow: 1, minWidth: 130 },
    amountInput: { textAlign: 'right', fontVariant: ['tabular-nums'] },
    saveButton: { ...u.primaryButton, marginTop: Spacing.md },
    saveButtonText: u.primaryButtonText,
    disabled: u.disabled,
    deleteButton: { ...u.tintedButton, marginTop: Spacing.xs, marginBottom: Spacing.md },
    deleteButtonText: { ...u.tintedButtonText, color: c.danger },
  });
};
