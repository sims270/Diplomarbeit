import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAuth } from '@/app/context/AuthContext';
import { type Driver, getDriverPlates, getDrivers } from '@/app/services/driverService';
import { getActiveVehicles } from '@/app/services/licensePlateService';
import {
  createTankEntryAsBoss,
  deleteTankEntry,
  getAllTankEntries,
  hasTankEntryOn,
  type NewTankEntry,
  parseGermanNumber,
  parseOdometer,
  setTankEntryPrices,
  type TankEntry,
  updateTankEntry,
} from '@/app/services/tankEntryService';
import { ComboField } from '@/components/ComboField';
import { DateField } from '@/components/DateField';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { FUEL_STATION_OPTIONS } from '@/constants/fuel-stations';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { dateToIso, isoToGerman } from '@/lib/dateFormat';
import { plateKey } from '@/lib/plateKey';
import { useFocusEffect } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Die Tankliste aus Sicht des Chefs: Hier trägt er zu jeder Tankung den
 * Preis laut Beleg ein. Steht oben im Tankliste-Tab (app/chef/(tabs)/tank.tsx).
 *
 * Die Preise gehören in die App und nicht erst in die Excel-Datei: Nur dann
 * enthält jeder Export alles, und die Datei auf dem Rechner des Chefs darf
 * bei jedem Export neu geschrieben werden. Stünden die Preise nur in Excel,
 * ginge mit jedem neuen Export verloren, was dort nachgetragen wurde.
 *
 * Vorgabe ist "Nur ohne Preis" — der Chef will wissen, was noch fehlt, nicht
 * durch alle je erfassten Tankungen scrollen.
 */

// Deutsche Schreibweise zurück ins Eingabefeld. Vier Nachkommastellen beim
// Literpreis, wie sie auf dem Beleg stehen (1,3775).
const formatInput = (value: number | null, digits: number) =>
  value === null
    ? ''
    : value.toLocaleString('de-DE', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
        useGrouping: false,
      });

// Liter mal Literpreis, auf Cent gerundet; leer, solange kein gültiger
// Literpreis dasteht.
const computeTotal = (liters: number | null, perLiter: string) => {
  const price = parseGermanNumber(perLiter);
  if (liters === null || price === null || price <= 0) return '';
  return formatInput(Math.round(liters * price * 100) / 100, 2);
};

// Ein gespeicherter Betrag, der nicht dem ausgerechneten entspricht, stammt
// vom Beleg. Er bleibt stehen, bis der Chef das Feld selbst leert.
const isManualTotal = (total: number | null, liters: number | null, perLiter: number | null) =>
  total !== null && formatInput(total, 2) !== computeTotal(liters, formatInput(perLiter, 4));

// Der AdBlue-Preis zählt nur mit, wenn auch AdBlue getankt wurde — sonst
// stünde jede Diesel-Tankung ewig als "ohne Preis" in der Liste.
const hasAllPrices = (entry: TankEntry) =>
  entry.pricePerLiter !== null &&
  entry.priceTotal !== null &&
  (entry.litersAdBlue === null || entry.priceAdBlue !== null);

