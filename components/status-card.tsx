import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';

export interface StatusCardProps {
  /** Zahl, oder "–", wenn sie nicht geladen werden konnte. */
  count: number | string;
  label: string;
  color: string;
  /** Macht die Kachel antippbar — ohne bleibt sie reine Anzeige. */
  onPress?: () => void;
  /** Aufteilung klein unter dem Titel, z. B. "5 eigen" / "2 fremd" (Chef-Dashboard). */
  split?: { own: string; external: string };
}

export function StatusCard({ count, label, color, onPress, split }: StatusCardProps) {
  const styles = useThemedStyles(createStyles);
  const content = (
    <>
      <Text style={styles.count}>{count}</Text>
      <Text style={styles.label}>{label}</Text>
      {split && (
        // Untereinander statt nebeneinander: passt auch in die schmale Kachel am Handy.
        <View style={styles.split}>
          <Text style={styles.splitText}>{split.own}</Text>
          <Text style={styles.splitText}>{split.external}</Text>
        </View>
      )}
    </>
  );

  return onPress ? (
    <FluidPressable style={[styles.card, { borderTopColor: color }]} onPress={onPress}>
      {content}
    </FluidPressable>
  ) : (
    <View style={[styles.card, { borderTopColor: color }]}>{content}</View>
  );
}

const createStyles = ({ c, scheme }: AppTheme) =>
  StyleSheet.create({
    // iOS-Widget-Kachel: weiche Fläche, Statusfarbe als schmaler Streifen oben
    card: {
      flex: 1,
      minWidth: 96,
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      borderTopWidth: 4,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      ...shadow(2, scheme),
    },
    count: {
      ...Typography.title1,
      fontSize: 32,
      lineHeight: 38,
      color: c.text,
      marginBottom: Spacing.xxs,
      fontVariant: ['tabular-nums'],
    },
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      textAlign: 'center',
    },
    split: {
      marginTop: Spacing.xs,
      paddingTop: Spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
      alignSelf: 'stretch',
      alignItems: 'center',
    },
    splitText: {
      ...Typography.caption1,
      color: c.textSecondary,
      fontVariant: ['tabular-nums'],
    },
  });
