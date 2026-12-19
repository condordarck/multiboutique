import { aPermission, type ActionImport, type CompteRenduImport, type LigneImportProduit } from "@multiboutique/shared";
import { exigerAccesBoutique } from "./acces";
import type { Db, Utilisateur } from "./contexte";
import { ErreurMetier } from "./erreurs";
import { genererCodeProduit, type Requeteur } from "./interne";

// Import de produits depuis un fichier Excel (export Odoo product.template ou
// fichier de même forme). Une ligne = un produit du catalogue commun, avec son
// prix et son coût dans la boutique de l'import.
//
// - produit reconnu par son code (ou sa référence ; sans code, par son nom) :
//   nom, catégorie, prix et coût mis à jour ; le stock n'est jamais touché ;
// - catégorie inconnue : créée ;
// - prix ou coût à 0 ou vide : produit nouveau importé à 0 (« à compléter »),
//   produit existant gardant son prix.
// Une ligne en erreur est écartée, les autres sont importées. En simulation,
// le même traitement tourne dans une transaction annulée : le compte rendu
// annoncé est celui que l'import produira.

const CODE_VALIDE = /^[A-Z0-9-]{2,20}$/;
const MONTANT_MAX = 9_999_999_999.99; // DECIMAL(12,2)

/** Nom comparable : sans accents, casse ni espaces superflus. */
function cle(texte: string): string {
  return texte.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Montant d'une cellule : nombre, ou texte tel que « 1 500 » ou « 1500,50 ».
 * null : cellule vide. Lève une ErreurMetier si la valeur est illisible.
 */
export function lireMontantImport(valeur: number | string | null | undefined, libelle: string): number | null {
  if (valeur == null) return null;
  let nombre: number;
  if (typeof valeur === "number") {
    nombre = valeur;
  } else {
    const texte = valeur.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
    if (texte === "") return null;
    if (!/^-?\d+(\.\d+)?$/.test(texte)) throw new ErreurMetier(`${libelle} illisible : « ${valeur.trim()} »`);
    nombre = Number(texte);
  }
  if (!Number.isFinite(nombre)) throw new ErreurMetier(`${libelle} illisible`);
  if (nombre < 0) throw new ErreurMetier(`${libelle} négatif`);
  if (nombre > MONTANT_MAX) throw new ErreurMetier(`${libelle} trop grand`);
  return Math.round(nombre * 100) / 100;
}

/** Code court d'une nouvelle catégorie : 3 lettres sans accents, suffixe si pris (BOU, BOUB…). */
export function codeCategorie(nom: string, pris: Set<string>): string {
  const base = nom.normalize("NFD").replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 3) || "CAT";
  if (!pris.has(base)) return base;
  for (let i = 2; i <= 26; i++) {
    const code = base + String.fromCharCode(64 + i);
    if (!pris.has(code)) return code;
  }
  for (let i = 2; ; i++) if (!pris.has(`${base}${i}`)) return `${base}${i}`;
}

interface Categories {
  parNom: Map<string, string>;
  codes: Set<string>;
  creees: string[];
}

type Resultat = CompteRenduImport["lignes"][number];

