import { LIGNES_IMPORT_MAX, type LigneImportProduit } from "@multiboutique/shared";

// Lecture du fichier d'import de produits : la première feuille dont la ligne
// d'en-tête nomme au moins le nom et le code (ou la catégorie) du produit. Le
// format de référence est l'export Odoo « Produit (product.template) » :
// id, Name, code, catégorie, List price, Cout. Les colonnes se reconnaissent à
// leur titre, dans n'importe quel ordre ; les autres sont ignorées (dont l'id
// Odoo). Les cellules partent telles quelles : l'API les vérifie.

type Cellule = string | number | boolean | Date | null;
export interface Feuille {
  sheet: string;
  data: Cellule[][];
}

type Champ = "nom" | "code" | "categorie" | "prix_vente" | "cout_revient";

const TITRES: Record<Champ, string[]> = {
  nom: ["name", "nom", "nom du produit", "produit", "designation"],
  code: ["code", "default code", "reference interne", "code produit", "reference"],
  categorie: ["categorie", "categ id", "category", "categorie de produit", "categorie du produit", "rayon"],
  prix_vente: ["list price", "prix de vente", "prix", "sales price", "prix de vente unitaire"],
  cout_revient: ["cout", "standard price", "cost", "cout de revient", "prix de revient"],
};

const normaliser = (titre: Cellule) =>
  String(titre ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim();

function colonnes(entete: Cellule[]): Partial<Record<Champ, number>> {
  const titres = entete.map(normaliser);
  const trouvees: Partial<Record<Champ, number>> = {};
  // Par ordre de préférence des titres : « code » l'emporte sur « référence ».
  for (const champ of Object.keys(TITRES) as Champ[]) {
    const i = TITRES[champ].map((t) => titres.indexOf(t)).find((i) => i >= 0);
    if (i !== undefined) trouvees[champ] = i;
  }
  return trouvees;
}

const texte = (c: Cellule | undefined) => (c == null ? "" : c instanceof Date ? "" : String(c).trim());
const montant = (c: Cellule | undefined): number | string | null =>
  typeof c === "number" ? c : c == null || typeof c === "boolean" || c instanceof Date ? null : String(c).trim().slice(0, 50) || null;

export type LectureImport = { feuille: string; lignes: LigneImportProduit[] } | { erreur: string };

/** Lignes à importer d'un classeur déjà lu (read-excel-file). */
export function lignesDuClasseur(feuilles: Feuille[]): LectureImport {
  for (const { sheet, data } of feuilles) {
    const col = colonnes(data[0] ?? []);
    if (col.nom === undefined || (col.code === undefined && col.categorie === undefined)) continue;

    const lignes: LigneImportProduit[] = [];
    data.slice(1).forEach((cellules, i) => {
      const valeur = (champ: Champ) => (col[champ] === undefined ? undefined : cellules[col[champ]!]);
      const ligne: LigneImportProduit = {
        ligne: i + 2,
        nom: texte(valeur("nom")).slice(0, 200),
        code: texte(valeur("code")).slice(0, 50),
        categorie: texte(valeur("categorie")).slice(0, 200),
        prix_vente: montant(valeur("prix_vente")),
        cout_revient: montant(valeur("cout_revient")),
      };
      // Ligne entièrement vide (fin de tableau, séparateur) : ignorée.
      if (ligne.nom || ligne.code || ligne.categorie) lignes.push(ligne);
    });
    if (lignes.length === 0) return { erreur: `La feuille « ${sheet} » ne contient aucun produit` };
    if (lignes.length > LIGNES_IMPORT_MAX) {
      return { erreur: `${lignes.length} produits : au plus ${LIGNES_IMPORT_MAX} par import, découpez le fichier` };
    }
    return { feuille: sheet, lignes };
  }
  return {
    erreur:
      "Aucune feuille reconnue : la première ligne doit porter les titres des colonnes, dont au moins « Name » (ou « Nom ») et « code » ou « catégorie »",
  };
}

/** Lit un fichier .xlsx choisi par l'utilisateur. La bibliothèque n'est chargée qu'à ce moment. */
export async function lireFichierImport(fichier: File): Promise<LectureImport> {
  const { default: readXlsxFile } = await import("read-excel-file/browser");
  try {
    return lignesDuClasseur(await readXlsxFile(fichier));
  } catch {
    return { erreur: "Fichier illisible : choisissez un classeur Excel (.xlsx)" };
  }
}
