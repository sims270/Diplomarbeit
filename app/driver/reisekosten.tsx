import { useAuth } from '@/app/context/AuthContext';
import {
  createTravelCost,
  deleteTravelCost,
  getTravelCostsForMonth,
  isTravelCostEditableByDriver,
  TRAVEL_BORDERS,
  TRAVEL_COST_NOT_ALLOWED,
  TRAVEL_COUNTRIES,
  type TravelCostEntry,
  type TravelCostInput,
  travelCostEditDeadline,
  updateTravelCost,
} from '@/app/services/travelCostService';
import { ComboField } from '@/components/ComboField';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { MonthPicker } from '@/components/MonthPicker';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { dateToIso, isoToGerman } from '@/lib/dateFormat';
import { currentMonth } from '@/lib/month';
import { normalizeTime, validateTravelCostInput } from '@/lib/travelCosts';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

interface FormState {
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
}

/**
 * Reisekosten des Fahrers — ersetzt den Zettel "Reisekosten". Er trägt nur
 * ein, was auf dem Zettel steht; Tagesgeld und Nächtigung rechnet der Chef
 * bzw. der Excel-Export (lib/travelCosts.ts). Ändern und Löschen drei Tage
 * lang, wie bei der Tankliste (20261206100000_travel_costs.sql).
 */
