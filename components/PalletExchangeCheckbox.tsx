import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Häkchen "Tauschpaletten" beim Ladegut im Auftragsformular (OwnOrderForm,
 * ExternalOrderForm). Angehakt trägt der Fahrer im Auftrag ein, wie viele
 * Europaletten er getauscht hat (components/PalletExchangePicker.tsx).
 * Aufgebaut wie CreditNoteCheckbox.
 */
export function PalletExchangeCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  return (
    <View>
      <FluidPressable
        style={styles.checkboxRow}
        onPress={() => onChange(!checked)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
      >
        <MaterialIcons
          name={checked ? 'check-box' : 'check-box-outline-blank'}
          style={styles.checkbox}
        />
        <Text style={styles.checkboxText}>{t('pallets', 'formCheckbox')}</Text>
      </FluidPressable>
      {checked && <Text style={styles.hint}>{t('pallets', 'formHint')}</Text>}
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
      marginTop: Spacing.xs,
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
    hint: u.hint,
  });
};
