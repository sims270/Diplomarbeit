import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, type ScrollViewProps } from 'react-native';

/**
 * ScrollView für lange Formulare (Auftrag, Fremdauftrag, Rechnung): Auf dem
 * iPhone schiebt sich der Inhalt über die Tastatur, statt dass sie die unteren
 * Felder verdeckt. Gleiches Muster wie in der Tankliste (app/driver/tankliste.tsx).
 * keyboardShouldPersistTaps: Ein Knopf reagiert schon beim ersten Antippen,
 * auch wenn die Tastatur noch offen ist.
 */
export function FormScrollView({ children, ...props }: ScrollViewProps) {
  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView keyboardShouldPersistTaps="handled" {...props}>
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
