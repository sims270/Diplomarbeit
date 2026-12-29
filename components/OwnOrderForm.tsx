import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { parseAmount } from '@/app/services/invoiceService';
import type { OrderFields } from '@/app/services/orderService';
import {
  addSiteCompanyIfNew,
  formatSiteCompany,
  getSiteCompanies,
  type SiteCompany,
} from '@/app/services/siteCompanyService';
import {
  addUnloadingCompanyIfNew,
  getUnloadingSites,
  type UnloadingSite,
} from '@/app/services/unloadingCompanyService';
import { CreditNoteCheckbox } from '@/components/CreditNoteCheckbox';
import { PalletExchangeCheckbox } from '@/components/PalletExchangeCheckbox';
import { DateRangeField } from '@/components/DateRangeField';
import { ExtraStopsEditor } from '@/components/ExtraStopsEditor';
import { NewCompanyModal } from '@/components/NewCompanyModal';
import { UnloadingSiteHeader } from '@/components/UnloadingSiteHeader';
import { TimeField } from '@/components/TimeField';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { EuroAmountInput } from '@/components/EuroAmountInput';
import { useFormDraft } from '@/hooks/use-form-draft';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { UnloadingStopDetails } from '@/components/UnloadingStopDetails';
import { cleanStops, hasInvalidDateRange, pickStopCompany } from '@/lib/extraStops';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

type PickerField = 'loadingCompany' | 'unloadingCompany' | 'cargoType' | 'clientCompany';

interface PickerOption {
  /** Was ins Formular geschrieben wird. */
  value: string;
  /** Was in der Liste steht. */
  label: string;
  /** Bei Lade- und Entladestellen gefüllt — unterscheidet die Standorte einer Firma. */
  address: string;
  /** Entladestelle, die schon mit der gewählten Ladefirma gefahren wurde. */
  suggested?: boolean;
  /** Nur bei Kunden: schickt Gutschrift statt Rechnung. */
  creditNote?: boolean;
}

const emptyFields: OrderFields = {
  createdBy: '',
  orderNr: '',
  // Der häufigere Fall, und die Vorgabe, bei der nichts unbemerkt fehlt:
  // Bei einer Komplettladung fragt die App den Fahrer beim Erledigen nach
  // den Kilometern, beim Beilader nicht.
  cargoType: 'komplett',
  loadingDate: '',
  loadingDateUntil: '',
  loadingTimeFrom: '',
  loadingTimeUntil: '',
  loadingCompany: '',
  loadingAddress: '',
  cargoDescription: '',
  loadingMeters: '',
  referenceNumber: '',
  unloadingDate: '',
  unloadingDateUntil: '',
  unloadingTimeFrom: '',
  unloadingTimeUntil: '',
  unloadingCompany: '',
  unloadingAddress: '',
  extraLoadingStops: [],
  extraUnloadingStops: [],
  clientCompany: '',
  clientAddress: '',
  creditNote: false,
  palletExchange: false,
};

interface OwnOrderFormProps {
  initialValues?: Partial<OrderFields>;
  /** Getrennt von den Auftragsfeldern — siehe app/services/orderPriceService.ts. */
  initialPrice?: string;
  submitLabel: string;
  onSubmit: (fields: OrderFields, price: string) => Promise<void>;
  /**
   * Nur beim Anlegen: Unter diesem Schlüssel merkt sich das Gerät die
   * Eingaben, falls der Chef vor dem Speichern zurückgeht
   * (hooks/use-form-draft.ts).
   */
  draftKey?: string;
  /** Wird mit dem Entwurf gespeichert, z. B. { copyFrom, copyNr } bei einer Kopie. */
  draftMeta?: Record<string, string>;
  /** true = ein geöffneter Entwurf: bleibt stehen, auch wenn nichts geändert wird. */
  draftKeepUnchanged?: boolean;
}

