import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import type { ExternalOrderFields } from '@/app/services/externalOrderService';
import { parseAmount } from '@/app/services/invoiceService';
import {
  addCarrierCompanyIfNew,
  getCarrierCompanies,
  type CarrierCompany,
} from '@/app/services/carrierCompanyService';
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
import { UnloadingSiteHeader } from '@/components/UnloadingSiteHeader';
import { CreditNoteCheckbox } from '@/components/CreditNoteCheckbox';
import { PalletExchangeCheckbox } from '@/components/PalletExchangeCheckbox';
import { DateRangeField } from '@/components/DateRangeField';
import { ExtraStopsEditor } from '@/components/ExtraStopsEditor';
import { NewCompanyModal } from '@/components/NewCompanyModal';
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
import { cleanStops, hasInvalidDateRange, pickStopCompany } from '@/lib/extraStops';
import { UnloadingStopDetails } from '@/components/UnloadingStopDetails';
import { formatEuro, PAYMENT_TERMS_OPTIONS, VEHICLE_TYPE_OPTIONS } from '@/lib/transportauftragPdf';
import { type ReactNode, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

type PickerField =
  | 'vehicleType'
  | 'paymentTerms'
  | 'recipientCompany'
  | 'loadingCompany'
  | 'unloadingCompany'
  | 'clientCompany';

const emptyFields: ExternalOrderFields = {
  createdBy: '',
  orderNr: '',
  recipientCompany: '',
  recipientAddress: '',
  recipientContact: '',
  loadingDate: '',
  loadingDateUntil: '',
  loadingTimeFrom: '',
  loadingTimeUntil: '',
  loadingCompany: '',
  loadingAddress: '',
  loadingNumber: '',
  cargoDescription: '',
  loadingMeters: '',
  unloadingDate: '',
  unloadingDateUntil: '',
  unloadingTimeFrom: '',
  unloadingTimeUntil: '',
  unloadingCompany: '',
  unloadingAddress: '',
  extraLoadingStops: [],
  extraUnloadingStops: [],
  freightRate: '',
  deadlineSurcharge: '',
  paymentTerms: PAYMENT_TERMS_OPTIONS[0],
  vehicleType: '',
  notes: '',
  licensePlate: '',
  driverName: '',
  clientCompany: '',
  clientAddress: '',
  creditNote: false,
  palletExchange: false,
  customerPrice: '',
};

// Ältere Aufträge haben hier noch die frühere Vorgabe 0,00 gespeichert. Sie
// zeigen wie neue den grauen Platzhalter, damit klar ist, was einzutragen ist.
const blankIfZero = (amount: string) => (amount.trim() === '0,00' ? '' : amount);

const formatStoredAmount = (amount: string) => {
  const value = blankIfZero(amount);
  return value.trim() ? formatEuro(value) : value;
};

interface ExternalOrderFormProps {
  initialValues?: Partial<ExternalOrderFields>;
  submitLabel: string;
  onSubmit: (fields: ExternalOrderFields) => Promise<void>;
  /**
   * Zusätzlicher Abschnitt direkt über dem Speichern-Button, der die
   * aktuellen Eingaben kennt — beim Anlegen der Fahrer-Zugang, dessen Name
   * aus "An Firma" vorbelegt wird.
   */
  renderBeforeSubmit?: (fields: ExternalOrderFields) => ReactNode;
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

// Shared by app/chef/external-order/new.tsx (create) and [id].tsx (edit) —
// all the field UI and validation lives here; each screen only supplies
// starting values and what "submit" actually does (create vs. update).
export function ExternalOrderForm({
  initialValues,
  submitLabel,
  onSubmit,
  renderBeforeSubmit,
  draftKey,
  draftMeta,
  draftKeepUnchanged,
}: ExternalOrderFormProps) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();

  const [form, setForm] = useState<ExternalOrderFields>(() => {
    const initial = { ...emptyFields, ...initialValues };
    return {
      ...initial,
      // Ältere Aufträge haben z. B. "1250" gespeichert — gleich wie eine neue
      // Eingabe als "1.250,00" anzeigen.
      freightRate: formatStoredAmount(initial.freightRate),
      deadlineSurcharge: formatStoredAmount(initial.deadlineSurcharge),
    };
  });
  const [carrierCompanies, setCarrierCompanies] = useState<CarrierCompany[]>([]);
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
  type CompanyField = 'loadingCompany' | 'clientCompany' | 'recipientCompany';
  const [newCompanyFor, setNewCompanyFor] = useState<CompanyField | null>(null);
  const [newCompanyName, setNewCompanyName] = useState('');
  // Bei weiteren Stellen nicht: Die neue Firma landete sonst bei der ersten.
  const canCreateCompany =
    stopTarget === null &&
    (activePicker === 'loadingCompany' ||
      activePicker === 'clientCompany' ||
      activePicker === 'recipientCompany');
  const startNewCompany = () => {
    setNewCompanyName(companySearch);
    setNewCompanyFor(activePicker as CompanyField);
    setActivePicker(null);
  };
  const handleCompanyCreated = (company: {
    name: string;
    address: string;
    sendsCreditNote: boolean;
  }) => {
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'de');
    if (newCompanyFor === 'recipientCompany') {
      setCarrierCompanies((prev) => [...prev, company].sort(byName));
    } else {
      setSiteCompanies((prev) => [...prev, company].sort(byName));
    }
    setForm((prev) => {
      if (newCompanyFor === 'recipientCompany') {
        return {
          ...prev,
          recipientCompany: company.name,
          recipientAddress: company.address || prev.recipientAddress,
        };
      }
      if (newCompanyFor === 'clientCompany') {
        return {
          ...prev,
          clientCompany: company.name,
          clientAddress: company.address,
          creditNote: company.sendsCreditNote,
        };
      }
      return {
        ...prev,
        loadingCompany: company.name,
        loadingAddress: company.address || prev.loadingAddress,
        creditNote: prev.clientCompany.trim() ? prev.creditNote : company.sendsCreditNote,
      };
    });
    setNewCompanyFor(null);
  };

  const draft = useFormDraft(draftKey, form, {
    meta: draftMeta,
    keepUnchanged: draftKeepUnchanged,
  });

  useEffect(() => {
    getCarrierCompanies().then(setCarrierCompanies);
    getSiteCompanies().then(setSiteCompanies);
  }, []);

  const set = (field: keyof ExternalOrderFields) => (value: string) =>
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
  // ist die Liste durchgehend {name, address} — die Adresse gehört sichtbar
  // dazu, sonst stünden mehrere Zeilen da, die gleich aussehen und
  // Verschiedenes bedeuten. Bei allen anderen Pickern bleibt sie leer.
  const toOptions = (values: string[]): SiteCompany[] =>
    values.map((name) => ({ name, address: '' }));

  const pickerOptions: (SiteCompany & { suggested?: boolean })[] =
    activePicker === 'vehicleType'
      ? toOptions(VEHICLE_TYPE_OPTIONS)
      : activePicker === 'paymentTerms'
        ? toOptions(PAYMENT_TERMS_OPTIONS)
        : activePicker === 'recipientCompany'
          ? carrierCompanies
          : activePicker === 'unloadingCompany'
            ? unloadingSites
            : siteCompanies;
  const pickerTitle =
    activePicker === 'vehicleType'
      ? t('chefExternalOrder', 'vehicleTypeLabel')
      : activePicker === 'paymentTerms'
        ? t('chefExternalOrder', 'paymentTermsLabel')
        : t('chefExternalOrder', 'companyLabel');
  const isClosedListPicker = activePicker === 'vehicleType' || activePicker === 'paymentTerms';

  // Durchsucht werden die beiden gewachsenen Firmenlisten — Ladestellen
  // und Frächter. Gesucht wird überall in Name und Adresse: Ein
  // eingetippter Teil genügt, der Anfang muss es nicht sein, und über den
  // Ort findet sich der richtige Standort. Bei Transportmittel,
  // Zahlungskonditionen bleibt die Suche aus: Die Listen sind kurz, ein
  // Suchfeld wäre dort nur im Weg. Die Entladestellen wachsen mit jedem
  // Auftrag, dort gibt es sie.
  // Der Auftraggeber kommt aus derselben Kundenliste wie die Ladestelle
  // (siehe pickerOptions: alles, was kein anderer Picker ist, ist siteCompanies).
  const isSearchablePicker =
    activePicker === 'loadingCompany' ||
    activePicker === 'unloadingCompany' ||
    activePicker === 'recipientCompany' ||
    activePicker === 'clientCompany';
  const query = companySearch.trim().toLowerCase();
  const visibleOptions =
    isSearchablePicker && query
      ? pickerOptions.filter((option) =>
          formatSiteCompany(option).toLowerCase().includes(query)
        )
      : pickerOptions;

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
  const pickOption = (option: SiteCompany) => {
    const field = activePicker as PickerField;
    if (stopTarget !== null) {
      setForm((prev) => ({ ...prev, ...pickStopCompany(prev, field, stopTarget, option) }));
      setActivePicker(null);
      return;
    }
    setForm((prev) => {
      const next = { ...prev, [field]: option.name };
      if (option.address) {
        // Beim Empfänger dieselbe Bequemlichkeit wie an der Ladestelle:
        // Die hinterlegte Geschäftsanschrift des Frächters geht direkt ins
        // Adressfeld, das auf dem Transportauftrag unter "An Firma" steht.
        if (field === 'loadingCompany') next.loadingAddress = option.address;
        // Die Entladeadresse kommt aus dem letzten Auftrag zu diesem Standort.
        if (field === 'unloadingCompany') next.unloadingAddress = option.address;
        if (field === 'recipientCompany') next.recipientAddress = option.address;
      }
      // Beim Auftraggeber immer übernehmen, auch leer: Die Anschrift gehört
      // zum gewählten Eintrag, eine vom vorigen darf nicht stehen bleiben.
      if (field === 'clientCompany') next.clientAddress = option.address;
      // Gutschrift wie beim Kunden, der die Rechnung bekäme.
      if (field === 'clientCompany' || (field === 'loadingCompany' && !prev.clientCompany.trim())) {
        next.creditNote = !!option.sendsCreditNote;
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
    !pickerOptions.some((option) => option.name.toLowerCase() === typedClient.toLowerCase());

  const handleSubmit = async () => {
    const { loadingCompany, loadingAddress, unloadingCompany, unloadingAddress } = form;

    // Pflicht sind nur Firma und Adresse der Lade- und Entladestelle, wie beim
    // eigenen Auftrag. Frachtführer, Datum, Ladegut usw. dürfen fehlen.
    if (
      !loadingCompany.trim() || !loadingAddress.trim() ||
      !unloadingCompany.trim() || !unloadingAddress.trim()
    ) {
      showAlert(t('common', 'error'), t('chefExternalOrder', 'alertFillFields'));
      return;
    }

    // Weitere Stellen: ganz leere fallen beim Speichern weg, angefangene
    // brauchen eine Adresse — ohne weiß der Fahrer nicht, wohin.
    if (hasInvalidDateRange(form)) {
      showAlert(t('common', 'error'), t('dateRange', 'alertInvalid'));
      return;
    }

    const extraStops = [...cleanStops(form.extraLoadingStops), ...cleanStops(form.extraUnloadingStops)];
    if (extraStops.some((stop) => !stop.address)) {
      showAlert(t('common', 'error'), t('extraStops', 'alertAddressMissing'));
      return;
    }

    // Leer ist erlaubt (noch kein Preis vereinbart), Unlesbares nicht — das
    // würde sonst still als "kein Preis" gespeichert.
    const parsedPrice = parseAmount(form.customerPrice);
    if (form.customerPrice.trim() && (parsedPrice === null || parsedPrice < 0)) {
      showAlert(t('common', 'error'), t('chefExternalOrder', 'alertInvalidCustomerPrice'));
      return;
    }

    setIsSaving(true);
    try {
      await onSubmit(form);
      // Gespeichert: Der Entwurf hat ausgedient.
      await draft.clear();

      // Best-effort, after the fact: remembers freshly typed companies for
      // next time's dropdowns. Never blocks saving if it fails (see
      // service) — fire-and-forget so it can't delay navigating back.
      addCarrierCompanyIfNew(form.recipientCompany, form.recipientAddress);
      addSiteCompanyIfNew(form.loadingCompany, form.loadingAddress);
      addUnloadingCompanyIfNew(form.unloadingCompany);
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(t('common', 'error'), message || t('chefExternalOrder', 'alertPdfFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <Text style={styles.hint}>{t('chefExternalOrder', 'hint')}</Text>

      <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'orderNrLabel')}</Text>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        placeholder={t('chefExternalOrder', 'orderNrPlaceholder')}
        value={form.orderNr}
        onChangeText={set('orderNr')}
        keyboardType="numeric"
      />

      {/* Nur für die Rechnung — steht nicht auf dem Transportauftrag und
          nicht in der App des fremden Fahrers. */}
      <Text style={styles.sectionTitle}>{t('chefOwnOrder', 'clientLabel')}</Text>
      {/* Ein Auswahlfeld: Tippen öffnet die Firmenliste der Ladestelle. */}
      <FluidPressable style={styles.selectField} onPress={() => openPicker('clientCompany')}>
        <Text style={form.clientCompany ? styles.selectValue : styles.selectPlaceholder}>
          {form.clientCompany || t('chefOwnOrder', 'clientPlaceholder')}
        </Text>
        <Text style={styles.selectChevron}>▾</Text>
      </FluidPressable>
      <Text style={styles.hint}>
        {form.clientCompany.trim() && form.clientAddress
          ? form.clientAddress
          : t('chefOwnOrder', 'clientHint')}
      </Text>
      <CreditNoteCheckbox
        checked={form.creditNote}
        onChange={(checked) => setForm((prev) => ({ ...prev, creditNote: checked }))}
      />

      <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'recipientSection')}</Text>
      <View style={styles.comboRow}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.comboInput]}
          placeholder={t('chefExternalOrder', 'recipientCompanyLabel')}
          value={form.recipientCompany}
          onChangeText={set('recipientCompany')}
        />
        <FluidPressable
          style={styles.comboChevronButton}
          onPress={() => openPicker('recipientCompany')}
        >
          <Text style={styles.selectChevron}>▾</Text>
        </FluidPressable>
      </View>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={[styles.input, styles.multiline]}
        placeholder={t('chefExternalOrder', 'recipientAddressLabel')}
        value={form.recipientAddress}
        onChangeText={set('recipientAddress')}
        multiline
      />
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        placeholder={t('chefExternalOrder', 'recipientContactLabel')}
        value={form.recipientContact}
        onChangeText={set('recipientContact')}
      />

      {/* Laptop/Desktop: zwei Spalten nebeneinander */}
      <View style={styles.pair}>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'loadingSection')}</Text>
          <DateRangeField
            from={form.loadingDate}
            until={form.loadingDateUntil}
            onChangeFrom={set('loadingDate')}
            onChangeUntil={set('loadingDateUntil')}
            placeholder={t('chefExternalOrder', 'dateLabel')}
          />
          <View style={styles.timeRow}>
            <View style={styles.timeInput}>
              <TimeField
                value={form.loadingTimeFrom}
                onChange={set('loadingTimeFrom')}
                placeholder={t('chefExternalOrder', 'timeFromLabel')}
              />
            </View>
            <View style={styles.timeInput}>
              <TimeField
                value={form.loadingTimeUntil}
                onChange={set('loadingTimeUntil')}
                placeholder={t('chefExternalOrder', 'timeUntilLabel')}
              />
        </View>
      </View>
      <View style={styles.comboRow}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.comboInput]}
          placeholder={t('chefExternalOrder', 'companyLabel')}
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
        placeholder={t('chefExternalOrder', 'addressLabel')}
        value={form.loadingAddress}
        onChangeText={set('loadingAddress')}
      />
      {hasExtraUnloading ? (
        <UnloadingStopDetails
          reference={form.loadingNumber}
          cargo={form.cargoDescription}
          onChangeReference={set('loadingNumber')}
          onChangeCargo={set('cargoDescription')}
          unloadingStops={form.extraUnloadingStops}
          onChangeUnloadingStops={(stops) =>
            setForm((prev) => ({ ...prev, extraUnloadingStops: stops }))
          }
        />
      ) : (
        <>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('chefExternalOrder', 'loadingNumberLabel')}
            value={form.loadingNumber}
            onChangeText={set('loadingNumber')}
          />
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('chefExternalOrder', 'cargoDescriptionLabel')}
            value={form.cargoDescription}
            onChangeText={set('cargoDescription')}
          />
        </>
      )}
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        placeholder={t('chefExternalOrder', 'loadingMetersLabel')}
        value={form.loadingMeters}
        onChangeText={set('loadingMeters')}
      />
      <PalletExchangeCheckbox
        checked={form.palletExchange}
        onChange={(checked) => setForm((prev) => ({ ...prev, palletExchange: checked }))}
      />
      <ExtraStopsEditor
        kind="loading"
        firstCompany={form.loadingCompany}
        stops={form.extraLoadingStops}
        onChange={(stops) => setForm((prev) => ({ ...prev, extraLoadingStops: stops }))}
        onPickCompany={(index) => openPicker('loadingCompany', index)}
      />

        </View>
        <View style={styles.pairItem}>
      <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'unloadingSection')}</Text>
      <DateRangeField
        from={form.unloadingDate}
        until={form.unloadingDateUntil}
        onChangeFrom={set('unloadingDate')}
        onChangeUntil={set('unloadingDateUntil')}
        placeholder={t('chefExternalOrder', 'dateLabel')}
      />
      <View style={styles.timeRow}>
        <View style={styles.timeInput}>
          <TimeField
            value={form.unloadingTimeFrom}
            onChange={set('unloadingTimeFrom')}
            placeholder={t('chefExternalOrder', 'timeFromLabel')}
          />
        </View>
        <View style={styles.timeInput}>
          <TimeField
            value={form.unloadingTimeUntil}
            onChange={set('unloadingTimeUntil')}
            placeholder={t('chefExternalOrder', 'timeUntilLabel')}
          />
        </View>
      </View>
      <View style={styles.comboRow}>
        <TextInput
          placeholderTextColor={c.placeholder}
          keyboardAppearance={scheme}
          style={[styles.input, styles.comboInput]}
          placeholder={t('chefExternalOrder', 'companyLabel')}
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
        placeholder={t('chefExternalOrder', 'addressLabel')}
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
      
      {/* Laptop/Desktop: zwei Spalten nebeneinander */}
      <View style={styles.pair}>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'customerPriceLabel')}</Text>
          <EuroAmountInput
            style={styles.input}
            placeholder={t('chefExternalOrder', 'customerPricePlaceholder')}
            value={form.customerPrice}
            onChangeText={set('customerPrice')}
          />
          <Text style={styles.hint}>{t('chefExternalOrder', 'customerPriceHint')}</Text>

          <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'conditionsSection')}</Text>
          <EuroAmountInput
            style={styles.input}
            placeholder={t('chefExternalOrder', 'freightRateLabel')}
            value={form.freightRate}
            onChangeText={set('freightRate')}
            keyboardType="numeric"
          />
          <EuroAmountInput
            style={styles.input}
            placeholder={t('chefExternalOrder', 'deadlineSurchargeLabel')}
            value={form.deadlineSurcharge}
            onChangeText={set('deadlineSurcharge')}
            keyboardType="numeric"
          />

          <FluidPressable style={styles.selectField} onPress={() => openPicker('paymentTerms')}>
            <Text style={form.paymentTerms ? styles.selectValue : styles.selectPlaceholder}>
              {form.paymentTerms || t('chefExternalOrder', 'paymentTermsLabel')}
            </Text>
            <Text style={styles.selectChevron}>▾</Text>
          </FluidPressable>

          <FluidPressable style={styles.selectField} onPress={() => openPicker('vehicleType')}>
            <Text style={form.vehicleType ? styles.selectValue : styles.selectPlaceholder}>
              {form.vehicleType || t('chefExternalOrder', 'vehicleTypeLabel')}
            </Text>
            <Text style={styles.selectChevron}>▾</Text>
          </FluidPressable>

          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={[styles.input, styles.multiline]}
            placeholder={t('chefExternalOrder', 'notesLabel')}
            value={form.notes}
            onChangeText={set('notes')}
            multiline
          />

        </View>
        <View style={styles.pairItem}>
          <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'optionalSection')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('chefExternalOrder', 'licensePlateLabel')}
            value={form.licensePlate}
            onChangeText={set('licensePlate')}
          />
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('chefExternalOrder', 'driverNameLabel')}
            value={form.driverName}
            onChangeText={set('driverName')}
          />

        </View>
      </View>
      {renderBeforeSubmit?.(form)}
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
              <Text style={styles.modalTitle}>{pickerTitle}</Text>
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
                    : t('chefExternalOrder', 'companySearchPlaceholder')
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
            {!isClosedListPicker && pickerOptions.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('chefExternalOrder', 'noCompaniesYet')}
              </Text>
            ) : visibleOptions.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('chefExternalOrder', 'noCompanyMatches')}
              </Text>
            ) : (
              <FlatList
                data={visibleOptions}
                keyExtractor={(item) => `${item.name}|${item.address}`}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item, index }) => (
                  <>
                    <UnloadingSiteHeader
                      items={visibleOptions}
                      index={index}
                      loadingCompany={form.loadingCompany}
                    />
                    <FluidPressable style={styles.vehicleOption} onPress={() => pickOption(item)}>
                      <Text style={styles.vehicleOptionText}>{item.name}</Text>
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
        table={
          newCompanyFor === 'recipientCompany'
            ? 'carrier_companies'
            : newCompanyFor
              ? 'site_companies'
              : null
        }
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
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.xs,
      paddingHorizontal: Spacing.xxs,
    },
    sectionTitle: u.sectionTitle,
    input: u.input,
    multiline: {
      minHeight: 96,
      textAlignVertical: 'top',
    },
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
    selectField: u.field,
    selectValue: u.fieldValue,
    selectPlaceholder: u.fieldPlaceholder,
    pickerOptionMuted: {
      ...u.optionText,
      color: theme.c.textSecondary,
      fontStyle: 'italic',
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
    vehicleOptionAddress: u.optionSubtext,
    vehicleOptionText: u.optionText,
  });
};
