import { useAuth } from '@/app/context/AuthContext';
import { sendMfaCode, verifyMfaCode } from '@/app/services/mfaService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

// Wie in mfa_request_code: Vorher lehnt der Server ab.
const RESEND_SECONDS = 60;

// Kennungen aus mfa-send-code und mfa-verify-code.
const ERROR_KEYS = {
  MFA_EMAIL_REQUIRED: 'errorEmailInvalid',
  MFA_EMAIL_INVALID: 'errorEmailInvalid',
  MFA_WAIT: 'errorWait',
  MFA_TOO_MANY: 'errorTooMany',
  MFA_SEND_FAILED: 'errorSendFailed',
  MFA_CODE_WRONG: 'errorCodeWrong',
  MFA_CODE_EXPIRED: 'errorCodeExpired',
  MFA_TOO_MANY_ATTEMPTS: 'errorTooManyAttempts',
} as const;

/** Zweiter Schritt der Anmeldung: Code per E-Mail (app/(auth)/login.tsx). */
export function MfaStep({ userId, maskedEmail }: { userId: string; maskedEmail: string | null }) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const { logout, refreshMfa } = useAuth();

  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      const key = ERROR_KEYS[message as keyof typeof ERROR_KEYS];
      setError(t('mfa', key ?? 'errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const handleSend = () => {
    if (!maskedEmail && !email.trim()) {
      setError(t('mfa', 'errorEmailInvalid'));
      return;
    }
    run(async () => {
      setSentTo(await sendMfaCode(maskedEmail ? undefined : email));
      setCode('');
      setWait(RESEND_SECONDS);
    });
  };

  const handleVerify = () => {
    if (!/^\d{6}$/.test(code)) {
      setError(t('mfa', 'errorCodeWrong'));
      return;
    }
    run(async () => {
      await verifyMfaCode(userId, code);
      await refreshMfa();
    });
  };

  const intro = sentTo
    ? t('mfa', 'codeSent').replace('{email}', sentTo)
    : maskedEmail
      ? t('mfa', 'introKnown').replace('{email}', maskedEmail)
      : t('mfa', 'introSetup');

  return (
    <View>
      <Text style={styles.title}>{t('mfa', 'title')}</Text>
      <Text style={styles.intro}>{intro}</Text>

      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {sentTo ? (
        <>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={[styles.input, styles.codeInput]}
            placeholder={t('mfa', 'codePlaceholder')}
            accessibilityLabel={t('mfa', 'codePlaceholder')}
            value={code}
            // Beim Einfügen aus der Mail kommen oft Leerzeichen mit.
            onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
            onSubmitEditing={handleVerify}
            editable={!busy}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            autoFocus
          />
          <FluidPressable
            style={[styles.button, busy && styles.disabled]}
            onPress={handleVerify}
            disabled={busy}
          >
            {busy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.buttonText}>{t('mfa', 'verifyButton')}</Text>
            )}
          </FluidPressable>
          <Text style={styles.hint}>{t('mfa', 'spamHint')}</Text>
          <FluidPressable
            style={styles.link}
            onPress={handleSend}
            disabled={busy || wait > 0}
          >
            <Text style={[styles.linkText, wait > 0 && styles.linkDisabled]}>
              {wait > 0
                ? t('mfa', 'resendIn').replace('{seconds}', String(wait))
                : t('mfa', 'resendButton')}
            </Text>
          </FluidPressable>
          {/* Vertippt? Solange die Adresse nicht bestätigt ist, lässt sie sich ändern. */}
          {!maskedEmail && (
            <FluidPressable
              style={styles.link}
              onPress={() => {
                setSentTo(null);
                setError('');
              }}
              disabled={busy}
            >
              <Text style={styles.linkText}>{t('mfa', 'changeEmail')}</Text>
            </FluidPressable>
          )}
        </>
      ) : (
        <>
          {!maskedEmail && (
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('mfa', 'emailPlaceholder')}
              accessibilityLabel={t('mfa', 'emailPlaceholder')}
              value={email}
              onChangeText={setEmail}
              onSubmitEditing={handleSend}
              editable={!busy}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
            />
          )}
          <FluidPressable
            style={[styles.button, (busy || wait > 0) && styles.disabled]}
            onPress={handleSend}
            disabled={busy || wait > 0}
          >
            {busy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.buttonText}>
                {wait > 0
                  ? t('mfa', 'resendIn').replace('{seconds}', String(wait))
                  : t('mfa', 'sendButton')}
              </Text>
            )}
          </FluidPressable>
        </>
      )}

      <FluidPressable style={styles.link} onPress={logout} disabled={busy}>
        <Text style={styles.linkText}>{t('mfa', 'cancel')}</Text>
      </FluidPressable>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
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
    codeInput: {
      textAlign: 'center',
      letterSpacing: 4,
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
    linkDisabled: {
      color: c.textTertiary,
    },
  });
};
