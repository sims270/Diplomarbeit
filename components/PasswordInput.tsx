import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  type TextInputProps,
  type TextStyle,
  View,
  type ViewStyle,
} from 'react-native';

const ICON_SIZE = 22;
const BUTTON_WIDTH = 44;

const MARGIN_KEYS = [
  'margin',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'marginHorizontal',
  'marginVertical',
  'marginStart',
  'marginEnd',
] as const;

/**
 * Passwortfeld mit Auge zum Ein- und Ausblenden. Nimmt dieselben Props wie
 * ein TextInput; secureTextEntry setzt es selbst.
 */
export function PasswordInput({ style, editable, ...props }: Omit<TextInputProps, 'secureTextEntry'>) {
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  // Außenabstände gehören an die Hülle: Sonst zählt z. B. marginBottom zur
  // Höhe der Hülle, und das Auge säße nicht mehr mittig im Feld.
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const outer: ViewStyle = {};
  const inner: TextStyle = { ...flat };
  for (const key of MARGIN_KEYS) {
    if (flat[key] !== undefined) {
      (outer as Record<string, unknown>)[key] = flat[key];
      delete (inner as Record<string, unknown>)[key];
    }
  }
  if (flat.width !== undefined) outer.width = flat.width;
  if (flat.flex !== undefined) outer.flex = flat.flex;
  if (flat.alignSelf !== undefined) outer.alignSelf = flat.alignSelf;

  return (
    <View style={[styles.wrapper, outer]}>
      <TextInput
        {...props}
        editable={editable}
        style={[inner, { paddingRight: BUTTON_WIDTH }]}
        secureTextEntry={!visible}
      />
      <Pressable
        onPress={() => setVisible((v) => !v)}
        disabled={editable === false}
        style={styles.toggle}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={visible ? t('common', 'hidePassword') : t('common', 'showPassword')}
      >
        <MaterialIcons
          name={visible ? 'visibility-off' : 'visibility'}
          size={ICON_SIZE}
          color={c.textSecondary}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'relative',
    justifyContent: 'center',
  },
  toggle: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: BUTTON_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