export function TankPricesSection({
  onMissingCount,
  refreshSignal,
  month,
  selectedPlate,
}: {
  /** Meldet, wie viele Tankungen noch keinen Preis haben — steht auf dem Reiter. */
  onMissingCount?: (count: number) => void;
  /** Hochzählen lädt neu (Pull-to-Refresh der ScrollView im Tab). */
  refreshSignal: number;
  /** 'YYYY-MM' — nur Tankungen aus diesem Monat. */
  month: string;
  /** Schlüssel aus lib/plateKey.ts, null = alle Kennzeichen. */
  selectedPlate: string | null;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, columns } = useAppTheme();
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();

  const [entries, setEntries] = useState<TankEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [onlyMissing, setOnlyMissing] = useState(true);
  // Welche Tankungen beim Laden noch keinen Preis hatten. Der Filter richtet
  // sich danach und nicht nach dem aktuellen Stand: Sonst verschwände eine
  // Zeile im Moment des Speicherns unter dem Finger, und die nächste rückte
  // an ihre Stelle — ein Tippen dort landete dann bei der falschen Tankung.
  const [missingAtLoad, setMissingAtLoad] = useState<Set<string>>(new Set());
  const [isAdding, setIsAdding] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);

    if (isOfflineMode) {
      setEntries([]);
      setIsLoading(false);
      return;
    }

    try {
      const loaded = await getAllTankEntries();
      setEntries(loaded);
      setMissingAtLoad(new Set(loaded.filter((e) => !hasAllPrices(e)).map((e) => e.id)));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '');
    } finally {
      setIsLoading(false);
    }
  }, [isOfflineMode]);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      load();
    }, [load])
  );

  useEffect(() => {
    if (refreshSignal === 0) return;
    setIsLoading(true);
    load();
    // Nur auf das Signal reagieren — das Laden beim Fokus übernimmt oben useFocusEffect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  // Monat und Kennzeichen aus der Leiste oben im Tab. Die Zahlen in den
  // Filter-Pills beziehen sich auf diese Auswahl.
  const inScope = useMemo(
    () =>
      entries.filter(
        (e) =>
          e.entryDate.startsWith(month) &&
          (selectedPlate === null || plateKey(e.licensePlate) === selectedPlate)
      ),
    [entries, month, selectedPlate]
  );

  const visible = useMemo(
    () => (onlyMissing ? inScope.filter((e) => missingAtLoad.has(e.id)) : inScope),
    [inScope, missingAtLoad, onlyMissing]
  );

  // Kartenraster wie vorher mit FlatList numColumns — die Liste steht jetzt
  // zusammen mit der Umsatzliste in einer ScrollView, da geht keine FlatList.
  const rows = useMemo(() => {
    const out: TankEntry[][] = [];
    for (let i = 0; i < visible.length; i += columns) out.push(visible.slice(i, i + columns));
    return out;
  }, [visible, columns]);

  const missingCount = inScope.filter((e) => !hasAllPrices(e)).length;

  useEffect(() => {
    onMissingCount?.(missingCount);
  }, [missingCount, onMissingCount]);

  const handleSaved = (updated: TankEntry) =>
    setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));

  // Nachgetragene Tankung einsortieren, ohne neu zu laden — neueste zuerst wie
  // in getAllTankEntries. Sie hat noch keinen Preis und gehört damit auch in
  // die Ansicht "Ohne Preis".
  const handleCreated = (created: TankEntry) => {
    setEntries((prev) =>
      [created, ...prev].sort((a, b) => b.entryDate.localeCompare(a.entryDate))
    );
    setMissingAtLoad((prev) => new Set(prev).add(created.id));
    setIsAdding(false);
    // Mit Datum und Kennzeichen: Die Tankung kann in einem anderen Monat
    // liegen als dem, der gerade angezeigt wird.
    showToast(
      `${t('chefTankliste', 'addSuccess')} ${isoToGerman(created.entryDate)} · ${created.licensePlate}`
    );
  };

  const handleDeleted = (id: string) => setEntries((prev) => prev.filter((e) => e.id !== id));

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>{t('chefTankliste', 'title')}</Text>
          <Text style={styles.hint}>{t('chefTankliste', 'hint')}</Text>
        </View>

        <View style={styles.filterRow}>
          <FluidPressable
            style={[styles.filterChip, onlyMissing && styles.filterChipActive]}
            onPress={() => setOnlyMissing(true)}
          >
            <Text style={[styles.filterText, onlyMissing && styles.filterTextActive]}>
              {`${t('chefTankliste', 'filterMissing')} (${missingCount})`}
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.filterChip, !onlyMissing && styles.filterChipActive]}
            onPress={() => setOnlyMissing(false)}
          >
            <Text style={[styles.filterText, !onlyMissing && styles.filterTextActive]}>
              {`${t('chefTankliste', 'filterAll')} (${inScope.length})`}
            </Text>
          </FluidPressable>
        </View>
      </View>

      {!isOfflineMode &&
        (isAdding ? (
          <View style={styles.addCard}>
            <Text style={styles.cardDate}>{t('chefTankliste', 'addTitle')}</Text>
            <NewEntryForm
              selectedPlate={selectedPlate}
              onCancel={() => setIsAdding(false)}
              onCreated={handleCreated}
            />
          </View>
        ) : (
          <FluidPressable style={styles.addButton} onPress={() => setIsAdding(true)}>
            <Text style={styles.cancelButtonText}>{`+ ${t('chefTankliste', 'addButton')}`}</Text>
          </FluidPressable>
        ))}

      {isOfflineMode ? (
        <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
      ) : isLoading ? (
        <ActivityIndicator style={styles.loading} color={c.tint} />
      ) : loadError !== null ? (
        <>
          <Text style={styles.errorText}>{t('chefTankliste', 'loadFailed')}</Text>
          {!!loadError && <Text style={styles.errorDetail}>{loadError}</Text>}
        </>
      ) : visible.length === 0 ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateText}>
            {onlyMissing
              ? <><MaterialIcons name="check-circle" size={18} color={c.success} /> {t('chefTankliste', 'emptyMissing')}</>
              : t('chefTankliste', 'emptyAll')}
          </Text>
        </View>
      ) : (
        rows.map((row) => (
          <View key={row[0].id} style={columns > 1 ? styles.gridRow : undefined}>
            {row.map((item) => (
              <PriceRow
                key={item.id}
                entry={item}
                onSaved={handleSaved}
                onDeleted={handleDeleted}
              />
            ))}
          </View>
        ))
      )}
    </View>
  );
}

