import { Radius, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Zweites Abzeichen neben dem Status auf den Auftragskarten: "€ Verrechnet"
 * und "✓ Angenommen". Umrandet statt gefüllt, damit es nicht mit dem Status
 * verwechselt wird.
 */
export function SecondaryBadge({
  label,
  tone,
}: {
  label: string;
  /** 'neutral' sieht aus wie 'billed' — für reine Vermerke wie "CMR per E-Mail". */
  tone: 'billed' | 'accepted' | 'neutral';
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.badge, tone === 'accepted' ? styles.accepted : styles.billed]}>
      <Text style={[styles.text, tone === 'accepted' ? styles.acceptedText : styles.billedText]}>{label}</Text>
    </View>
  );
}

const createStyles = ({ c }: AppTheme) =>
  StyleSheet.create({
    badge: {
      paddingHorizontal: Spacing.xs + 2,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      borderWidth: 1.5,
    },
    billed: { borderColor: c.textSecondary },
    accepted: { borderColor: c.success },
    text: {
      ...Typography.caption2,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
    },
    billedText: { color: c.textSecondary },
    acceptedText: { color: c.success },
  });
