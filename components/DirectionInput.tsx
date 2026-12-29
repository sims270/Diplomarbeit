import { DIRECTION_SUGGESTIONS, setOrderDirection } from '@/app/services/revenueListService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Richtung einer Komplettladung ("hin", "her", "FR - DE") eintragen —
 * dieselbe Eingabe in der Umsatzliste (DirectionSection) und in der Rechnung
 * (InvoiceForm). Gespeichert wird sofort in orders.direction, unabhängig vom
 * Speichern der Rechnung: Was an einer Stelle eingetragen ist, steht so auch
 * an der anderen.
 */
export function DirectionInput({
  orderId,
  savedDirection,
  onSaved,
}: {
  orderId: string;
  /** Der gespeicherte Stand — markiert den passenden Vorschlag. */
  savedDirection: string;
  onSaved: (direction: string) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const [direction, setDirection] = useState(savedDirection);
  const [isSaving, setIsSaving] = useState(false);

  const save = async (value: string) => {
    setIsSaving(true);
    try {
      await setOrderDirection(orderId, value);
      const saved = value.trim();
      setDirection(saved);
      onSaved(saved);
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('chefUmsatzliste', 'alertSaveFailed')
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <View style={styles.directionRow}>
        <View style={styles.directionField}>
          <Text style={styles.label}>{t('chefUmsatzliste', 'directionLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={direction}
            onChangeText={setDirection}
            placeholder={t('chefUmsatzliste', 'directionPlaceholder')}
            editable={!isSaving}
            onSubmitEditing={() => save(direction)}
          />
        </View>
        <FluidPressable
          style={[styles.saveButton, isSaving && styles.buttonDisabled]}
          onPress={() => save(direction)}
          disabled={isSaving}
        >
          {isSaving ? (
            <ActivityIndicator size="small" color="white" />
          ) : (
            <Text style={styles.saveButtonText}>
              {direction.trim() && direction.trim() === savedDirection
                ? '✓'
                : t('chefUmsatzliste', 'saveButton')}
            </Text>
          )}
        </FluidPressable>
      </View>

      {/* Ein Tippen auf einen Vorschlag speichert gleich — das ist der
          Normalfall, für "FR - DE" bleibt das Textfeld. */}
      <View style={styles.suggestionRow}>
        {DIRECTION_SUGGESTIONS.map((suggestion) => (
          <FluidPressable
            key={suggestion}
            style={[styles.suggestionChip, savedDirection === suggestion && styles.chipActive]}
            onPress={() => save(suggestion)}
            disabled={isSaving}
          >
            <Text
              style={[styles.suggestionText, savedDirection === suggestion && styles.chipTextActive]}
            >
              {suggestion}
            </Text>
          </FluidPressable>
        ))}
      </View>
    </>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    input: {
      ...u.input,
      marginBottom: 0,
      paddingHorizontal: Spacing.sm,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      fontVariant: ['tabular-nums'],
    },
    saveButton: {
      ...u.primaryButton,
      minHeight: 48,
      minWidth: 96,
      paddingHorizontal: Spacing.md,
    },
    saveButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
    directionRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: Spacing.xs,
    },
    directionField: {
      flex: 1,
    },
    label: {
      ...Typography.caption2,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xxs,
    },
    suggestionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs - 2,
      marginTop: Spacing.sm,
    },
    suggestionChip: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.surfaceTertiary,
    },
    chipActive: {
      backgroundColor: c.tintFill,
    },
    suggestionText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    chipTextActive: {
      color: c.onTint,
    },
  });
};