export default function DriverTravelCostsScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { user } = useAuth();
  const { t } = useTranslation();
  const scrollRef = useRef<ScrollView>(null);

  const emptyForm = useCallback(
    (licensePlate: string): FormState => ({
      entryDate: dateToIso(new Date()),
      licensePlate,
      inlandFrom: '',
      inlandUntil: '',
      inlandPlace: '',
      border: '',
      abroadPlace: '',
      country: '',
      abroadFrom: '',
      abroadUntil: '',
    }),
    []
  );

  const [form, setForm] = useState<FormState>(() => emptyForm(user?.licensePlate ?? ''));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [month, setMonth] = useState(currentMonth);
  const [entries, setEntries] = useState<TravelCostEntry[]>([]);
  const [isLoadingEntries, setIsLoadingEntries] = useState(true);

  // Der zugeteilte LKW steht von selbst im Feld, überschrieben wird nie.
  const assignedPlate = user?.licensePlate ?? '';
  useEffect(() => {
    if (assignedPlate) setForm((prev) => (prev.licensePlate ? prev : { ...prev, licensePlate: assignedPlate }));
  }, [assignedPlate]);

  const load = useCallback(async () => {
    setIsLoadingEntries(true);
    try {
      const rows = await getTravelCostsForMonth(month);
      // Neueste zuerst — der Fahrer sucht meist, was er gerade eingetragen hat.
      setEntries([...rows].reverse());
    } catch {
      setEntries([]);
    } finally {
      setIsLoadingEntries(false);
    }
  }, [month]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const set = (key: keyof FormState) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  // Beim Verlassen des Feldes '415' zu '04:15' machen.
  const tidy = (key: keyof FormState) => () =>
    setForm((prev) => ({ ...prev, [key]: normalizeTime(prev[key]) }));

  const errorText = (error: unknown, fallback: string) => {
    const message = error instanceof Error ? error.message : '';
    if (message === TRAVEL_COST_NOT_ALLOWED) return t('travelCosts', 'errorEditExpired');
    return message || fallback;
  };

  const handleSave = async () => {
    const tidied: FormState = {
      ...form,
      inlandFrom: normalizeTime(form.inlandFrom),
      inlandUntil: normalizeTime(form.inlandUntil),
      abroadFrom: normalizeTime(form.abroadFrom),
      abroadUntil: normalizeTime(form.abroadUntil),
    };
    setForm(tidied);
    const problem = validateTravelCostInput(tidied);
    if (problem) {
      showAlert(t('common', 'error'), t('travelCosts', problem));
      return;
    }

    const input: TravelCostInput = {
      entryDate: tidied.entryDate,
      licensePlate: tidied.licensePlate,
      inlandFrom: tidied.inlandFrom || null,
      inlandUntil: tidied.inlandUntil || null,
      inlandPlace: tidied.inlandPlace,
      abroadPlace: tidied.abroadPlace,
      border: tidied.border,
      country: tidied.country,
      abroadFrom: tidied.abroadFrom || null,
      abroadUntil: tidied.abroadUntil || null,
    };

    setIsSaving(true);
    try {
      if (editingId) {
        await updateTravelCost(editingId, input);
      } else {
        await createTravelCost(input);
      }
      const wasEditing = Boolean(editingId);
      setEditingId(null);
      // Datum und Kennzeichen bleiben: Meist folgt eine zweite Zeile für
      // denselben Tag (Inland, dann Ausland).
      setForm({ ...emptyForm(tidied.licensePlate), entryDate: tidied.entryDate });
      if (tidied.entryDate.slice(0, 7) !== month) setMonth(tidied.entryDate.slice(0, 7));
      else await load();
      showAlert(t('common', 'success'), t('travelCosts', wasEditing ? 'editSuccess' : 'saveSuccess'));
    } catch (error) {
      showAlert(t('common', 'error'), errorText(error, t('travelCosts', 'saveError')));
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (entry: TravelCostEntry) => {
    setEditingId(entry.id);
    setForm({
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
    });
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setForm(emptyForm(form.licensePlate));
  };

  const handleDelete = (entry: TravelCostEntry) => {
    showConfirm(
      t('travelCosts', 'deleteConfirmTitle'),
      t('travelCosts', 'deleteConfirmMessage').replace('{date}', isoToGerman(entry.entryDate)),
      async () => {
        try {
          await deleteTravelCost(entry.id);
          if (editingId === entry.id) cancelEdit();
          await load();
        } catch (error) {
          showAlert(t('common', 'error'), errorText(error, t('travelCosts', 'deleteError')));
        }
      },
      { confirmText: t('travelCosts', 'deleteButton'), cancelText: t('common', 'cancel'), destructive: true }
    );
  };

  const timeInput = (key: keyof FormState, placeholder: string) => (
    <TextInput
      placeholderTextColor={c.placeholder}
      keyboardAppearance={scheme}
      style={[styles.input, styles.timeInput]}
      value={form[key]}
      onChangeText={set(key)}
      onBlur={tidy(key)}
      placeholder={placeholder}
      keyboardType="numbers-and-punctuation"
      maxLength={5}
    />
  );

  const span = (from: string | null, until: string | null) =>
    from && until ? `${from} – ${until}` : '—';

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('travelCosts', 'headerSubtitle')} code="DR" />

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scrollRef} style={styles.flex} showsVerticalScrollIndicator={false}>
          <View style={styles.pair}>
            <View style={styles.pairItem}>
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>
                  {t('travelCosts', editingId ? 'editTitle' : 'formTitle')}
                </Text>
                <View style={styles.card}>
                  <Text style={styles.label}>{t('travelCosts', 'fieldDate')}</Text>
                  <DateField value={form.entryDate} onChange={set('entryDate')} placeholder={t('travelCosts', 'fieldDate')} />

                  <Text style={styles.label}>{t('travelCosts', 'fieldLicensePlate')}</Text>
                  <TextInput
                    placeholderTextColor={c.placeholder}
                    keyboardAppearance={scheme}
                    style={styles.input}
                    value={form.licensePlate}
                    onChangeText={set('licensePlate')}
                    autoCapitalize="characters"
                    autoCorrect={false}
                  />

                  <Text style={styles.groupTitle}>{t('travelCosts', 'inlandTitle')}</Text>
                  <View style={styles.timeRow}>
                    {timeInput('inlandFrom', t('travelCosts', 'from'))}
                    {timeInput('inlandUntil', t('travelCosts', 'until'))}
                  </View>
                  <TextInput
                    placeholderTextColor={c.placeholder}
                    keyboardAppearance={scheme}
                    style={[styles.input, styles.placeInput]}
                    value={form.inlandPlace}
                    onChangeText={set('inlandPlace')}
                    placeholder={t('travelCosts', 'placePlaceholder')}
                  />

                  <Text style={styles.groupTitle}>{t('travelCosts', 'abroadTitle')}</Text>
                  <Text style={styles.label}>{t('travelCosts', 'fieldBorder')}</Text>
                  <ComboField
                    value={form.border}
                    onChange={set('border')}
                    options={TRAVEL_BORDERS}
                    title={t('travelCosts', 'fieldBorder')}
                  />

                  <Text style={styles.label}>{t('travelCosts', 'fieldCountry')}</Text>
                  <ComboField
                    value={form.country}
                    onChange={set('country')}
                    options={TRAVEL_COUNTRIES}
                    title={t('travelCosts', 'fieldCountry')}
                  />
                  <TextInput
                    placeholderTextColor={c.placeholder}
                    keyboardAppearance={scheme}
                    style={[styles.input, styles.placeInput]}
                    value={form.abroadPlace}
                    onChangeText={set('abroadPlace')}
                    placeholder={t('travelCosts', 'abroadPlacePlaceholder')}
                  />

                  <View style={[styles.timeRow, styles.abroadTimes]}>
                    {timeInput('abroadFrom', t('travelCosts', 'from'))}
                    {timeInput('abroadUntil', t('travelCosts', 'until'))}
                  </View>

                  <Text style={styles.hint}>{t('travelCosts', 'timeHint')}</Text>

                  <FluidPressable
                    style={[styles.saveButton, isSaving && styles.disabled]}
                    onPress={handleSave}
                    disabled={isSaving}
                  >
                    {isSaving ? (
                      <ActivityIndicator size="small" color="white" />
                    ) : (
                      <Text style={styles.saveButtonText}>
                        {t('travelCosts', editingId ? 'editSave' : 'saveButton')}
                      </Text>
                    )}
                  </FluidPressable>
                  {editingId && (
                    <FluidPressable style={styles.cancelButton} onPress={cancelEdit} disabled={isSaving}>
                      <Text style={styles.cancelButtonText}>{t('common', 'cancel')}</Text>
                    </FluidPressable>
                  )}
                </View>
              </View>
            </View>

            <View style={styles.pairItem}>
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>{t('travelCosts', 'listTitle')}</Text>
                <View style={styles.monthRow}>
                  <MonthPicker month={month} onChange={setMonth} />
                </View>

                {isLoadingEntries ? (
                  <ActivityIndicator style={styles.loading} size="large" color={c.tint} />
                ) : entries.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyStateText}>{t('travelCosts', 'emptyTitle')}</Text>
                  </View>
                ) : (
                  entries.map((entry) => (
                    <View
                      key={entry.id}
                      style={[styles.entryCard, entry.id === editingId && styles.entryCardEditing]}
                    >
                      <View style={styles.entryHeader}>
                        <Text style={styles.entryDate}>{isoToGerman(entry.entryDate)}</Text>
                        {entry.licensePlate ? <Text style={styles.entryPlate}>{entry.licensePlate}</Text> : null}
                      </View>
                      <View style={styles.entryRow}>
                        <Text style={styles.entryLabel}>
                          {[t('travelCosts', 'inlandTitle'), entry.inlandPlace].filter(Boolean).join(', ')}
                        </Text>
                        <Text style={styles.entryValue}>{span(entry.inlandFrom, entry.inlandUntil)}</Text>
                      </View>
                      {entry.abroadFrom ? (
                        <View style={styles.entryRow}>
                          <Text style={styles.entryLabel}>
                            {[
                              [entry.country, entry.abroadPlace].filter(Boolean).join(', '),
                              entry.border && `(${entry.border})`,
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          </Text>
                          <Text style={styles.entryValue}>{span(entry.abroadFrom, entry.abroadUntil)}</Text>
                        </View>
                      ) : null}

                      {isTravelCostEditableByDriver(entry) && entry.id !== editingId && (
                        <View style={styles.entryEditRow}>
                          <Text style={styles.entryEditHint}>
                            {`${t('travelCosts', 'editUntil')} ${travelCostEditDeadline(entry).toLocaleString('de-DE', {
                              day: '2-digit',
                              month: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`}
                          </Text>
                          <View style={styles.entryActions}>
                            <FluidPressable style={styles.entryLink} onPress={() => handleDelete(entry)}>
                              <Text style={styles.entryDeleteText}>{t('travelCosts', 'deleteButton')}</Text>
                            </FluidPressable>
                            <FluidPressable style={styles.entryLink} onPress={() => startEdit(entry)}>
                              <Text style={styles.entryLinkText}>{t('travelCosts', 'editButton')}</Text>
                            </FluidPressable>
                          </View>
                        </View>
                      )}
                    </View>
                  ))
                )}
              </View>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme, isDesktop } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    flex: { flex: 1 },
    pair: isDesktop ? { ...u.column, ...u.pair } : {},
    pairItem: u.pairItem,
    section: isDesktop ? { paddingBottom: Spacing.xs } : { ...u.column, paddingBottom: Spacing.xs },
    sectionTitle: { ...Typography.title2, color: c.text, marginBottom: Spacing.sm },
    card: u.card,
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xs - 2,
      marginTop: Spacing.xxs,
    },
    groupTitle: {
      ...Typography.headline,
      color: c.text,
      marginTop: Spacing.md,
      marginBottom: Spacing.xs,
    },
    input: { ...u.input, backgroundColor: c.surfaceSecondary, borderColor: 'transparent' },
    timeRow: { flexDirection: 'row', gap: Spacing.sm },
    timeInput: { flex: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
    abroadTimes: { marginTop: Spacing.sm },
    placeInput: { marginTop: Spacing.sm },
    hint: { ...Typography.footnote, color: c.textSecondary, marginTop: Spacing.sm },
    saveButton: { ...u.primaryButton, marginTop: Spacing.sm },
    saveButtonText: u.primaryButtonText,
    disabled: u.disabled,
    cancelButton: { ...u.secondaryButton, marginTop: Spacing.xs },
    cancelButtonText: u.secondaryButtonText,
    monthRow: { marginBottom: Spacing.sm },
    loading: { marginTop: Spacing.lg },
    emptyState: u.emptyState,
    emptyStateText: u.emptyStateText,
    entryCard: {
      ...u.card,
      marginBottom: Spacing.sm,
      borderLeftWidth: 4,
      borderLeftColor: c.tintFill,
      ...shadow(1, scheme),
    },
    entryCardEditing: { borderLeftColor: c.tint, borderLeftWidth: 6 },
    entryHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    entryDate: { ...Typography.headline, color: c.text },
    entryPlate: {
      ...Typography.footnote,
      fontWeight: '700',
      color: c.tint,
      backgroundColor: c.tintSoft,
      paddingHorizontal: Spacing.xs,
      paddingVertical: 2,
      borderRadius: Radius.sm,
      overflow: 'hidden',
    },
    entryRow: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xxs },
    entryLabel: { ...Typography.subhead, color: c.textSecondary, flexShrink: 1 },
    entryValue: { ...Typography.subhead, fontWeight: '600', color: c.text, fontVariant: ['tabular-nums'] },
    entryEditRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.sm,
      marginTop: Spacing.xs,
      paddingTop: Spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    entryEditHint: { ...Typography.footnote, color: c.textSecondary, flexShrink: 1 },
    entryActions: { flexDirection: 'row', gap: Spacing.md },
    entryLink: { minHeight: Layout.minTouch, justifyContent: 'center' },
    entryLinkText: { ...Typography.subhead, fontWeight: '600', color: c.tint },
    entryDeleteText: { ...Typography.subhead, fontWeight: '600', color: c.danger },
  });
};
