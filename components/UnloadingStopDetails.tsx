import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import type { ExtraStop } from '@/lib/extraStops';
import { StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Referenz und Ladegut je Entladestelle, links bei der Ladestelle: Beim
 * Laden bekommt der Chef für jede Entladestelle eine eigene Referenz und weiß,
 * welches Ladegut wohin geht. Erscheint statt der einzelnen Felder Referenz
 * und Ladegut, sobald "Mehrere Entladestellen" angehakt ist.
 *
 * Gespeichert wird wie bisher: Entladestelle 1 in den Feldern des Auftrags
 * (Referenz, Ladegut), jede weitere in ihrer Stelle (ExtraStop.reference,
 * ExtraStop.cargo). PDF und Rechnung bleiben dadurch unverändert.
 */
export function UnloadingStopDetails({
  reference,
  cargo,
  onChangeReference,
  onChangeCargo,
  unloadingStops,
  onChangeUnloadingStops,
}: {
  reference: string;
  cargo: string;
  onChangeReference: (value: string) => void;
  onChangeCargo: (value: string) => void;
  unloadingStops: ExtraStop[];
  onChangeUnloadingStops: (stops: ExtraStop[]) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();

  const updateStop = (index: number, field: 'reference' | 'cargo') => (value: string) =>
    onChangeUnloadingStops(
      unloadingStops.map((stop, i) => (i === index ? { ...stop, [field]: value } : stop))
    );

  // Entladestelle 1 = Felder des Auftrags, ab 2 die weiteren Stellen.
  const references = [
    { value: reference, onChange: onChangeReference },
    ...unloadingStops.map((stop, i) => ({ value: stop.reference, onChange: updateStop(i, 'reference') })),
  ];
  const cargos = [
    { value: cargo, onChange: onChangeCargo },
    ...unloadingStops.map((stop, i) => ({ value: stop.cargo, onChange: updateStop(i, 'cargo') })),
  ];

  const field = (labelKey: 'referenceForUnloading' | 'cargoForUnloading') =>
    function renderField(entry: { value: string; onChange: (value: string) => void }, index: number) {
      const label = t('extraStops', labelKey).replace('{n}', String(index + 1));
      return (
        <View key={`${labelKey}-${index}`}>
          <Text style={styles.label}>{label}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={label}
            value={entry.value}
            onChangeText={entry.onChange}
          />
        </View>
      );
    };

  return (
    <View>
      {references.map(field('referenceForUnloading'))}
      {cargos.map(field('cargoForUnloading'))}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    // Bleibt sichtbar, wenn das Feld gefüllt ist — der Platzhalter nicht.
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      marginBottom: Spacing.xxs,
    },
    input: u.input,
  });
};
