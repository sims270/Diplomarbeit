import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Häkchen "Gutschrift statt Rechnung" unter dem Auftraggeber im
 * Auftragsformular (OwnOrderForm, ExternalOrderForm). Vorbelegt vom Kunden
 * (site_companies.sends_credit_note), im einzelnen Auftrag änderbar.
 */
export function CreditNoteCheckbox({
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
        <Text style={styles.checkboxText}>{t('creditNote', 'formCheckbox')}</Text>
      </FluidPressable>
      {checked && <Text style={styles.hint}>{t('creditNote', 'formHint')}</Text>}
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
