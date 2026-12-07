import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { isInvalidDateRange } from '@/lib/dateFormat';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Lade-/Entladedatum mit freiwilligem "bis" für einen Zeitraum ("08.12. bis
 * 09.12."). Leeres "bis" = ein einzelner Tag wie bisher. Das ✕ leert "bis"
 * wieder — der native Datumswähler kann selbst nichts leeren.
 */
export function DateRangeField({
  from,
  until,
  onChangeFrom,
  onChangeUntil,
  placeholder,
}: {
  from: string;
  until: string;
  onChangeFrom: (iso: string) => void;
  onChangeUntil: (iso: string) => void;
  placeholder: string;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  return (
    <View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <DateField value={from} onChange={onChangeFrom} placeholder={placeholder} />
        </View>
        <View style={styles.flex}>
          <DateField value={until} onChange={onChangeUntil} placeholder={t('dateRange', 'untilPlaceholder')} />
        </View>
        {!!until && (
          <FluidPressable
            style={styles.clearButton}
            onPress={() => onChangeUntil('')}
            hitSlop={8}
            accessibilityLabel={t('dateRange', 'clearUntil')}
          >
            <MaterialIcons name="close" style={styles.clearIcon} />
          </FluidPressable>
        )}
      </View>
      {isInvalidDateRange(from, until) && <Text style={styles.error}>{t('dateRange', 'invalid')}</Text>}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs },
    flex: { flex: 1 },
    clearButton: { height: 48, justifyContent: 'center', paddingHorizontal: Spacing.xs },
    clearIcon: { fontSize: 20, color: c.textSecondary },
    error: { color: c.tint, fontWeight: '600', marginBottom: Spacing.xs },
  });
};
