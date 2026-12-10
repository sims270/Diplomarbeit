import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';

/** Eine Hälfte der Aufteilung: Zahl groß, Art klein darunter. */
export interface StatusCardSplitPart {
  count: number | string;
  label: string;
  onPress?: () => void;
}

export interface StatusCardProps {
  /** Zahl, oder "–", wenn sie nicht geladen werden konnte. */
  count: number | string;
  label: string;
  color: string;
  /** Macht die Kachel antippbar — ohne bleibt sie reine Anzeige. */
  onPress?: () => void;
  /**
   * Eigene und fremde Aufträge getrennt (Chef-Dashboard): Die Summe bleibt
   * oben, darunter zwei gleich große Hälften, jede für sich antippbar.
   */
  split?: { own: StatusCardSplitPart; external: StatusCardSplitPart };
}

export function StatusCard({ count, label, color, onPress, split }: StatusCardProps) {
  const styles = useThemedStyles(createStyles);
  const total = (
    <>
      <Text style={styles.count}>{count}</Text>
      <Text style={styles.label}>{label}</Text>
    </>
  );

  if (!split) {
    return onPress ? (
      <FluidPressable style={[styles.card, { borderTopColor: color }]} onPress={onPress}>
        {total}
      </FluidPressable>
    ) : (
      <View style={[styles.card, { borderTopColor: color }]}>{total}</View>
    );
  }

  // Summe und Hälften sind getrennte Flächen statt verschachtelter
  // Pressables: Im Web würde sonst ein Antippen der Hälfte auch die ganze
  // Kachel auslösen.
  const half = (part: StatusCardSplitPart) => {
    const inner = (
      <>
        <Text style={styles.splitCount}>{part.count}</Text>
        <Text style={styles.splitLabel}>{part.label}</Text>
      </>
    );
    return part.onPress ? (
      <FluidPressable style={styles.half} onPress={part.onPress} accessibilityRole="button">
        {inner}
      </FluidPressable>
    ) : (
      <View style={styles.half}>{inner}</View>
    );
  };

  return (
    <View style={[styles.card, styles.splitCard, { borderTopColor: color }]}>
      {onPress ? (
        <FluidPressable style={styles.totalArea} onPress={onPress} accessibilityRole="button">
          {total}
        </FluidPressable>
      ) : (
        <View style={styles.totalArea}>{total}</View>
      )}
      <View style={styles.split}>
        {half(split.own)}
        <View style={styles.divider} />
        {half(split.external)}
      </View>
    </View>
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
    // Mit Aufteilung: Die Flächen reichen bis an den Rand, damit die
    // antippbaren Bereiche groß genug sind.
    splitCard: {
      paddingVertical: 0,
      paddingHorizontal: 0,
      alignItems: 'stretch',
    },
    totalArea: {
      alignItems: 'center',
      paddingTop: Spacing.md,
      paddingBottom: Spacing.xs,
      paddingHorizontal: Spacing.sm,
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
      flexDirection: 'row',
      marginTop: Spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    half: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: Spacing.sm,
    },
    divider: {
      width: StyleSheet.hairlineWidth,
      backgroundColor: c.separator,
    },
    splitCount: {
      ...Typography.title3,
      color: c.text,
      fontVariant: ['tabular-nums'],
    },
    splitLabel: {
      ...Typography.caption2,
      color: c.textSecondary,
      textAlign: 'center',
    },
  });
