import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useState } from 'react';
import { FlatList, Modal, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Textfeld mit Auswahlliste (▾), wie die Tankstelle in der Tankliste: die
 * üblichen Werte antippen, Seltenes trotzdem frei eintippen.
 */
export function ComboField({
  value,
  onChange,
  options,
  title,
  placeholder,
  onSelect,
  multiline,
}: {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  /** Überschrift der Auswahlliste */
  title: string;
  placeholder?: string;
  /**
   * Statt onChange beim Antippen eines Eintrags: Für Vorlagen, die mehr als
   * dieses Feld füllen (Rechnung ohne Auftrag, Empfänger samt Anschrift).
   */
  onSelect?: (option: string) => void;
  multiline?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <View style={styles.row}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.flex]}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          multiline={multiline}
        />
        <FluidPressable
          style={styles.chevronButton}
          onPress={() => setIsOpen(true)}
          accessibilityLabel={title}
        >
          <Text style={styles.chevron}>▾</Text>
        </FluidPressable>
      </View>

      <Modal visible={isOpen} transparent animationType="slide" onRequestClose={() => setIsOpen(false)}>
        <View style={styles.modalOverlay}>
          <BlurSurface
            intensity={30}
            tint="dark"
            fallbackColor="rgba(0,0,0,0.6)"
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{title}</Text>
              <FluidPressable onPress={() => setIsOpen(false)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            <FlatList
              data={options}
              keyExtractor={(item) => item}
              renderItem={({ item }) => (
                <FluidPressable
                  style={styles.option}
                  onPress={() => {
                    if (onSelect) onSelect(item);
                    else onChange(item);
                    setIsOpen(false);
                  }}
                >
                  <Text style={[styles.optionText, item === value && styles.optionTextActive]}>{item}</Text>
                </FluidPressable>
              )}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs },
    // minWidth: Im Browser hat ein Textfeld sonst eine feste Mindestbreite und
    // schiebt den Pfeil in schmalen Spalten über den Rand.
    flex: { flex: 1, minWidth: 0 },
    input: { ...u.input, backgroundColor: c.surfaceSecondary, borderColor: 'transparent' },
    chevronButton: {
      ...u.field,
      width: 48,
      flexShrink: 0,
      paddingHorizontal: 0,
      justifyContent: 'center',
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
    },
    chevron: u.chevron,
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    option: u.option,
    optionText: u.optionText,
    optionTextActive: { color: c.tint, fontWeight: '600' },
  });
};
