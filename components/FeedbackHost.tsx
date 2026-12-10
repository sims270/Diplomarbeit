import { useEffect, useRef } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { clearToast, closeDialog, useCurrentDialog, useCurrentToast } from '@/lib/alert';
import { useReducedMotion } from '@/lib/motion/reducedMotion';

const TOAST_DURATION_MS = 2500;
// Höhe der Tab-Leiste (components/ChefTabBar.tsx, app/driver/_layout.tsx):
// Der Hinweis soll darüber stehen, nicht darauf.
const TAB_BAR_HEIGHT = 56;

/**
 * Zeigt die Dialoge und Hinweise aus lib/alert.ts an. Einmal in
 * app/_layout.tsx eingebunden, damit eine Meldung auch nach einem
 * Seitenwechsel (router.back() direkt nach showAlert) sichtbar bleibt.
 */
export function FeedbackHost() {
  return (
    <>
      <DialogLayer />
      <ToastLayer />
    </>
  );
}

function DialogLayer() {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();
  const dialog = useCurrentDialog();

  if (!dialog) return null;

  const isConfirm = dialog.kind === 'confirm';
  const cancel = () => closeDialog(dialog.id, false);
  // Eine reine Meldung bestätigt man nur; Esc und Tippen daneben schließen sie.
  const dismiss = () => closeDialog(dialog.id, !isConfirm);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={dismiss}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel={t('common', 'cancel')}
        />
        <View style={styles.dialog} accessibilityRole="alert" accessibilityViewIsModal>
          <Text style={styles.title}>{dialog.title}</Text>
          {dialog.message ? <Text style={styles.message}>{dialog.message}</Text> : null}

          <View style={styles.buttons}>
            {isConfirm && (
              <FluidPressable style={styles.secondaryButton} onPress={cancel}>
                <Text style={styles.secondaryButtonText}>
                  {dialog.cancelText ?? t('common', 'cancel')}
                </Text>
              </FluidPressable>
            )}
            <FluidPressable
              style={[styles.primaryButton, dialog.destructive && styles.destructiveButton]}
              onPress={() => closeDialog(dialog.id, true)}
            >
              <Text style={styles.primaryButtonText}>{dialog.confirmText ?? 'OK'}</Text>
            </FluidPressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function ToastLayer() {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const toast = useCurrentToast();
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!toast) return;
    if (reducedMotion) {
      opacity.setValue(1);
    } else {
      opacity.setValue(0);
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }).start();
    }
    const timer = setTimeout(() => clearToast(toast.id), TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [toast, reducedMotion, opacity]);

  if (!toast) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.toastWrap, { bottom: insets.bottom + TAB_BAR_HEIGHT + Spacing.md }]}
    >
      <Animated.View style={[styles.toast, { opacity }]} accessibilityLiveRegion="polite">
        <Text style={styles.toastText}>{toast.message}</Text>
      </Animated.View>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: c.overlay,
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.lg,
    },
    dialog: {
      width: '100%',
      maxWidth: 420,
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      ...shadow(3, scheme),
    },
    title: {
      ...Typography.headline,
      color: c.text,
    },
    message: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: Spacing.xs,
    },
    buttons: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: Spacing.sm,
      marginTop: Spacing.lg,
    },
    primaryButton: {
      ...u.primaryButton,
      minHeight: Layout.minTouch,
    },
    primaryButtonText: u.primaryButtonText,
    destructiveButton: {
      backgroundColor: c.danger,
    },
    secondaryButton: {
      ...u.secondaryButton,
      minHeight: Layout.minTouch,
    },
    secondaryButtonText: u.secondaryButtonText,
    toastWrap: {
      position: 'absolute',
      left: Spacing.md,
      right: Spacing.md,
      alignItems: 'center',
    },
    toast: {
      maxWidth: 480,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.sm,
      borderRadius: Radius.pill,
      // Umgekehrte Farben: hebt sich in Hell und Dunkel gleich gut ab.
      backgroundColor: c.text,
      ...shadow(2, scheme),
    },
    toastText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.background,
      textAlign: 'center',
    },
  });
};
