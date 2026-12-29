import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { DateRangeField } from '@/components/DateRangeField';
import { TimeField } from '@/components/TimeField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { emptyStop, type ExtraStop } from '@/lib/extraStops';
import { StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Häkchen "Mehrere Ladestellen" bzw. "Mehrere Entladestellen" unter der
 * ersten Stelle im Auftragsformular (OwnOrderForm, ExternalOrderForm).
 * Angehakt zeigt es die weiteren Stellen — je Firma, Adresse, Termin,
 * Referenz und Ladegut —
 * und "+ weitere …" für beliebig viele. Bleibt die Firma leer, gilt die der
 * ersten Stelle (lib/extraStops.ts, companyOf).
 *
 * Kein eigener Zustand: angehakt heißt "es gibt weitere Stellen". Abhaken
 * entfernt sie wieder.
 *
 * Bei den Entladestellen stehen Referenz und Ladegut nicht hier, sondern
 * links bei der Ladestelle (UnloadingStopDetails) — dort trägt der Chef ein,
 * was er beim Laden für welche Entladestelle bekommt.
 */
export function ExtraStopsEditor({
  kind,
  stops,
  onChange,
  firstCompany,
  onPickCompany,
}: {
  kind: 'loading' | 'unloading';
  stops: ExtraStop[];
  onChange: (stops: ExtraStop[]) => void;
  /** Firma der ersten Stelle — steht als Vorschlag im leeren Firmenfeld. */
  firstCompany: string;
  /** Öffnet die Firmenliste des Formulars für die Stelle mit diesem Index. */
  onPickCompany?: (index: number) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const isLoading = kind === 'loading';
  const checked = stops.length > 0;

  const update = (index: number, field: keyof ExtraStop) => (value: string) =>
    onChange(stops.map((stop, i) => (i === index ? { ...stop, [field]: value } : stop)));

  return (
    <View>
      <FluidPressable
        style={styles.checkboxRow}
        onPress={() => onChange(checked ? [] : [emptyStop()])}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
      >
        <MaterialIcons
          name={checked ? 'check-box' : 'check-box-outline-blank'}
          style={styles.checkbox}
        />
        <Text style={styles.checkboxText}>
          {t('extraStops', isLoading ? 'multipleLoading' : 'multipleUnloading')}
        </Text>
      </FluidPressable>

      {stops.map((stop, index) => (
        <View key={index} style={styles.stop}>
          <View style={styles.stopHeader}>
            <Text style={styles.stopTitle}>
              {t('extraStops', isLoading ? 'loadingStop' : 'unloadingStop').replace(
                '{n}',
                String(index + 2)
              )}
            </Text>
            <FluidPressable
              onPress={() => onChange(stops.filter((_, i) => i !== index))}
              hitSlop={8}
              accessibilityLabel={t('extraStops', 'remove')}
            >
              <MaterialIcons name="close" style={styles.removeIcon} />
            </FluidPressable>
          </View>
          <Text style={styles.hint}>{t('extraStops', 'sameCompany')}</Text>
          <DateRangeField
            from={stop.date}
            until={stop.dateUntil}
            onChangeFrom={update(index, 'date')}
            onChangeUntil={update(index, 'dateUntil')}
            placeholder={t('extraStops', 'dateLabel')}
          />
          <View style={styles.timeRow}>
            <View style={styles.timeInput}>
              <TimeField
                value={stop.timeFrom}
                onChange={update(index, 'timeFrom')}
                placeholder={t('extraStops', 'timeFromLabel')}
              />
            </View>
            <View style={styles.timeInput}>
              <TimeField
                value={stop.timeUntil}
                onChange={update(index, 'timeUntil')}
                placeholder={t('extraStops', 'timeUntilLabel')}
              />
            </View>
          </View>
          <View style={styles.comboRow}>
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={[styles.input, styles.comboInput]}
              placeholder={
                firstCompany.trim()
                  ? t('extraStops', 'companyPlaceholderSame').replace('{company}', firstCompany.trim())
                  : t('extraStops', 'companyLabel')
              }
              value={stop.company}
              onChangeText={update(index, 'company')}
            />
            {onPickCompany && (
              <FluidPressable
                style={styles.comboChevronButton}
                onPress={() => onPickCompany(index)}
              >
                <Text style={styles.selectChevron}>▾</Text>
              </FluidPressable>
            )}
          </View>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('extraStops', 'addressLabel')}
            value={stop.address}
            onChangeText={update(index, 'address')}
          />
          {isLoading && (
            <>
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.input}
                placeholder={t('extraStops', 'referenceLabel')}
                value={stop.reference}
                onChangeText={update(index, 'reference')}
              />
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.input}
                placeholder={t('extraStops', 'cargoLabel')}
                value={stop.cargo}
                onChangeText={update(index, 'cargo')}
              />
            </>
          )}
        </View>
      ))}

      {checked && (
        <FluidPressable style={styles.addButton} onPress={() => onChange([...stops, emptyStop()])}>
          <Text style={styles.addButtonText}>
            {t('extraStops', isLoading ? 'addLoading' : 'addUnloading')}
          </Text>
        </FluidPressable>
      )}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    checkboxRow: {
      ...u.field,
      justifyContent: 'flex-start',
    },
    checkbox: {
      fontSize: 20,
      color: c.tint,
    },
    checkboxText: {
      ...Typography.body,
      color: c.text,
      flexShrink: 1,
    },
    stop: {
      marginTop: Spacing.sm,
      paddingLeft: Spacing.sm,
      borderLeftWidth: 3,
      borderLeftColor: c.tint,
    },
    stopHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    stopTitle: {
      ...Typography.headline,
      color: c.text,
    },
    removeIcon: {
      fontSize: 20,
      color: c.textSecondary,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.xs,
    },
    input: u.input,
    // Firmenfeld mit Auswahlknopf wie bei der ersten Stelle (OwnOrderForm).
    comboRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.xs,
    },
    comboInput: {
      flex: 1,
    },
    comboChevronButton: {
      ...u.field,
      width: 48,
      paddingHorizontal: 0,
      justifyContent: 'center',
    },
    selectChevron: u.chevron,
    timeRow: {
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    timeInput: {
      flex: 1,
    },
    addButton: {
      alignSelf: 'flex-start',
      paddingVertical: Spacing.xs,
      marginTop: Spacing.xs,
    },
    addButtonText: {
      ...Typography.body,
      fontWeight: '600',
      color: c.tint,
    },
  });
};
