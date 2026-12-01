import { useTranslation } from '@/hooks/use-translation';
import { companyOf, type ExtraStop, formatStopTermin } from '@/lib/extraStops';
import { type StyleProp, Text, type TextStyle } from 'react-native';

/**
 * Weitere Lade- bzw. Entladestellen auf einer Auftragskarte der Fahrer
 * (app/driver/index.tsx, app/external/index.tsx), direkt unter der ersten
 * Stelle und in deren Schrift: "2. Ladestelle: Firma, Adresse" und darunter
 * der Termin. Die Styles kommen vom Bildschirm, damit es gleich aussieht.
 */
export function ExtraStopLines({
  stops,
  kind,
  firstCompany,
  textStyle,
  timeStyle,
}: {
  stops: ExtraStop[];
  kind: 'loading' | 'unloading';
  /** Firma der ersten Stelle, falls bei einer weiteren keine eigene steht. */
  firstCompany: string;
  textStyle: StyleProp<TextStyle>;
  timeStyle: StyleProp<TextStyle>;
}) {
  const { t } = useTranslation();
  const label = kind === 'loading' ? 'loadingStop' : 'unloadingStop';

  return (
    <>
      {stops.map((stop, index) => {
        const termin = formatStopTermin(stop);
        const place = [companyOf(stop, firstCompany), stop.address.trim()]
          .filter(Boolean)
          .join(', ');
        return [
          <Text key={`a${index}`} style={textStyle}>
            {`${t('extraStops', label).replace('{n}', String(index + 2))}: ${place || '—'}`}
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
