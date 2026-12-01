import {
  addCar,
  CAR_PICKERL_YEARS,
  checkCarPlate,
  getCars,
  parseYearBuilt,
  type Car,
} from '@/app/services/carService';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

/**
 * Einen Auflieger eintragen. Genehmigungen kommen erst im Bearbeiten-Screen
 * dazu, dafür braucht es den angelegten Auflieger.
 */
export default function CreateCarScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const [plate, setPlate] = useState('');
  const [description, setDescription] = useState('');
  const [yearBuilt, setYearBuilt] = useState('');
  const [validityYears, setValidityYears] = useState(1);
  const [pickerlDate, setPickerlDate] = useState('');
  const [cars, setCars] = useState<Car[]>([]);
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    // Nur für den Hinweis auf Doppelte. Fehlt die Liste, lehnt die Datenbank
    // ein vorhandenes Kennzeichen trotzdem ab.
    getCars()
      .then(setCars)
      .catch(() => setCars([]));
  }, []);

  const handleAdd = async () => {
    const cleanPlate = plate.trim().toUpperCase();
    if (!cleanPlate) {
      showAlert(t('common', 'error'), t('cars', 'alertEmptyPlate'));
      return;
    }

    // Wechselkennzeichen sind erlaubt, dann unterscheidet die Beschreibung.
    const plateProblem = checkCarPlate(cars, cleanPlate, description);
    if (plateProblem === 'needsDescription') {
      showAlert(t('common', 'error'), t('cars', 'alertSharedPlateNeedsDescription'));
      return;
    }
    if (plateProblem === 'duplicate') {
      showAlert(t('common', 'error'), `"${cleanPlate}" ${t('cars', 'alertDuplicate')}`);
      return;
    }

    const year = parseYearBuilt(yearBuilt);
    if (year === 'invalid') {
      showAlert(t('common', 'error'), t('vehicles', 'alertInvalidYear'));
      return;
    }

    setIsAdding(true);
    try {
      await addCar({
        plate: cleanPlate,
        description,
        yearBuilt: year,
        pickerlValidityYears: validityYears,
        pickerlDueDate: pickerlDate || null,
      });
      showAlert(t('common', 'success'), `"${cleanPlate}" ${t('cars', 'alertAdded')}`);
      router.back();
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('cars', 'alertAddFailed')
      );
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('cars', 'newHeaderSubtitle')} code="CH" />

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.contentInner}
        keyboardShouldPersistTaps="handled"
      >
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('cars', 'addSectionTitle')}</Text>
          <Text style={styles.sectionDescription}>{t('cars', 'hint')}</Text>

          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={plate}
            onChangeText={setPlate}
            placeholder={t('cars', 'addPlaceholder')}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!isAdding}
          />
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={description}
            onChangeText={setDescription}
            placeholder={t('cars', 'descriptionPlaceholder')}
            editable={!isAdding}
          />
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={yearBuilt}
            onChangeText={setYearBuilt}
            placeholder={t('vehicles', 'yearPlaceholder')}
            keyboardType="numeric"
            maxLength={4}
            editable={!isAdding}
          />
          <DateField
            value={pickerlDate}
            onChange={setPickerlDate}
            placeholder={t('cars', 'pickerlPlaceholder')}
          />

          <Text style={styles.label}>{t('cars', 'pickerlValidityLabel')}</Text>
          <View style={styles.chipRow}>
            {CAR_PICKERL_YEARS.map((years) => {
              const active = years === validityYears;
              return (
                <FluidPressable
                  key={years}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setValidityYears(years)}
                  disabled={isAdding}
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
            style={[styles.createButton, isAdding && styles.buttonDisabled]}
            onPress={handleAdd}
            disabled={isAdding}
          >
            {isAdding ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.createButtonText}>{t('cars', 'addButton')}</Text>
            )}
          </FluidPressable>
        </View>
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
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
    sectionTitle: {
      ...Typography.title3,
      marginBottom: Spacing.xxs,
      color: c.text,
    },
    sectionDescription: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginBottom: Spacing.md,
    },
    input: {
      ...u.input,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      marginBottom: Spacing.sm,
    },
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
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: Spacing.xs,
      marginBottom: Spacing.xs - 2,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.sm,
    },
    createButton: {
      ...u.primaryButton,
      marginTop: Spacing.xs,
    },
    createButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
  });
};
