import { useAuth } from '@/app/context/AuthContext';
import { type MyExternalAccess, setMyPassword } from '@/app/services/externalDriverOrderService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { PasswordInput } from '@/components/PasswordInput';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { MIN_PASSWORD_LENGTH } from '@/lib/passwordPolicy';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

// Kennungen aus set-external-password.
const ERROR_KEYS = {
  PASSWORD_TOO_SHORT: 'setPasswordTooShort',
  PASSWORD_TOO_LONG: 'setPasswordTooLong',
  PASSWORD_UNCHANGED: 'setPasswordUnchanged',
  WEAK_PASSWORD: 'setPasswordWeak',
} as const;

// Der Stand hat sich inzwischen geändert (Frist um, Kollege war schneller):
// neu laden statt eine Meldung zeigen, die nicht weiterhilft.
const STALE_ERRORS = ['ONE_TIME_PASSWORD_EXPIRED', 'PASSWORD_ALREADY_SET', 'NO_ACTIVE_ACCESS'];

interface SetPasswordStepProps {
  access: MyExternalAccess;
  /** Zugang neu laden, nach dem Wechsel oder wenn der Stand veraltet ist. */
  onDone: () => Promise<void>;
}

/**
 * Vor den Aufträgen des fremden Fahrers (app/external/_layout.tsx): das
 * Einmalpasswort aus der Mail gegen ein eigenes tauschen.
 */
export function SetPasswordStep({ access, onDone }: SetPasswordStepProps) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const { login, logout } = useAuth();

  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async () => {
    // Ohne Rand, wie bei allen neuen Passwörtern: Er geht beim Kopieren verloren.
    const next = password.trim();
    if (next.length < MIN_PASSWORD_LENGTH) {
      setError(t('externalDriver', 'setPasswordTooShort'));
      return;
    }
    if (next !== repeat.trim()) {
      setError(t('externalDriver', 'setPasswordMismatch'));
      return;
    }

    setBusy(true);
    setError('');
    try {
      await setMyPassword(next);
      // Der Wechsel hat alle Sitzungen beendet, auch diese.
      const result = await login(access.username, next);
      if (!result.success) {
        showAlert(t('externalDriver', 'setPasswordLoginAgain'));
        await logout();
        return;
      }
      await onDone();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      if (STALE_ERRORS.includes(message)) {
        await onDone();
        return;
      }
      const key = ERROR_KEYS[message as keyof typeof ERROR_KEYS];
      setError(t('externalDriver', key ?? 'setPasswordFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.card}>
        <Text style={styles.title}>
          {t('externalDriver', access.oneTimeExpired ? 'oneTimeExpiredTitle' : 'setPasswordTitle')}
        </Text>
        <Text style={styles.intro}>
          {t('externalDriver', access.oneTimeExpired ? 'oneTimeExpiredText' : 'setPasswordIntro')}
        </Text>

        {access.oneTimeExpired ? null : (
          <>
            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
            <PasswordInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('externalDriver', 'setPasswordNew')}
              accessibilityLabel={t('externalDriver', 'setPasswordNew')}
              value={password}
              onChangeText={setPassword}
              editable={!busy}
              autoCapitalize="none"
              autoComplete="new-password"
            />
            <PasswordInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('externalDriver', 'setPasswordRepeat')}
              accessibilityLabel={t('externalDriver', 'setPasswordRepeat')}
              value={repeat}
              onChangeText={setRepeat}
              onSubmitEditing={handleSave}
              editable={!busy}
              autoCapitalize="none"
              autoComplete="new-password"
            />
            <FluidPressable
              style={[styles.button, busy && styles.disabled]}
              onPress={handleSave}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.buttonText}>{t('externalDriver', 'setPasswordButton')}</Text>
              )}
            </FluidPressable>
            <Text style={styles.hint}>{t('externalDriver', 'setPasswordShareHint')}</Text>
          </>
        )}

        <FluidPressable style={styles.link} onPress={logout} disabled={busy}>
          <Text style={styles.linkText}>{t('externalDriver', 'setPasswordLogout')}</Text>
        </FluidPressable>
      </View>
    </ScrollView>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    screen: u.screen,
    content: {
      flexGrow: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.gutter,
      paddingVertical: Spacing.xl,
    },
    // Wie die Karte der Anmeldung (app/(auth)/login.tsx).
    card: {
      width: '100%',
      maxWidth: 420,
      backgroundColor: c.surface,
      borderRadius: Radius.xl,
      padding: theme.isTablet ? Spacing.xl : Spacing.lg,
      ...shadow(3, theme.scheme),
    },
    title: {
      ...Typography.title1,
      color: c.text,
      marginBottom: Spacing.xs,
      textAlign: 'center',
    },
    intro: {
      ...Typography.body,
      color: c.textSecondary,
      marginBottom: Spacing.lg,
      textAlign: 'center',
    },
    errorBox: {
      padding: Spacing.sm,
      borderRadius: Radius.md,
      marginBottom: Spacing.md,
      backgroundColor: c.dangerSoft,
    },
    errorText: {
      ...Typography.body,
      color: c.danger,
    },
    input: {
      ...u.input,
      marginBottom: Spacing.sm,
    },
    button: {
      ...u.primaryButton,
      marginTop: Spacing.xs,
    },
    buttonText: u.primaryButtonText,
    disabled: u.disabled,
    hint: {
      ...u.hint,
      textAlign: 'center',
    },
    link: {
      minHeight: Layout.minTouch,
      alignItems: 'center',
      justifyContent: 'center',
    },
    linkText: {
      ...Typography.body,
      color: c.tint,
    },
  });
};
