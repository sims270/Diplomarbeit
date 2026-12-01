import { useTranslation } from '@/hooks/use-translation';
import { type ExtraStop, formatStopTermin } from '@/lib/extraStops';
import { type StyleProp, Text, type TextStyle } from 'react-native';

/**
 * Weitere Lade- bzw. Entladestellen auf einer Auftragskarte der Fahrer
 * (app/driver/index.tsx, app/external/index.tsx), direkt unter der ersten
 * Stelle und in deren Schrift: "2. Ladestelle: Adresse" und darunter der
 * Termin. Die Styles kommen vom Bildschirm, damit es gleich aussieht.
 */
export function ExtraStopLines({
  stops,
  kind,
  textStyle,
  timeStyle,
}: {
  stops: ExtraStop[];
  kind: 'loading' | 'unloading';
  textStyle: StyleProp<TextStyle>;
  timeStyle: StyleProp<TextStyle>;
}) {
  const { t } = useTranslation();
  const label = kind === 'loading' ? 'loadingStop' : 'unloadingStop';

  return (
    <>
      {stops.map((stop, index) => {
        const termin = formatStopTermin(stop);
        return [
          <Text key={`a${index}`} style={textStyle}>
            {`${t('extraStops', label).replace('{n}', String(index + 2))}: ${stop.address || '—'}`}
          </Text>,
          termin ? (
            <Text key={`t${index}`} style={timeStyle}>
              {termin}
            </Text>
          ) : null,
        ];
      })}
    </>
  );
}