export async function importerProduits(
  db: Db,
  user: Utilisateur,
  boutiqueId: string,
  lignes: LigneImportProduit[],
  simulation: boolean
): Promise<CompteRenduImport> {
  exigerAccesBoutique(user, boutiqueId, ["produits:gerer"]);
  // Comme dans les écrans : le coût n'est saisi qu'avec prix:gerer, et le prix
  // d'un produit déjà vendu ici ne change qu'avec prix:gerer.
  const gerePrix = aPermission(user, "prix:gerer");

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const { rows: cats } = await client.query(`SELECT id, nom, code FROM categories`);
    const categories: Categories = {
      parNom: new Map(cats.map((c) => [cle(c.nom), c.id])),
      codes: new Set(cats.flatMap((c) => (c.code ? [c.code] : []))),
      creees: [],
    };
    const codesVus = new Map<string, number>();
    const resultats: Resultat[] = [];

    for (const ligne of lignes) {
      const resultat: Resultat = {
        ligne: ligne.ligne,
        nom: (ligne.nom ?? "").trim(),
        code: (ligne.code ?? "").trim().toUpperCase() || null,
        action: "erreur",
        changements: [],
        avertissements: [],
        erreur: null,
      };
      const creeesAvant = categories.creees.length;
      await client.query("SAVEPOINT ligne_import");
      try {
        await importerLigne(client, user, boutiqueId, ligne, resultat, categories, codesVus, gerePrix);
        await client.query("RELEASE SAVEPOINT ligne_import");
      } catch (erreur) {
        if (!(erreur instanceof ErreurMetier)) throw erreur;
        await client.query("ROLLBACK TO SAVEPOINT ligne_import");
        // Les catégories créées pour cette ligne ont été annulées avec elle.
        for (const nom of categories.creees.splice(creeesAvant)) {
          categories.parNom.delete(cle(nom));
        }
        Object.assign(resultat, { action: "erreur", changements: [], avertissements: [], erreur: erreur.message });
      }
      resultats.push(resultat);
    }

    const resume: Record<ActionImport, number> = { creation: 0, mise_a_jour: 0, inchange: 0, erreur: 0 };
    for (const r of resultats) resume[r.action]++;
    const compteRendu: CompteRenduImport = {
      simulation,
      resume,
      categories_creees: [...categories.creees],
      lignes: resultats,
    };

    if (simulation) {
      await client.query("ROLLBACK");
    } else {
      await client.query(
        `INSERT INTO journal_audit (auteur_id, boutique_id, action, entite, valeur_apres)
         VALUES ($1, $2, 'import', 'produits', $3)`,
        [user.id, boutiqueId, JSON.stringify({ resume, categories_creees: categories.creees })]
      );
      await client.query("COMMIT");
    }
    return compteRendu;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function importerLigne(
  client: Requeteur,
  user: Utilisateur,
  boutiqueId: string,
  ligne: LigneImportProduit,
  resultat: Resultat,
  categories: Categories,
  codesVus: Map<string, number>,
  gerePrix: boolean
) {
  // 1. Vérifications, avant toute écriture.
  if (!resultat.nom) throw new ErreurMetier("Nom manquant");
  const code = resultat.code;
  if (code) {
    if (!CODE_VALIDE.test(code)) throw new ErreurMetier("Code invalide (lettres, chiffres, tirets, 2 à 20 caractères)");
    const deja = codesVus.get(code);
    if (deja !== undefined) throw new ErreurMetier(`Code ${code} déjà présent ligne ${deja}`);
    codesVus.set(code, ligne.ligne);
  }
  const prix = lireMontantImport(ligne.prix_vente, "Prix de vente");
  const cout = lireMontantImport(ligne.cout_revient, "Coût");
  // Odoo exporte la catégorie avec son chemin (« All / Saleable / Riz ») : on garde le dernier niveau.
  const nomCategorie = (ligne.categorie ?? "").split("/").pop()!.trim();
  if (nomCategorie.length > 100) throw new ErreurMetier("Nom de catégorie trop long (100 caractères au plus)");

  if (cout && !gerePrix) resultat.avertissements.push("Coût ignoré : il faut la permission de gérer les prix");
  const coutRetenu = gerePrix && cout ? cout : null;

  // 2. Catégorie, créée si absente.
  let categorieId: string | null = null;
  if (nomCategorie) {
    categorieId = categories.parNom.get(cle(nomCategorie)) ?? null;
    if (!categorieId) {
      const codeCat = codeCategorie(nomCategorie, categories.codes);
      const { rows } = await client.query(`INSERT INTO categories (nom, code) VALUES ($1, $2) RETURNING id`, [nomCategorie, codeCat]);
      categorieId = rows[0].id as string;
      categories.parNom.set(cle(nomCategorie), categorieId);
      categories.codes.add(codeCat);
      categories.creees.push(nomCategorie);
    }
  }

  // 3. Produit existant : par code, sinon par référence ; sans code, par son
  //    nom, pour qu'un second import ne le crée pas une seconde fois.
  let existant: { id: string; nom: string; categorie_id: string | null; code: string | null } | undefined;
  if (code) {
    const { rows } = await client.query(
      `SELECT id, nom, categorie_id, code FROM produits
       WHERE code = $1 OR upper(reference) = $1
       ORDER BY (code = $1) DESC LIMIT 1`,
      [code]
    );
    existant = rows[0];
  } else {
    const { rows } = await client.query(
      `SELECT id, nom, categorie_id, code FROM produits WHERE lower(nom) = lower($1) LIMIT 2`,
      [resultat.nom]
    );
    if (rows.length > 1) throw new ErreurMetier("Plusieurs produits portent ce nom : indiquez leur code");
    existant = rows[0];
  }

  if (!existant) {
    const codeProduit = code ?? (await genererCodeProduit(client, categorieId));
    const { rows } = await client.query(
      `INSERT INTO produits (reference, nom, categorie_id, code) VALUES ($1, $2, $3, $4) RETURNING id`,
      [codeProduit, resultat.nom, categorieId, codeProduit]
    );
    await ajouterABoutique(client, rows[0].id, boutiqueId, prix ?? 0, coutRetenu);
    resultat.code = codeProduit;
    resultat.action = "creation";
    if (!prix) resultat.avertissements.push("Prix de vente à 0 : à compléter");
    return;
  }

  resultat.code = existant.code ?? code;
  if (!code && existant.code) {
    const deja = codesVus.get(existant.code);
    if (deja !== undefined) throw new ErreurMetier(`Produit ${existant.code} déjà présent ligne ${deja}`);
    codesVus.set(existant.code, ligne.ligne);
  }

  // Informations du produit, communes à toutes les boutiques. Catégorie vide
  // dans le fichier : celle du produit est gardée.
  const apres = { nom: resultat.nom, categorie_id: categorieId ?? existant.categorie_id };
  if (apres.nom !== existant.nom) resultat.changements.push("nom");
  if (apres.categorie_id !== existant.categorie_id) resultat.changements.push("catégorie");
  if (resultat.changements.length > 0) {
    await client.query(`UPDATE produits SET nom = $2, categorie_id = $3, updated_at = NOW() WHERE id = $1`, [
      existant.id,
      apres.nom,
      apres.categorie_id,
    ]);
    await client.query(
      `INSERT INTO journal_audit (auteur_id, boutique_id, action, entite, entite_id, valeur_avant, valeur_apres)
       VALUES ($1, $2, 'modification', 'produit', $3, $4, $5)`,
      [
        user.id,
        boutiqueId,
        existant.id,
        JSON.stringify({ nom: existant.nom, categorie_id: existant.categorie_id }),
        JSON.stringify(apres),
      ]
    );
  }

  // Prix dans cette boutique.
  const { rows: prixRows } = await client.query(
    `SELECT prix_vente, cout_revient FROM prix_boutique WHERE produit_id = $1 AND boutique_id = $2`,
    [existant.id, boutiqueId]
  );
  const actuel = prixRows[0];
  if (!actuel) {
    await ajouterABoutique(client, existant.id, boutiqueId, prix ?? 0, coutRetenu);
    resultat.changements.push("ajouté à la boutique");
    if (!prix) resultat.avertissements.push("Prix de vente à 0 : à compléter");
  } else {
    const prixChange = prix !== null && prix > 0 && prix !== Number(actuel.prix_vente);
    const coutChange = coutRetenu !== null && coutRetenu !== (actuel.cout_revient == null ? null : Number(actuel.cout_revient));
    if (prixChange && !gerePrix) {
      resultat.avertissements.push("Prix de vente non modifié : il faut la permission de gérer les prix");
    } else if (prixChange) {
      await client.query(`UPDATE prix_boutique SET prix_vente = $3, updated_at = NOW() WHERE produit_id = $1 AND boutique_id = $2`, [
        existant.id,
        boutiqueId,
        prix,
      ]);
      resultat.changements.push("prix de vente");
    }
    if (coutChange) {
      // Un coût saisi d'un seul montant remplace le détail (prix d'achat et
      // frais), comme dans l'écran Prix.
      await client.query(
        `UPDATE prix_boutique SET cout_revient = $3, prix_achat = NULL, updated_at = NOW() WHERE produit_id = $1 AND boutique_id = $2`,
        [existant.id, boutiqueId, coutRetenu]
      );
      await client.query(`DELETE FROM frais_prix WHERE produit_id = $1 AND boutique_id = $2`, [existant.id, boutiqueId]);
      resultat.changements.push("coût de revient");
    }
  }

  resultat.action = resultat.changements.length > 0 ? "mise_a_jour" : "inchange";
}

/** Prix du produit dans la boutique et ligne de stock vide, au seuil d'alerte par défaut. */
async function ajouterABoutique(client: Requeteur, produitId: string, boutiqueId: string, prix: number, cout: number | null) {
  await client.query(
    `INSERT INTO prix_boutique (produit_id, boutique_id, prix_vente, cout_revient, actif)
     VALUES ($1, $2, $3, $4, true)`,
    [produitId, boutiqueId, prix, cout]
  );
  await client.query(
    `INSERT INTO stocks (produit_id, boutique_id, quantite, quantite_reservee, seuil_alerte)
     VALUES ($1, $2, 0, 0, COALESCE((SELECT valeur::integer FROM parametres WHERE cle = 'seuil_alerte_defaut'), 10))
     ON CONFLICT (produit_id, boutique_id) DO NOTHING`,
    [produitId, boutiqueId]
  );
}