/**
 * Eine Tankung mit ihren zwei Preisfeldern. Eigener Zustand je Zeile, damit
 * ein halb getippter Preis nicht verloren geht, wenn eine andere Zeile
 * gespeichert wird.
 */
function PriceRow({
  entry,
  onSaved,
  onDeleted,
}: {
  entry: TankEntry;
  onSaved: (entry: TankEntry) => void;
  onDeleted: (id: string) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const [isDeleting, setIsDeleting] = useState(false);
  const [priceAdBluePerLiter, setPriceAdBluePerLiter] = useState(
    formatInput(entry.priceAdBluePerLiter, 4)
  );
  const [typedAdBlueTotal, setTypedAdBlueTotal] = useState(formatInput(entry.priceAdBlue, 2));
  const [pricePerLiter, setPricePerLiter] = useState(formatInput(entry.pricePerLiter, 4));
  const [typedDieselTotal, setTypedDieselTotal] = useState(formatInput(entry.priceTotal, 2));
  // Solange der Chef einen Gesamtbetrag nicht selbst ändert, rechnet ihn die
  // App aus Litern und Literpreis. Leert er das Feld, rechnet sie wieder.
  const [isAdBlueTotalManual, setIsAdBlueTotalManual] = useState(() =>
    isManualTotal(entry.priceAdBlue, entry.litersAdBlue, entry.priceAdBluePerLiter)
  );
  const [isDieselTotalManual, setIsDieselTotalManual] = useState(() =>
    isManualTotal(entry.priceTotal, entry.litersDiesel, entry.pricePerLiter)
  );

  const adBlueTotal = isAdBlueTotalManual
    ? typedAdBlueTotal
    : computeTotal(entry.litersAdBlue, priceAdBluePerLiter);
  const dieselTotal = isDieselTotalManual
    ? typedDieselTotal
    : computeTotal(entry.litersDiesel, pricePerLiter);

  const changeAdBlueTotal = (value: string) => {
    setTypedAdBlueTotal(value);
    setIsAdBlueTotalManual(value.trim() !== '');
  };
  const changeDieselTotal = (value: string) => {
    setTypedDieselTotal(value);
    setIsDieselTotalManual(value.trim() !== '');
  };

  // Die Eingabe des Fahrers bleibt zugeklappt — ändern muss der Chef sie
  // nur, wenn sich jemand vertippt hat.
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const complete = hasAllPrices(entry);

  const handleSave = async () => {
    // Leer heißt "noch nicht eingetragen" und bleibt erlaubt — der Chef hat
    // manchmal nur den Gesamtbetrag vom Beleg. Steht aber etwas drin, muss
    // es eine gültige, positive Zahl sein.
    const parse = (raw: string): number | null | 'invalid' => {
      if (!raw.trim()) return null;
      const value = parseGermanNumber(raw);
      return value === null || value <= 0 ? 'invalid' : value;
    };

    // Ohne AdBlue gibt es das Feld gar nicht — dann wird auch nichts
    // mitgeschickt, egal was vorher einmal drinstand.
    const adBlue = entry.litersAdBlue === null ? null : parse(adBlueTotal);
    const adBluePerLiter = entry.litersAdBlue === null ? null : parse(priceAdBluePerLiter);
    const perLiter = parse(pricePerLiter);
    const total = parse(dieselTotal);

    if (
      adBlue === 'invalid' ||
      adBluePerLiter === 'invalid' ||
      perLiter === 'invalid' ||
      total === 'invalid'
    ) {
      showAlert(t('common', 'error'), t('chefTankliste', 'alertInvalidPrice'));
      return;
    }

    setIsSaving(true);
    try {
      await setTankEntryPrices(entry.id, {
        priceAdBlue: adBlue,
        priceAdBluePerLiter: adBluePerLiter,
        pricePerLiter: perLiter,
        priceTotal: total,
      });
      onSaved({
        ...entry,
        priceAdBlue: adBlue,
        priceAdBluePerLiter: adBluePerLiter,
        pricePerLiter: perLiter,
        priceTotal: total,
      });
      setPriceAdBluePerLiter(formatInput(adBluePerLiter, 4));
      setTypedAdBlueTotal(formatInput(adBlue, 2));
      setPricePerLiter(formatInput(perLiter, 4));
      setTypedDieselTotal(formatInput(total, 2));
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('chefTankliste', 'alertSaveFailed')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = () =>
    showConfirm(
      t('chefTankliste', 'deleteConfirmTitle'),
      t('chefTankliste', 'deleteConfirmMessage'),
      async () => {
        setIsDeleting(true);
        try {
          await deleteTankEntry(entry.id);
          onDeleted(entry.id);
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('chefTankliste', 'alertDeleteFailed')
          );
          setIsDeleting(false);
        }
      },
      {
        confirmText: t('chefTankliste', 'deleteConfirm'),
        cancelText: t('chefTankliste', 'editCancel'),
        destructive: true,
      }
    );

  return (
    <View style={[styles.card, complete && styles.cardComplete]}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardDate}>{isoToGerman(entry.entryDate)}</Text>
        <Text style={styles.cardPlate}>{entry.licensePlate}</Text>
      </View>

      <Text style={styles.cardMeta}>
        {[
          entry.fuelStation,
          `${entry.litersDiesel.toLocaleString('de-DE')} l ${t('chefTankliste', 'diesel')}`,
          entry.litersAdBlue === null
            ? null
            : `${entry.litersAdBlue.toLocaleString('de-DE')} l AdBlue`,
          `${entry.kmStand.toLocaleString('de-DE')} km`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>

      {isEditing ? (
        <EntryEditForm
          entry={entry}
          onCancel={() => setIsEditing(false)}
          onSaved={(updated) => {
            onSaved(updated);
            setIsEditing(false);
          }}
        />
      ) : (
        <View style={styles.editLinks}>
          <FluidPressable style={styles.editLink} onPress={() => setIsEditing(true)}>
            <Text style={styles.editLinkText}>{t('chefTankliste', 'editButton')}</Text>
          </FluidPressable>
          <FluidPressable style={styles.editLink} onPress={handleDelete} disabled={isDeleting}>
            {isDeleting ? (
              <ActivityIndicator size="small" color={c.danger} />
            ) : (
              <Text style={styles.deleteLinkText}>{t('chefTankliste', 'deleteButton')}</Text>
            )}
          </FluidPressable>
        </View>
      )}

      {/* Reihenfolge wie in der Excel-Datei: AdBlue-Preise stehen dort
          direkt hinter den AdBlue-Litern, vor den Diesel-Preisen. */}
      {entry.litersAdBlue !== null && (
        <View style={[styles.priceRow, styles.adBlueRow]}>
          <View style={styles.priceField}>
            <Text style={styles.priceLabel}>{t('chefTankliste', 'priceAdBluePerLiterLabel')}</Text>
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              value={priceAdBluePerLiter}
              onChangeText={setPriceAdBluePerLiter}
              placeholder="0,8900"
              keyboardType="decimal-pad"
              editable={!isSaving}
            />
          </View>
          <View style={styles.priceField}>
            <Text style={styles.priceLabel}>{t('chefTankliste', 'priceAdBlueLabel')}</Text>
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              value={adBlueTotal}
              onChangeText={changeAdBlueTotal}
              placeholder="0,00"
              keyboardType="decimal-pad"
              editable={!isSaving}
            />
          </View>
        </View>
      )}

      <View style={styles.priceRow}>
        <View style={styles.priceField}>
          <Text style={styles.priceLabel}>{t('chefTankliste', 'pricePerLiterLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={pricePerLiter}
            onChangeText={setPricePerLiter}
            placeholder="1,3775"
            keyboardType="decimal-pad"
            editable={!isSaving}
          />
        </View>
        <View style={styles.priceField}>
          <Text style={styles.priceLabel}>{t('chefTankliste', 'priceTotalLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={dieselTotal}
            onChangeText={changeDieselTotal}
            placeholder="567,43"
            keyboardType="decimal-pad"
            editable={!isSaving}
          />
        </View>
        <FluidPressable
          style={[styles.saveButton, isSaving && styles.buttonDisabled]}
          onPress={handleSave}
          disabled={isSaving}
        >
          {isSaving ? (
            <ActivityIndicator size="small" color="white" />
          ) : (
            <Text style={styles.saveButtonText}>
              {complete ? '✓' : t('chefTankliste', 'saveButton')}
            </Text>
          )}
        </FluidPressable>
      </View>
    </View>
  );
}

/** Die Angaben des Fahrers zu einer Tankung, zum Korrigieren durch den Chef. */
function EntryEditForm({
  entry,
  onCancel,
  onSaved,
}: {
  entry: TankEntry;
  onCancel: () => void;
  onSaved: (entry: TankEntry) => void;
}) {
  const { t } = useTranslation();
  const [licensePlate, setLicensePlate] = useState(entry.licensePlate);

  const handleSubmit = async (input: NewTankEntry) => {
    try {
      await updateTankEntry(entry.id, input);
      onSaved({
        ...entry,
        ...input,
        licensePlate: input.licensePlate.trim(),
        fuelStation: input.fuelStation.trim(),
        // Ohne AdBlue verwirft die Datenbank auch den AdBlue-Preis.
        priceAdBlue: input.litersAdBlue === null ? null : entry.priceAdBlue,
        priceAdBluePerLiter: input.litersAdBlue === null ? null : entry.priceAdBluePerLiter,
      });
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('chefTankliste', 'alertEditFailed')
      );
    }
  };

  return (
    <EntryForm
      entry={entry}
      licensePlate={licensePlate}
      onLicensePlateChange={setLicensePlate}
      submitLabel={t('chefTankliste', 'editSave')}
      onCancel={onCancel}
      onSubmit={handleSubmit}
    />
  );
}

/**
 * Eine Tankung nachtragen, die der Fahrer vergessen hat. Der Fahrer ist
 * freiwillig und mit dem vorbelegt, dem der LKW zugeteilt ist: Dann steht die
 * Tankung auch in dessen Liste, und er trägt sie nicht noch einmal ein.
 */
function NewEntryForm({
  selectedPlate,
  onCancel,
  onCreated,
}: {
  /** Kennzeichen-Schlüssel aus dem Filter oben — steht dann schon im Feld. */
  selectedPlate: string | null;
  onCancel: () => void;
  onCreated: (entry: TankEntry) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();
  const [plates, setPlates] = useState<string[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [driverPlates, setDriverPlates] = useState<Map<string, string>>(new Map());
  // null/undefined = vom Chef noch nicht angefasst, dann gilt der Vorschlag.
  const [typedPlate, setTypedPlate] = useState<string | null>(null);
  const [chosenDriver, setChosenDriver] = useState<string | null | undefined>(undefined);

  // Die Listen sind nur Auswahlhilfen: Fehlt eine, lässt sich das Kennzeichen
  // tippen und die Tankung ohne Fahrer speichern.
  useEffect(() => {
    getActiveVehicles()
      .then((vehicles) => setPlates(vehicles.map((vehicle) => vehicle.plate)))
      .catch(() => setPlates([]));
    getDrivers()
      .then(setDrivers)
      .catch(() => setDrivers([]));
    getDriverPlates()
      .then(setDriverPlates)
      .catch(() => setDriverPlates(new Map()));
  }, []);

  const licensePlate =
    typedPlate ?? plates.find((plate) => plateKey(plate) === selectedPlate) ?? '';

  // Teilen sich mehrere Fahrer den LKW, wird keiner geraten.
  const key = plateKey(licensePlate);
  const assigned = key
    ? drivers.filter((driver) => plateKey(driverPlates.get(driver.id) ?? '') === key)
    : [];
  const driverId =
    chosenDriver !== undefined ? chosenDriver : assigned.length === 1 ? assigned[0].id : null;

  const handleSubmit = async (input: NewTankEntry) => {
    // Schreibweise aus dem Fuhrpark übernehmen ("gr400fx" → "GR 400 FX").
    const plate =
      plates.find((p) => plateKey(p) === plateKey(input.licensePlate)) ?? input.licensePlate;

    try {
      if (await hasTankEntryOn(plate, input.entryDate)) {
        const confirmed = await new Promise<boolean>((resolve) =>
          showConfirm(
            t('chefTankliste', 'addDuplicateTitle'),
            t('chefTankliste', 'addDuplicateMessage'),
            () => resolve(true),
            {
              confirmText: t('chefTankliste', 'addDuplicateConfirm'),
              cancelText: t('chefTankliste', 'editCancel'),
              onCancel: () => resolve(false),
            }
          )
        );
        if (!confirmed) return;
      }

      onCreated(await createTankEntryAsBoss({ ...input, licensePlate: plate }, driverId));
    } catch (error) {
      // Kennungen aus 20261119120000_tank_entry_plausibility.sql.
      const known: Record<string, string> = {
        TANK_UNKNOWN_PLATE: t('chefTankliste', 'addUnknownPlate'),
        TANK_KM_JUMP: t('tankliste', 'errorKmJump'),
        TANK_FUTURE_DATE: t('tankliste', 'errorFutureDate'),
      };
      const message = error instanceof Error ? error.message : '';
      showAlert(t('common', 'error'), known[message] ?? t('tankliste', 'saveError'));
    }
  };

  return (
    <EntryForm
      licensePlate={licensePlate}
      onLicensePlateChange={setTypedPlate}
      plateOptions={plates}
      submitLabel={t('chefTankliste', 'addSave')}
      onCancel={onCancel}
      onSubmit={handleSubmit}
    >
      <View style={styles.driverField}>
        <Text style={styles.priceLabel}>{t('chefTankliste', 'addDriverLabel')}</Text>
        <View style={styles.filterRow}>
          {[{ id: null, username: t('chefTankliste', 'addNoDriver') }, ...drivers].map((driver) => {
            const isActive = driver.id === driverId;
            return (
              <FluidPressable
                key={driver.id ?? 'none'}
                style={[styles.filterChip, isActive && styles.filterChipActive]}
                onPress={() => setChosenDriver(driver.id)}
              >
                <Text style={[styles.filterText, isActive && styles.filterTextActive]}>
                  {driver.username}
                </Text>
              </FluidPressable>
            );
          })}
        </View>
      </View>
    </EntryForm>
  );
}

/**
 * Die Felder einer Tankung, zum Korrigieren und zum Nachtragen. Dieselben
 * Prüfungen wie beim Erfassen (app/driver/tankliste.tsx), damit hier nichts
 * durchgeht, was der Fahrer nicht hätte speichern können.
 */
function EntryForm({
  entry,
  licensePlate,
  onLicensePlateChange,
  plateOptions,
  submitLabel,
  onCancel,
  onSubmit,
  children,
}: {
  /** Vorbelegung beim Korrigieren; fehlt sie, startet das Formular leer. */
  entry?: TankEntry;
  licensePlate: string;
  onLicensePlateChange: (plate: string) => void;
  /** Mit Auswahllisten für Kennzeichen und Tankstelle (beim Nachtragen). */
  plateOptions?: string[];
  submitLabel: string;
  onCancel: () => void;
  /** Bekommt geprüfte Werte und meldet Fehler selbst. */
  onSubmit: (input: NewTankEntry) => Promise<void>;
  children?: ReactNode;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const [entryDate, setEntryDate] = useState(entry?.entryDate ?? dateToIso(new Date()));
  const [kmStand, setKmStand] = useState(entry ? String(entry.kmStand) : '');
  const [litersDiesel, setLitersDiesel] = useState(formatInput(entry?.litersDiesel ?? null, 2));
  const [litersAdBlue, setLitersAdBlue] = useState(formatInput(entry?.litersAdBlue ?? null, 2));
  const [fuelStation, setFuelStation] = useState(entry?.fuelStation ?? '');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!entryDate || !licensePlate.trim() || !kmStand.trim() || !litersDiesel.trim()) {
      showAlert(t('common', 'error'), t('tankliste', 'errorRequiredFields'));
      return;
    }

    const parsedKm = parseOdometer(kmStand);
    if (parsedKm === null) {
      showAlert(t('common', 'error'), t('tankliste', 'errorKmStand'));
      return;
    }

    const parsedDiesel = parseGermanNumber(litersDiesel);
    if (parsedDiesel === null || parsedDiesel <= 0) {
      showAlert(t('common', 'error'), t('tankliste', 'errorLitersDiesel'));
      return;
    }

    // Leer heißt "kein AdBlue nachgefüllt", wie beim Fahrer.
    let parsedAdBlue: number | null = null;
    if (litersAdBlue.trim()) {
      parsedAdBlue = parseGermanNumber(litersAdBlue);
      if (parsedAdBlue === null || parsedAdBlue <= 0) {
        showAlert(t('common', 'error'), t('tankliste', 'errorLitersAdBlue'));
        return;
      }
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        entryDate,
        licensePlate,
        kmStand: parsedKm,
        litersDiesel: parsedDiesel,
        litersAdBlue: parsedAdBlue,
        fuelStation,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <View style={styles.editForm}>
      <View style={styles.editGrid}>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldDate')}</Text>
          <DateField
            value={entryDate}
            onChange={setEntryDate}
            placeholder={t('tankliste', 'fieldDate')}
          />
        </View>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldLicensePlate')}</Text>
          {plateOptions ? (
            <ComboField
              value={licensePlate}
              onChange={onLicensePlateChange}
              options={plateOptions}
              title={t('tankliste', 'fieldLicensePlate')}
              placeholder={t('tankliste', 'placeholderLicensePlate')}
            />
          ) : (
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              value={licensePlate}
              onChangeText={onLicensePlateChange}
              placeholder={t('tankliste', 'placeholderLicensePlate')}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!isSubmitting}
            />
          )}
        </View>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldKmStand')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={kmStand}
            onChangeText={setKmStand}
            placeholder={t('tankliste', 'placeholderKmStand')}
            keyboardType="numeric"
            editable={!isSubmitting}
          />
        </View>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldLitersDiesel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={litersDiesel}
            onChangeText={setLitersDiesel}
            placeholder={t('tankliste', 'placeholderLiters')}
            keyboardType="decimal-pad"
            editable={!isSubmitting}
          />
        </View>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldLitersAdBlue')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={litersAdBlue}
            onChangeText={setLitersAdBlue}
            placeholder={t('tankliste', 'placeholderLiters')}
            keyboardType="decimal-pad"
            editable={!isSubmitting}
          />
        </View>
        <View style={styles.editField}>
          <Text style={styles.priceLabel}>{t('tankliste', 'fieldFuelStation')}</Text>
          {plateOptions ? (
            <ComboField
              value={fuelStation}
              onChange={setFuelStation}
              options={FUEL_STATION_OPTIONS}
              title={t('tankliste', 'fieldFuelStation')}
              placeholder={t('tankliste', 'placeholderFuelStation')}
            />
          ) : (
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              value={fuelStation}
              onChangeText={setFuelStation}
              placeholder={t('tankliste', 'placeholderFuelStation')}
              editable={!isSubmitting}
            />
          )}
        </View>
      </View>

      {children}

      <View style={styles.editActions}>
        <FluidPressable style={styles.cancelButton} onPress={onCancel} disabled={isSubmitting}>
          <Text style={styles.cancelButtonText}>{t('chefTankliste', 'editCancel')}</Text>
        </FluidPressable>
        <FluidPressable
          style={[styles.editSaveButton, isSubmitting && styles.buttonDisabled]}
          onPress={handleSubmit}
          disabled={isSubmitting}
        >
          {isSubmitting ? (
            <ActivityIndicator size="small" color="white" />
          ) : (
            <Text style={styles.saveButtonText}>{submitLabel}</Text>
          )}
        </FluidPressable>
      </View>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    section: {
      ...u.column,
      paddingTop: Spacing.lg,
    },
    // Überschrift links, Filter rechts; am Handy untereinander.
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
      gap: Spacing.sm,
      marginBottom: Spacing.md,
    },
    sectionHeading: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 320,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xxs,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
    },
    // Filter als iOS-Pills
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    filterChip: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.surfaceTertiary,
    },
    filterChipActive: {
      backgroundColor: c.tintFill,
    },
    filterText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    filterTextActive: {
      color: c.onTint,
    },
    loading: {
      marginTop: Spacing.lg,
    },
    errorText: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    errorDetail: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xs - 2,
      fontStyle: 'italic',
    },
    emptyState: u.emptyState,
    emptyStateText: {
      ...u.emptyStateSubtext,
      fontWeight: '600',
    },
    gridRow: {
      ...u.gridRow,
      flexDirection: 'row',
    },
    card: {
      ...u.gridItem,
      ...u.card,
      marginBottom: Spacing.sm,
      borderLeftWidth: 4,
      borderLeftColor: c.tintFill,
      ...shadow(1, scheme),
    },
    cardComplete: {
      borderLeftColor: c.success,
    },
    cardHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    cardDate: {
      ...Typography.headline,
      color: c.text,
    },
    cardPlate: {
      ...Typography.footnote,
      fontWeight: '700',
      color: c.tint,
      backgroundColor: c.tintSoft,
      paddingHorizontal: Spacing.xs,
      paddingVertical: 2,
      borderRadius: Radius.sm,
      overflow: 'hidden',
    },
    cardMeta: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
      marginBottom: Spacing.sm,
    },
    priceRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'flex-end',
      gap: Spacing.xs,
    },
    adBlueRow: {
      marginBottom: Spacing.xs,
    },
    priceField: {
      flex: 1,
      // Mit AdBlue sind es drei Felder plus Button — am Handy bricht die Zeile
      // dann um, statt die Felder unlesbar schmal zu drücken.
      minWidth: 110,
    },
    priceLabel: {
      ...Typography.caption2,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xxs,
    },
    input: {
      ...u.input,
      marginBottom: 0,
      paddingHorizontal: Spacing.sm,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      fontVariant: ['tabular-nums'],
    },
    saveButton: {
      ...u.primaryButton,
      minHeight: 48,
      minWidth: 96,
      paddingHorizontal: Spacing.md,
    },
    saveButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
    // Ändern links, Löschen rechts — mit Abstand, damit man sich nicht vertippt.
    editLinks: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.md,
      marginTop: -Spacing.xs,
      marginBottom: Spacing.xs,
    },
    editLink: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
    },
    editLinkText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.tint,
    },
    deleteLinkText: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.danger,
    },
    editForm: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: c.separator,
      paddingVertical: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    editGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    editField: {
      flexGrow: 1,
      flexBasis: 140,
    },
    editActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: Spacing.xs,
      marginTop: Spacing.sm,
    },
    cancelButton: {
      ...u.secondaryButton,
      minHeight: 48,
      paddingHorizontal: Spacing.md,
    },
    cancelButtonText: u.secondaryButtonText,
    addButton: {
      ...u.secondaryButton,
      minHeight: 48,
      alignSelf: 'flex-start',
      paddingHorizontal: Spacing.md,
      marginBottom: Spacing.md,
    },
    addCard: {
      ...u.card,
      marginBottom: Spacing.md,
      gap: Spacing.sm,
      ...shadow(1, scheme),
    },
    driverField: {
      marginTop: Spacing.sm,
    },
    editSaveButton: {
      ...u.primaryButton,
      minHeight: 48,
      paddingHorizontal: Spacing.md,
    },
  });
};
