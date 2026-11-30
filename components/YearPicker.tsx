import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { StyleSheet, Text, View } from 'react-native';

export const currentYear = () => new Date().getFullYear();

/**
 * Jahresauswahl "‹ 2026 ›", aufgebaut wie components/MonthPicker.tsx. Über
 * das laufende Jahr hinaus lässt sich nicht blättern.
 */
export function YearPicker({ year, onChange }: { year: number; onChange: (year: number) => void }) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();
  const isCurrentYear = year >= currentYear();

  return (
    <View style={styles.row}>
      <FluidPressable
        style={styles.button}
        onPress={() => onChange(year - 1)}
        accessibilityLabel={t('common', 'prevYear')}
      >
        <Text style={styles.buttonText}>‹</Text>
      </FluidPressable>
      <Text style={styles.label}>{year}</Text>
      <FluidPressable
        style={[styles.button, isCurrentYear && styles.buttonDisabled]}
        onPress={() => onChange(year + 1)}
        disabled={isCurrentYear}
        accessibilityLabel={t('common', 'nextYear')}
      >
        <Text style={styles.buttonText}>›</Text>
      </FluidPressable>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    button: {
      width: Layout.minTouch,
      height: Layout.minTouch,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceTertiary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonDisabled: u.disabled,
    buttonText: {
      ...Typography.title3,
      color: c.text,
    },
    label: {
      ...Typography.headline,
      color: c.text,
      textAlign: 'center',
      flexShrink: 1,
    },
  });
};