// Shared by app/chef/order/new.tsx (create) and [id].tsx (edit) — same
// field layout as ExternalOrderForm (down to reusing the site-company
// directory for Ladestelle/Entladestelle), minus everything that only
// makes sense once a job leaves the company (recipient, freight terms,
// vehicle, legal notes).
export function OwnOrderForm({
  initialValues,
  initialPrice = '',
  submitLabel,
  onSubmit,
  draftKey,
  draftMeta,
  draftKeepUnchanged,
}: OwnOrderFormProps) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();

  const [form, setForm] = useState<OrderFields>({ ...emptyFields, ...initialValues });
  const [price, setPrice] = useState(initialPrice);
  const [siteCompanies, setSiteCompanies] = useState<SiteCompany[]>([]);
  // Entladestellen samt Adresse, die zur Ladefirma passenden zuerst.
  const [unloadingSites, setUnloadingSites] = useState<UnloadingSite[]>([]);
  const [activePicker, setActivePicker] = useState<PickerField | null>(null);
  const [companySearch, setCompanySearch] = useState('');
  // Firmenliste für eine weitere Lade-/Entladestelle: deren Index, sonst null.
  const [stopTarget, setStopTarget] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const hasExtraUnloading = form.extraUnloadingStops.length > 0;

  // "Neue Firma anlegen" aus der Liste: für welches Feld, mit welchem Namen.
  const [newCompanyFor, setNewCompanyFor] = useState<'loadingCompany' | 'clientCompany' | null>(
    null
  );
  const [newCompanyName, setNewCompanyName] = useState('');
  // Bei weiteren Stellen nicht: Die neue Firma landete sonst bei der ersten.
  const canCreateCompany =
    stopTarget === null && (activePicker === 'loadingCompany' || activePicker === 'clientCompany');
  const startNewCompany = () => {
    setNewCompanyName(companySearch);
    setNewCompanyFor(activePicker as 'loadingCompany' | 'clientCompany');
    setActivePicker(null);
  };
  const handleCompanyCreated = (company: {
    name: string;
    address: string;
    sendsCreditNote: boolean;
  }) => {
    setSiteCompanies((prev) =>
      [...prev, company].sort((a, b) => a.name.localeCompare(b.name, 'de'))
    );
    setForm((prev) =>
      newCompanyFor === 'clientCompany'
        ? {
            ...prev,
            clientCompany: company.name,
            clientAddress: company.address,
            creditNote: company.sendsCreditNote,
          }
        : {
            ...prev,
            loadingCompany: company.name,
            loadingAddress: company.address || prev.loadingAddress,
            creditNote: prev.clientCompany.trim() ? prev.creditNote : company.sendsCreditNote,
          }
    );
    setNewCompanyFor(null);
  };

  const draft = useFormDraft(draftKey, { form, price }, {
    meta: draftMeta,
    keepUnchanged: draftKeepUnchanged,
  });

  useEffect(() => {
    getSiteCompanies().then(setSiteCompanies);
  }, []);

  const set = (field: keyof OrderFields) => (value: string) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  // Gutschrift ja/nein kommt vom Kunden, der die Rechnung bekäme: dem
  // Auftraggeber, sonst der Ladestelle (billingCompanyOf). Unbekannte Namen
  // gelten als Rechnungskunde.
  const sendsCreditNote = (name: string) =>
    siteCompanies.some((company) => company.name === name.trim() && company.sendsCreditNote);

  // Ladung und Entladung ziehen aus zwei getrennten Listen: an der
  // Ladestelle die importierten Kundenfirmen samt Adresse, an der
  // Entladestelle die Standorte aus den bisherigen Aufträgen samt Adresse,
  // die zur Ladefirma passenden zuerst (getUnloadingSites).
  //
  // An der Ladestelle ist ein Eintrag ein Standort, keine Firma: Dieselbe
  // Firma steht mehrfach in der Liste, wenn sie mehrere Werke hat. Deshalb
  // trägt jede Zeile ihre Adresse sichtbar mit — sonst stünden mehrere
  // Zeilen da, die gleich aussehen und Verschiedenes bedeuten.
  //
  // `value` ist, was ins Formular geschrieben wird, `label` was dasteht.
  // Bei Firmen ist beides derselbe Name; bei der Ladungsart steht in der
  // Spalte 'komplett'/'beilader', angezeigt wird der ausgeschriebene Text.
  // Der Auftraggeber kommt aus derselben Kundenliste wie die Ladestelle.
  const isLoadingPicker = activePicker === 'loadingCompany' || activePicker === 'clientCompany';
  const isCargoTypePicker = activePicker === 'cargoType';

  const pickerCompanies: PickerOption[] = isCargoTypePicker
    ? [
        { value: 'komplett', label: t('chefOwnOrder', 'cargoTypeKomplett'), address: '' },
        { value: 'beilader', label: t('chefOwnOrder', 'cargoTypeBeilader'), address: '' },
      ]
    : isLoadingPicker
      ? siteCompanies.map((c) => ({
          value: c.name,
          label: c.name,
          address: c.address,
          creditNote: c.sendsCreditNote,
        }))
      : unloadingSites.map((site) => ({
          value: site.name,
          label: site.name,
          address: site.address,
          suggested: site.suggested,
        }));

  // Gesucht wird nur in der langen Ladestellen-Liste, und zwar überall in
  // Name und Adresse — ein eingetippter Teil genügt, der Anfang muss es
  // nicht sein. Die Adresse zählt mit, damit sich der richtige Standort
  // über den Ort finden lässt.
  // Auch bei der Entladung: Die Liste wächst mit jedem Auftrag und hat
  // jetzt je Standort eine Zeile.
  const isSearchablePicker = isLoadingPicker || activePicker === 'unloadingCompany';
  const query = companySearch.trim().toLowerCase();
  const visibleCompanies =
    isSearchablePicker && query
      ? pickerCompanies.filter((option) =>
          formatSiteCompany({ name: option.label, address: option.address })
            .toLowerCase()
            .includes(query)
        )
      : pickerCompanies;

  const openPicker = (field: PickerField, stopIndex: number | null = null) => {
    setCompanySearch('');
    setStopTarget(stopIndex);
    setActivePicker(field);
    // Jedes Mal neu: Die Vorschläge hängen an der gerade eingetragenen
    // Ladefirma.
    if (field === 'unloadingCompany') {
      getUnloadingSites(form.loadingCompany).then(setUnloadingSites);
    }
  };

  // Mit einem Ladestellen-Standort kommt gleich seine Adresse ins Formular.
  // Sie steckt im gewählten Eintrag selbst — nachschlagen über den Namen
  // ginge hier fehl, denn bei mehreren Werken derselben Firma träfe man
  // irgendeines davon. Ist keine Adresse hinterlegt, bleibt stehen, was
  // schon im Feld steht, statt es zu leeren. Dasselbe gilt an der
  // Entladestelle.
  const pickCompany = (option: PickerOption) => {
    const field = activePicker as PickerField;
    if (stopTarget !== null) {
      setForm((prev) => ({ ...prev, ...pickStopCompany(prev, field, stopTarget, option) }));
      setActivePicker(null);
      return;
    }
    setForm((prev) => {
      const next = { ...prev, [field]: option.value };
      if (option.address && field === 'loadingCompany') {
        next.loadingAddress = option.address;
      }
      // Die Entladeadresse kommt aus dem letzten Auftrag zu diesem Standort.
      if (option.address && field === 'unloadingCompany') {
        next.unloadingAddress = option.address;
      }
      // Beim Auftraggeber immer übernehmen, auch leer: Die Anschrift gehört
      // zum gewählten Eintrag, eine vom vorigen darf nicht stehen bleiben.
      if (field === 'clientCompany') next.clientAddress = option.address;
      // Gutschrift wie beim Kunden, der die Rechnung bekäme.
      if (field === 'clientCompany' || (field === 'loadingCompany' && !prev.clientCompany.trim())) {
        next.creditNote = !!option.creditNote;
      }
      return next;
    });
    setActivePicker(null);
  };

  // Auftraggeber ohne Listeneintrag: entweder keiner (dann die Ladestelle)
  // oder ein Name, der noch nicht in der Liste steht. Ohne Anschrift — die
  // Rechnung sucht sie dann selbst über den Namen.
  const setClientWithoutAddress = (name: string) => {
    setForm((prev) => ({
      ...prev,
      clientCompany: name.trim(),
      clientAddress: '',
      creditNote: sendsCreditNote(name.trim() || prev.loadingCompany),
    }));
    setActivePicker(null);
  };
  const typedClient = companySearch.trim();
  const canUseTypedClient =
    activePicker === 'clientCompany' &&
    !!typedClient &&
    !pickerCompanies.some((option) => option.value.toLowerCase() === typedClient.toLowerCase());

  const handleSubmit = async () => {
    const { loadingCompany, loadingAddress, unloadingCompany, unloadingAddress } = form;

    // Pflicht sind nur Firma und Adresse der Lade- und Entladestelle: ohne sie
    // weiß niemand, wohin. Datum, Ladegut usw. kommen oft erst später.
    if (
      !loadingCompany.trim() || !loadingAddress.trim() ||
      !unloadingCompany.trim() || !unloadingAddress.trim()
    ) {
      showAlert(t('common', 'error'), t('chefOwnOrder', 'alertFillFields'));
      return;
    }

    if (hasInvalidDateRange(form)) {
      showAlert(t('common', 'error'), t('dateRange', 'alertInvalid'));
      return;
    }

    // Weitere Stellen: ganz leere fallen beim Speichern weg, angefangene
    // brauchen eine Adresse — ohne weiß der Fahrer nicht, wohin.
    const extraStops = [...cleanStops(form.extraLoadingStops), ...cleanStops(form.extraUnloadingStops)];
    if (extraStops.some((stop) => !stop.address)) {
      showAlert(t('common', 'error'), t('extraStops', 'alertAddressMissing'));
      return;
    }

    // Leer ist erlaubt (noch kein Preis vereinbart), Unlesbares nicht — das
    // würde sonst still als "kein Preis" gespeichert.
    const parsedPrice = parseAmount(price);
    if (price.trim() && (parsedPrice === null || parsedPrice < 0)) {
      showAlert(t('common', 'error'), t('chefOwnOrder', 'alertInvalidPrice'));
      return;
    }

    setIsSaving(true);
    try {
      await onSubmit(form, price);
      // Gespeichert: Der Entwurf hat ausgedient.
      await draft.clear();

      // Best-effort, after the fact: remembers freshly typed site companies
      // for next time's dropdowns. Never blocks saving if it fails (see
      // service) — fire-and-forget so it can't delay navigating back.
      addSiteCompanyIfNew(form.loadingCompany, form.loadingAddress);
      addUnloadingCompanyIfNew(form.unloadingCompany);
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(t('common', 'error'), message || t('chefOwnOrder', 'alertPdfFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      {/* Laptop/Desktop: zwei Spalten nebeneinander */}
      <View style={styles.pair}>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'orderNrLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('chefOwnOrder', 'orderNrPlaceholder')}
            value={form.orderNr}
            onChangeText={set('orderNr')}
            keyboardType="numeric"
          />
        </View>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'cargoTypeLabel')}</Text>
          <FluidPressable style={styles.selectField} onPress={() => openPicker('cargoType')}>
            <Text style={styles.selectValue}>
              {t('chefOwnOrder', form.cargoType === 'beilader' ? 'cargoTypeBeilader' : 'cargoTypeKomplett')}
            </Text>
            <Text style={styles.selectChevron}>▾</Text>
          </FluidPressable>
          <Text style={styles.cargoTypeHint}>{t('chefOwnOrder', 'cargoTypeHint')}</Text>
        </View>
      </View>

      {/* Nur für die Rechnung — steht auf keinem PDF und nicht beim Fahrer. */}
      <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'clientLabel')}</Text>
      {/* Ein Auswahlfeld wie bei der Ladungsart: Tippen öffnet die
          Firmenliste der Ladestelle. */}
      <FluidPressable style={styles.selectField} onPress={() => openPicker('clientCompany')}>
        <Text style={form.clientCompany ? styles.selectValue : styles.selectPlaceholder}>
          {form.clientCompany || t('chefOwnOrder', 'clientPlaceholder')}
        </Text>
        <Text style={styles.selectChevron}>▾</Text>
      </FluidPressable>
      <Text style={styles.cargoTypeHint}>
        {form.clientCompany.trim() && form.clientAddress
          ? form.clientAddress
          : t('chefOwnOrder', 'clientHint')}
      </Text>
      <CreditNoteCheckbox
        checked={form.creditNote}
        onChange={(checked) => setForm((prev) => ({ ...prev, creditNote: checked }))}
      />

      <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'priceLabel')}</Text>
      <EuroAmountInput
        style={styles.input}
        placeholder={t('chefOwnOrder', 'pricePlaceholder')}
        value={price}
        onChangeText={setPrice}
      />
      <Text style={styles.cargoTypeHint}>{t('chefOwnOrder', 'priceHint')}</Text>

      {/* Laptop/Desktop: zwei Spalten nebeneinander */}
      <View style={styles.pair}>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'loadingSection')}</Text>
          <DateRangeField
            from={form.loadingDate}
            until={form.loadingDateUntil}
            onChangeFrom={set('loadingDate')}
            onChangeUntil={set('loadingDateUntil')}
            placeholder={t('chefOwnOrder', 'dateLabel')}
          />
          <View style={styles.timeRow}>
            <View style={styles.timeInput}>
              <TimeField
                value={form.loadingTimeFrom}
                onChange={set('loadingTimeFrom')}
                placeholder={t('chefOwnOrder', 'timeFromLabel')}
              />
            </View>
            <View style={styles.timeInput}>
              <TimeField
                value={form.loadingTimeUntil}
                onChange={set('loadingTimeUntil')}
                placeholder={t('chefOwnOrder', 'timeUntilLabel')}
              />
        </View>
      </View>
      <View style={styles.comboRow}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.comboInput]}
          placeholder={t('chefOwnOrder', 'companyLabel')}
          value={form.loadingCompany}
          onChangeText={set('loadingCompany')}
        />
        <FluidPressable
          style={styles.comboChevronButton}
          onPress={() => openPicker('loadingCompany')}
        >
          <Text style={styles.selectChevron}>▾</Text>
        </FluidPressable>
      </View>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        placeholder={t('chefOwnOrder', 'addressLabel')}
        value={form.loadingAddress}
        onChangeText={set('loadingAddress')}
      />
      {hasExtraUnloading ? (
        <UnloadingStopDetails
          reference={form.referenceNumber}
          cargo={form.cargoDescription}
          onChangeReference={set('referenceNumber')}
          onChangeCargo={set('cargoDescription')}
          unloadingStops={form.extraUnloadingStops}
          onChangeUnloadingStops={(stops) =>
            setForm((prev) => ({ ...prev, extraUnloadingStops: stops }))
          }
        />
      ) : (
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={styles.input}
          placeholder={t('chefOwnOrder', 'cargoDescriptionLabel')}
          value={form.cargoDescription}
          onChangeText={set('cargoDescription')}
        />
      )}
      <PalletExchangeCheckbox
        checked={form.palletExchange}
        onChange={(checked) => setForm((prev) => ({ ...prev, palletExchange: checked }))}
      />
      {!hasExtraUnloading && (
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={styles.input}
          placeholder={t('chefOwnOrder', 'referenceNumberLabel')}
          value={form.referenceNumber}
          onChangeText={set('referenceNumber')}
        />
      )}
      <ExtraStopsEditor
        kind="loading"
        firstCompany={form.loadingCompany}
        stops={form.extraLoadingStops}
        onChange={(stops) => setForm((prev) => ({ ...prev, extraLoadingStops: stops }))}
        onPickCompany={(index) => openPicker('loadingCompany', index)}
      />

        </View>
        <View style={styles.pairItem}>
      <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'unloadingSection')}</Text>
      <DateRangeField
        from={form.unloadingDate}
        until={form.unloadingDateUntil}
        onChangeFrom={set('unloadingDate')}
        onChangeUntil={set('unloadingDateUntil')}
        placeholder={t('chefOwnOrder', 'dateLabel')}
      />
      <View style={styles.timeRow}>
        <View style={styles.timeInput}>
          <TimeField
            value={form.unloadingTimeFrom}
            onChange={set('unloadingTimeFrom')}
            placeholder={t('chefOwnOrder', 'timeFromLabel')}
          />
        </View>
        <View style={styles.timeInput}>
          <TimeField
            value={form.unloadingTimeUntil}
            onChange={set('unloadingTimeUntil')}
            placeholder={t('chefOwnOrder', 'timeUntilLabel')}
          />
        </View>
      </View>
      <View style={styles.comboRow}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.comboInput]}
          placeholder={t('chefOwnOrder', 'companyLabel')}
          value={form.unloadingCompany}
          onChangeText={set('unloadingCompany')}
        />
        <FluidPressable
          style={styles.comboChevronButton}
          onPress={() => openPicker('unloadingCompany')}
        >
          <Text style={styles.selectChevron}>▾</Text>
        </FluidPressable>
      </View>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        placeholder={t('chefOwnOrder', 'addressLabel')}
        value={form.unloadingAddress}
        onChangeText={set('unloadingAddress')}
      />
      <ExtraStopsEditor
        kind="unloading"
        firstCompany={form.unloadingCompany}
        stops={form.extraUnloadingStops}
        onChange={(stops) => setForm((prev) => ({ ...prev, extraUnloadingStops: stops }))}
        onPickCompany={(index) => openPicker('unloadingCompany', index)}
      />

        </View>
      </View>
      <FluidPressable
        style={[styles.createButton, isSaving && styles.buttonDisabled]}
        onPress={handleSubmit}
        disabled={isSaving}
      >
        {isSaving ? (
          <ActivityIndicator color="white" />
        ) : (
          <Text style={styles.createButtonText}>{submitLabel}</Text>
        )}
      </FluidPressable>

      <Modal
        visible={activePicker !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setActivePicker(null)}
      >
        <View style={styles.modalOverlay}>
          <BlurSurface
            intensity={30}
            tint="dark"
            fallbackColor="rgba(0,0,0,0.6)"
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('chefOwnOrder', 'companyLabel')}</Text>
              <FluidPressable onPress={() => setActivePicker(null)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            {isSearchablePicker && (
              <TextInput
                placeholderTextColor={c.placeholder}
                keyboardAppearance={scheme}
                style={styles.input}
                placeholder={
                  activePicker === 'unloadingCompany'
                    ? t('unloadingSites', 'searchPlaceholder')
                    : t('chefOwnOrder', 'companySearchPlaceholder')
                }
                value={companySearch}
                onChangeText={setCompanySearch}
                autoFocus
              />
            )}
            {/* Neue Firma samt Anschrift, UID und BMD-Konto direkt hier anlegen
                (components/NewCompanyModal.tsx) — BMD ist noch nicht verbunden. */}
            {canCreateCompany && (
              <FluidPressable style={styles.vehicleOption} onPress={startNewCompany}>
                <Text style={[styles.vehicleOptionText, { color: c.tint, fontWeight: '600' }]}>
                  <MaterialIcons name="add" size={16} color={c.tint} /> {t('newCompany', 'option')}
                </Text>
              </FluidPressable>
            )}
            {activePicker === 'clientCompany' && (
              <>
                <FluidPressable style={styles.vehicleOption} onPress={() => setClientWithoutAddress('')}>
                  <Text style={styles.pickerOptionMuted}>{t('chefOwnOrder', 'clientNone')}</Text>
                </FluidPressable>
                {canUseTypedClient && (
                  <FluidPressable
                    style={styles.vehicleOption}
                    onPress={() => setClientWithoutAddress(typedClient)}
                  >
                    <Text style={styles.vehicleOptionText}>
                      {t('chefOwnOrder', 'clientUseTyped').replace('{name}', typedClient)}
                    </Text>
                  </FluidPressable>
                )}
              </>
            )}
            {pickerCompanies.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('chefOwnOrder', 'noCompaniesYet')}
              </Text>
            ) : visibleCompanies.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('chefOwnOrder', 'noCompanyMatches')}
              </Text>
            ) : (
              <FlatList
                data={visibleCompanies}
                keyExtractor={(item) => `${item.value}|${item.address}`}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item, index }) => (
                  <>
                    <UnloadingSiteHeader
                      items={visibleCompanies}
                      index={index}
                      loadingCompany={form.loadingCompany}
                    />
                    <FluidPressable style={styles.vehicleOption} onPress={() => pickCompany(item)}>
                      <Text style={styles.vehicleOptionText}>{item.label}</Text>
                      {!!item.address && (
                        <Text style={styles.vehicleOptionAddress}>{item.address}</Text>
                      )}
                    </FluidPressable>
                  </>
                )}
              />
            )}
          </View>
        </View>
      </Modal>

      <NewCompanyModal
        table={newCompanyFor ? 'site_companies' : null}
        initialName={newCompanyName}
        onClose={() => setNewCompanyFor(null)}
        onCreated={handleCompanyCreated}
      />
    </>
  );
}

const createStyles = (theme: AppTheme) => {
  const u = uiStyles(theme);
  return StyleSheet.create({
    pair: u.pair,
    pairItem: u.pairItem,
    sectionTitle: u.sectionTitle,
    input: u.input,
    timeRow: {
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    timeInput: {
      flex: 1,
    },
    comboRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.xs,
    },
    comboInput: {
      flex: 1,
    },
    comboChevronButton: {
      ...u.field,
      width: 48,
      paddingHorizontal: 0,
      justifyContent: 'center',
    },
    emptyPickerText: {
      ...u.emptyStateSubtext,
      paddingVertical: Spacing.lg,
    },
    selectChevron: u.chevron,
    createButton: {
      ...u.primaryButton,
      marginTop: Spacing.lg,
    },
    createButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    vehicleOption: u.option,
    vehicleOptionText: u.optionText,
    selectField: u.field,
    selectValue: u.fieldValue,
    selectPlaceholder: u.fieldPlaceholder,
    pickerOptionMuted: {
      ...u.optionText,
      color: theme.c.textSecondary,
      fontStyle: 'italic',
    },
    cargoTypeHint: u.hint,
    vehicleOptionAddress: u.optionSubtext,
  });
};
