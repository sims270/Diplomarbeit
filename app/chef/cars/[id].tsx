import { nextPickerlDueDate, type PickerlStatus } from '@/app/services/licensePlateService';
import {
  CAR_PICKERL_YEARS,
  checkCarPlate,
  getCarPickerlStatus,
  deleteCar,
  getCars,
  markCarPickerlDone,
  parseYearBuilt,
  saveCar,
  type Car,
} from '@/app/services/carService';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Colors, Radius, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Einen PKW bearbeiten: Kennzeichen, Beschreibung und Pickerl. Das Pickerl
 * funktioniert wie beim LKW (app/chef/vehicles/[id].tsx).
 */
export default function EditCarScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const params = useLocalSearchParams<{
    id: string;
    plate?: string;
    description?: string;
    yearBuilt?: string;
    pickerlDueDate?: string;
    pickerlValidityYears?: string;
  }>();

  const [plate, setPlate] = useState(params.plate ?? '');
  const [description, setDescription] = useState(params.description ?? '');
  const [yearBuilt, setYearBuilt] = useState(params.yearBuilt ?? '');
  // Für die Prüfung auf Wechselkennzeichen: Teilen sich PKW ein
  // Kennzeichen, muss die Beschreibung sie unterscheiden.
  const [allCars, setAllCars] = useState<Car[]>([]);
  useEffect(() => {
    getCars()
      .then(setAllCars)
      .catch(() => setAllCars([]));
  }, []);
  const [pickerlDueDate, setPickerlDueDate] = useState(params.pickerlDueDate ?? '');
  // Gilt beim nächsten "Pickerl erledigt" und wird mit "Speichern" gemerkt.
  const [validityYears, setValidityYears] = useState(
    Number(params.pickerlValidityYears) || 1
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isPickerlSaving, setIsPickerlSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const busy = isSaving || isPickerlSaving || isDeleting;
  const label = params.plate ?? '';
  const pickerl = getCarPickerlStatus(pickerlDueDate || null);

  /** "noch 27 Tage" / "heute fällig" / "überfällig seit 4 Tagen". */
  const remainingText = (status: PickerlStatus) =>
    status.isOverdue
      ? t('vehicles', 'pickerlOverdue').replace('{days}', String(-status.daysRemaining))
      : status.daysRemaining === 0
        ? t('vehicles', 'pickerlDueToday')
        : t('vehicles', 'pickerlDaysLeft').replace('{days}', String(status.daysRemaining));

  const handleSave = async () => {
    if (!plate.trim()) {
      showAlert(t('common', 'error'), t('cars', 'alertEmptyPlate'));
      return;
    }

    const plateProblem = checkCarPlate(allCars, plate, description, params.id);
    if (plateProblem === 'needsDescription') {
      showAlert(t('common', 'error'), t('cars', 'alertSharedPlateNeedsDescription'));
      return;
    }
    if (plateProblem === 'duplicate') {
      showAlert(
        t('common', 'error'),
        `"${plate.trim().toUpperCase()}" ${t('cars', 'alertDuplicate')}`
      );
      return;
    }

    const year = parseYearBuilt(yearBuilt);
    if (year === 'invalid') {
      showAlert(t('common', 'error'), t('vehicles', 'alertInvalidYear'));
      return;
    }

    setIsSaving(true);
    try {
      await saveCar(params.id, {
        plate,
        description,
        yearBuilt: year,
        pickerlDueDate: pickerlDueDate || null,
        pickerlValidityYears: validityYears,
      });
      showAlert(t('common', 'success'), `"${plate.trim().toUpperCase()}" ${t('cars', 'alertSaved')}`);
      router.back();
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('cars', 'alertSaveFailed')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handlePickerlDone = () => {
    if (!pickerlDueDate) return;
    showConfirm(
      t('vehicles', 'pickerlDoneConfirmTitle'),
      `"${label}" — ${t('vehicles', 'pickerlDoneConfirmMessage')} ${isoToGerman(
        nextPickerlDueDate(pickerlDueDate, undefined, validityYears)
      )}.`,
      async () => {
        setIsPickerlSaving(true);
        try {
          const next = await markCarPickerlDone(params.id, pickerlDueDate, validityYears);
          showAlert(
            t('common', 'success'),
            `"${label}": ${t('vehicles', 'alertPickerlDone')} ${isoToGerman(next)}`
          );
          router.back();
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('vehicles', 'alertPickerlFailed')
          );
        } finally {
          setIsPickerlSaving(false);
        }
      },
      {
        confirmText: t('vehicles', 'pickerlDoneConfirmConfirm'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  const handleDelete = () =>
    showConfirm(
      t('cars', 'deleteConfirmTitle'),
      `"${label}" ${t('cars', 'deleteConfirmMessage')}`,
      async () => {
        setIsDeleting(true);
        try {
          await deleteCar(params.id);
          showAlert(t('common', 'success'), `"${label}" ${t('cars', 'alertDeleted')}`);
          router.back();
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('cars', 'alertDeleteFailed')
          );
        } finally {
          setIsDeleting(false);
        }
      },
      {
        confirmText: t('cars', 'deleteConfirmConfirm'),
        cancelText: t('common', 'cancel'),
        destructive: true,
      }
    );

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('cars', 'editHeaderSubtitle')} code="CH" />

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('cars', 'editTitle')}</Text>

          <Text style={styles.label}>{t('vehicles', 'plateLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={plate}
            onChangeText={setPlate}
            placeholder={t('cars', 'addPlaceholder')}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!busy}
          />

          <Text style={styles.label}>{t('cars', 'descriptionLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={description}
            onChangeText={setDescription}
            placeholder={t('cars', 'descriptionPlaceholder')}
            editable={!busy}
          />

          <Text style={styles.label}>{t('vehicles', 'yearLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={yearBuilt}
            onChangeText={setYearBuilt}
            placeholder={t('vehicles', 'yearPlaceholder')}
            keyboardType="numeric"
            maxLength={4}
            editable={!busy}
          />

          <Text style={styles.sectionSubTitle}>{t('vehicles', 'pickerlSection')}</Text>

          <Text style={styles.label}>{t('vehicles', 'pickerlDueLabel')}</Text>
          <DateField
            value={pickerlDueDate}
            onChange={setPickerlDueDate}
            placeholder={t('vehicles', 'pickerlDuePlaceholder')}
          />

          {pickerl !== null && (
            <View style={styles.statusBox}>
              <Text style={styles.statusText}>
                {`${t('vehicles', 'pickerlRemindFrom')} ${isoToGerman(pickerl.remindFrom)}`}
              </Text>
              <Text style={[styles.statusRemaining, pickerl.isDue && styles.statusDue]}>
                {remainingText(pickerl)}
              </Text>
              <FluidPressable onPress={() => setPickerlDueDate('')} disabled={busy}>
                <Text style={styles.clearLink}>{t('vehicles', 'pickerlClear')}</Text>
              </FluidPressable>
            </View>
          )}

          <Text style={styles.label}>{t('cars', 'pickerlValidityLabel')}</Text>
          <View style={styles.chipRow}>
            {CAR_PICKERL_YEARS.map((years) => {
              const active = years === validityYears;
              return (
                <FluidPressable
                  key={years}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setValidityYears(years)}
                  disabled={busy}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {`${years} ${t('cars', years === 1 ? 'year' : 'years')}`}
                  </Text>
                </FluidPressable>
              );
            })}
          </View>

          <Text style={styles.hint}>{t('cars', 'pickerlHint')}</Text>

          <FluidPressable
            style={[styles.saveButton, busy && styles.buttonDisabled]}
            onPress={handleSave}
            disabled={busy}
          >
            {isSaving ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.saveButtonText}>{t('vehicles', 'saveButton')}</Text>
            )}
          </FluidPressable>
        </View>

        {/* Quittiert wird das gespeicherte Datum — wie beim LKW. */}
        {!!params.pickerlDueDate && pickerlDueDate === params.pickerlDueDate && (
          <FluidPressable
            style={[styles.pickerlButton, busy && styles.buttonDisabled]}
            onPress={handlePickerlDone}
            disabled={busy}
          >
            {isPickerlSaving ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.pickerlButtonText}>{t('vehicles', 'pickerlDoneButton')}</Text>
            )}
          </FluidPressable>
        )}

        <FluidPressable
          style={[styles.deleteButton, busy && styles.buttonDisabled]}
          onPress={handleDelete}
          disabled={busy}
        >
          {isDeleting ? (
            <ActivityIndicator color={c.tint} />
          ) : (
            <Text style={styles.deleteButtonText}>{t('cars', 'deleteButton')}</Text>
          )}
        </FluidPressable>
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: {
      flex: 1,
    },
    contentInner: u.narrowColumn,
    backButton: u.backButton,
    backButtonText: u.backButtonText,
    card: u.card,
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
      marginBottom: Spacing.sm,
    },
    chip: {
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.xs,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceTertiary,
    },
    chipActive: {
      backgroundColor: c.tint,
    },
    chipText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.text,
    },
    chipTextActive: {
      color: '#FFFFFF',
    },
    sectionTitle: {
      ...Typography.title3,
      marginBottom: Spacing.md,
      color: c.text,
    },
    sectionSubTitle: {
      ...u.sectionTitle,
      marginTop: Spacing.xs,
      paddingHorizontal: 0,
    },
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xs - 2,
    },
    input: {
      ...u.input,
      marginBottom: Spacing.md,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
    },
    hint: {
      ...u.hint,
      marginTop: Spacing.xs - 2,
      marginBottom: Spacing.md,
    },
    statusBox: {
      backgroundColor: c.surfaceSecondary,
      borderRadius: Radius.md,
      padding: Spacing.sm,
      marginTop: Spacing.sm,
    },
    statusText: {
      ...Typography.subhead,
      color: c.text,
      fontWeight: '600',
    },
    statusRemaining: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: 2,
    },
    statusDue: {
      color: c.danger,
      fontWeight: '700',
    },
    clearLink: {
      ...Typography.footnote,
      color: c.tint,
      fontWeight: '600',
      marginTop: Spacing.xs,
    },
    saveButton: {
      ...u.primaryButton,
      marginTop: Spacing.xs,
    },
    saveButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
    // Wie der "Pickerl erledigt"-Button beim LKW.
    pickerlButton: {
      ...u.primaryButton,
      backgroundColor: scheme === 'dark' ? c.surfaceTertiary : Colors.ui.tertiary,
      marginTop: Spacing.md,
    },
    pickerlButtonText: {
      ...u.primaryButtonText,
      color: '#FFFFFF',
    },
    deleteButton: {
      ...u.tintedButton,
      marginTop: Spacing.md,
    },
    deleteButtonText: u.tintedButtonText,
  });
};
