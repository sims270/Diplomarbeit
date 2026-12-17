import { companyKey, createCompanyDirectory } from '@/app/services/companyDirectory';
import { supabase } from '@/lib/supabase';

/**
 * Backs the "Firma" combobox at Entladung on both order forms (Auftrag und
 * Fremdauftrag). Eigene Liste, getrennt von site_companies: dort stehen die
 * importierten Kundenfirmen samt Adresse für die Ladestelle, an der
 * Entladestelle kommen andere Firmen vor. Diese Liste startet leer und
 * wächst von selbst — eine frei eingetippte Entladefirma steht beim
 * nächsten Auftrag im Dropdown.
 * Table: supabase/migrations/20260910110000_create_unloading_companies.sql
 */
const unloadingCompanies = createCompanyDirectory('unloading_companies');

export const getUnloadingCompanies = unloadingCompanies.getAll;
export const addUnloadingCompanyIfNew = unloadingCompanies.addIfNew;

/** Eine Entladestelle: Firma samt Adresse. Eine Firma mit zwei Lagern steht zweimal da. */
export interface UnloadingSite {
  name: string;
  address: string;
  /** Schon mit der gewählten Ladefirma gefahren: steht oben in der Liste. */
  suggested: boolean;
}

interface UnloadingSiteRow {
  name: string;
  address: string;
  matches: number;
  last_used: string | null;
}

/**
 * Alle Entladestellen, die zur Ladefirma passenden zuerst (die häufigste
 * oben), darunter alle anderen nach Namen. Die Adressen kommen aus den
 * gespeicherten Aufträgen: Wer einmal eine Entladestelle mit Adresse
 * eingetragen hat, bekommt sie beim nächsten Mal mit.
 * Datenbankfunktion: supabase/migrations/20261217120000_unloading_sites.sql.
 *
 * Fällt weich zurück auf die reine Namensliste, falls die Funktion noch
 * nicht eingespielt ist: Das Formular soll nie daran scheitern.
 */
export async function getUnloadingSites(loadingCompany: string): Promise<UnloadingSite[]> {
  const { data, error } = await supabase.rpc('unloading_sites', {
    p_loading_company: loadingCompany.trim() || null,
  });

  if (error) {
    console.warn('[unloadingSites] could not load sites:', error.message);
    const names = await getUnloadingCompanies();
    return names.map((name) => ({ name, address: '', suggested: false }));
  }

  const rows = (data ?? []) as UnloadingSiteRow[];

  // Ohne Adresse nur, wenn es von der Firma gar keinen Standort mit Adresse
  // gibt. Sonst stünde eine leere Zeile neben dem echten Standort.
  const withAddress = new Set(
    rows.filter((row) => row.address.trim()).map((row) => companyKey(row.name))
  );
  const sites = rows.filter(
    (row) => row.address.trim() || !withAddress.has(companyKey(row.name))
  );

  const suggested = sites
    .filter((row) => row.matches > 0)
    .sort(
      (a, b) =>
        b.matches - a.matches || (b.last_used ?? '').localeCompare(a.last_used ?? '')
    );
  const others = sites
    .filter((row) => row.matches === 0)
    .sort(
      (a, b) => a.name.localeCompare(b.name, 'de') || a.address.localeCompare(b.address, 'de')
    );

  return [
    ...suggested.map((row) => ({ name: row.name, address: row.address, suggested: true })),
    ...others.map((row) => ({ name: row.name, address: row.address, suggested: false })),
  ];
}
