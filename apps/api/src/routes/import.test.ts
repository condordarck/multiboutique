import type { CompteRenduImport, LigneImportProduit } from "@multiboutique/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { creerBaseDeTest, type BaseDeTest } from "../../test/base";
import { BOUTIQUES, CONFIG_TEST, creerCompte, creerProduit, ecriture, seConnecter, stock } from "../../test/fixtures";
import { construireApp } from "../app";

let base: BaseDeTest;
let app: FastifyInstance;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  base = await creerBaseDeTest();
  app = await construireApp({ pool: base.pool, config: CONFIG_TEST });
  // Un rôle qui gère les produits sans gérer les prix.
  await base.pool.query(`INSERT INTO roles_permissions (role, permission) VALUES ('comptable', 'produits:gerer')`);
  const comptes = {
    gerant: await creerCompte(base.pool, "gerant", { boutique_ids: [BOUTIQUES.b1] }),
    gerantB2: await creerCompte(base.pool, "gerant", { boutique_ids: [BOUTIQUES.b2] }),
    vendeur: await creerCompte(base.pool, "vendeur", { boutique_ids: [BOUTIQUES.b1] }),
    sansPrix: await creerCompte(base.pool, "comptable", { boutique_ids: [BOUTIQUES.b1] }),
  };
  for (const [nom, compte] of Object.entries(comptes)) cookies[nom] = await seConnecter(app, compte, "backoffice");
});
afterAll(async () => {
  await base.detruire();
});

const url = (b: string = BOUTIQUES.b1) => `/boutiques/${b}/produits/import`;

function importer(qui: string, lignes: LigneImportProduit[], simulation = false, boutique: string = BOUTIQUES.b1) {
  return app.inject({ method: "POST", url: url(boutique), headers: ecriture("backoffice", cookies[qui]), payload: { simulation, lignes } });
}

const lire = async (code: string) =>
  (
    await base.pool.query(
      `SELECT p.id, p.nom, p.reference, c.nom AS categorie, c.code AS categorie_code, pb.prix_vente, pb.cout_revient, s.quantite
       FROM produits p
       LEFT JOIN categories c ON c.id = p.categorie_id
       LEFT JOIN prix_boutique pb ON pb.produit_id = p.id AND pb.boutique_id = $2
       LEFT JOIN stocks s ON s.produit_id = p.id AND s.boutique_id = $2
       WHERE p.code = $1`,
      [code, BOUTIQUES.b1]
    )
  ).rows[0];

describe("POST /boutiques/:boutiqueId/produits/import", () => {
  it("crée les produits, leurs catégories, prix, coûts et stock vide", async () => {
    const r = await importer("gerant", [
      { ligne: 2, nom: "Golden Penny 1 x 15 kg", code: "beu02", categorie: "Beurre", prix_vente: 21000, cout_revient: 4805 },
      { ligne: 3, nom: "King 250 g", code: "BEU05", categorie: "beurre", prix_vente: "1 500,50", cout_revient: 0 },
      { ligne: 4, nom: "Bolero Grand", code: "BOU1", categorie: "All / Saleable / Bouillie", prix_vente: null },
    ]);
    expect(r.statusCode).toBe(200);
    const compte = r.json<CompteRenduImport>();
    expect(compte.simulation).toBe(false);
    expect(compte.resume).toEqual({ creation: 3, mise_a_jour: 0, inchange: 0, erreur: 0 });
    expect(compte.categories_creees).toEqual(["Beurre", "Bouillie"]);
    expect(compte.lignes[2]!.avertissements).toEqual(["Prix de vente à 0 : à compléter"]);

    const p = await lire("BEU02");
    expect([p.nom, p.reference, p.categorie, p.categorie_code]).toEqual(["Golden Penny 1 x 15 kg", "BEU02", "Beurre", "BEU"]);
    expect([Number(p.prix_vente), Number(p.cout_revient), p.quantite]).toEqual([21000, 4805, 0]);
    const king = await lire("BEU05");
    expect([Number(king.prix_vente), king.cout_revient, king.categorie]).toEqual([1500.5, null, "Beurre"]);
    expect((await lire("BOU1")).categorie_code).toBe("BOU");
  });

  it("met à jour un produit existant sans toucher au stock, et garde le prix si le fichier dit 0", async () => {
    const r = await importer("gerant", [
      { ligne: 2, nom: "Golden Penny 15 kg", code: "BEU02", categorie: "Beurre", prix_vente: 0, cout_revient: 5000 },
      { ligne: 3, nom: "King 250 g", code: "BEU05", categorie: "Beurre", prix_vente: 1500.5 },
    ]);
    const compte = r.json<CompteRenduImport>();
    expect(compte.resume).toEqual({ creation: 0, mise_a_jour: 1, inchange: 1, erreur: 0 });
    expect(compte.lignes[0]!.changements).toEqual(["nom", "coût de revient"]);
    const p = await lire("BEU02");
    expect([p.nom, Number(p.prix_vente), Number(p.cout_revient)]).toEqual(["Golden Penny 15 kg", 21000, 5000]);
    const { rows: audit } = await base.pool.query(`SELECT 1 FROM journal_audit WHERE entite_id = $1 AND action = 'modification'`, [p.id]);
    expect(audit).toHaveLength(1);
  });

  it("reconnaît un produit par sa référence et l'ajoute à la boutique sans prix encore", async () => {
    const id = await creerProduit(base.pool, BOUTIQUES.b2, { stock: 7 });
    const { rows } = await base.pool.query(`UPDATE produits SET code = 'SEL-0001' WHERE id = $1 RETURNING reference`, [id]);
    const r = await importer("gerant", [{ ligne: 2, nom: "Sel fin", code: rows[0].reference, prix_vente: 300 }]);
    const ligne = r.json<CompteRenduImport>().lignes[0]!;
    expect([ligne.action, ligne.code]).toEqual(["mise_a_jour", "SEL-0001"]);
    expect(ligne.changements).toContain("ajouté à la boutique");
    expect(Number((await lire("SEL-0001")).prix_vente)).toBe(300);
    expect((await stock(base.pool, id, BOUTIQUES.b2)).quantite).toBe(7);
  });

  it("sans code, reconnaît le produit par son nom : un second import ne le duplique pas", async () => {
    const lignes = [{ ligne: 2, nom: "Tasty 600 g", categorie: "Cube", prix_vente: 250 }];
    const premier = (await importer("gerant", lignes)).json<CompteRenduImport>().lignes[0]!;
    expect([premier.action, premier.code]).toEqual(["creation", "CUB-0001"]);
    const second = (await importer("gerant", [{ ...lignes[0]!, nom: "TASTY 600 g", prix_vente: 300 }])).json<CompteRenduImport>().lignes[0]!;
    expect([second.action, second.code, second.changements]).toEqual(["mise_a_jour", "CUB-0001", ["nom", "prix de vente"]]);
    expect((await base.pool.query(`SELECT 1 FROM produits WHERE lower(nom) = 'tasty 600 g'`)).rows).toHaveLength(1);

    await creerProduit(base.pool, BOUTIQUES.b1, { nom: "Homonyme" });
    await creerProduit(base.pool, BOUTIQUES.b1, { nom: "Homonyme" });
    const ambigu = (await importer("gerant", [{ ligne: 2, nom: "Homonyme", prix_vente: 1 }])).json<CompteRenduImport>().lignes[0]!;
    expect(ambigu.erreur).toBe("Plusieurs produits portent ce nom : indiquez leur code");
  });

  it("écarte les lignes en erreur et importe les autres", async () => {
    const r = await importer("gerant", [
      { ligne: 2, nom: "", code: "X1" },
      { ligne: 3, nom: "Javel", code: "DET01", categorie: "Javel", prix_vente: "abc" },
      { ligne: 4, nom: "Omo", code: "DET02", categorie: "Détergent", prix_vente: 500 },
      { ligne: 5, nom: "Omo bis", code: "det02", prix_vente: 600 },
      { ligne: 6, nom: "Ariel", code: "a b", prix_vente: 600 },
      { ligne: 7, nom: "Matanti Coquillette", categorie: "Coquillette", prix_vente: 7500 },
    ]);
    const compte = r.json<CompteRenduImport>();
    expect(compte.lignes.map((l) => l.erreur)).toEqual([
      "Nom manquant",
      "Prix de vente illisible : « abc »",
      null,
      "Code DET02 déjà présent ligne 4",
      "Code invalide (lettres, chiffres, tirets, 2 à 20 caractères)",
      null,
    ]);
    // La catégorie de la ligne en erreur n'a pas été créée.
    expect(compte.categories_creees).toEqual(["Détergent", "Coquillette"]);
    expect((await base.pool.query(`SELECT 1 FROM categories WHERE nom = 'Javel'`)).rows).toHaveLength(0);
    // Sans code : généré d'après la catégorie, comme à la création manuelle.
    expect(compte.lignes[5]!.code).toBe("COQ-0001");
  });

  it("en simulation, annonce le même compte rendu sans rien enregistrer", async () => {
    const lignes = [{ ligne: 2, nom: "Riz 50 kg", code: "RIZ01", categorie: "Riz", prix_vente: 25000 }];
    const simulation = await importer("gerant", lignes, true);
    const compte = simulation.json<CompteRenduImport>();
    expect([compte.simulation, compte.resume.creation, compte.categories_creees]).toEqual([true, 1, ["Riz"]]);
    expect(await lire("RIZ01")).toBeUndefined();
    expect((await base.pool.query(`SELECT 1 FROM categories WHERE nom = 'Riz'`)).rows).toHaveLength(0);

    const reel = await importer("gerant", lignes);
    expect({ ...reel.json<CompteRenduImport>(), simulation: true }).toEqual(compte);
  });

  it("sans la permission de gérer les prix : coût ignoré, prix d'un produit existant inchangé", async () => {
    const r = await importer("sansPrix", [
      { ligne: 2, nom: "Riz 50 kg", code: "RIZ01", categorie: "Riz", prix_vente: 26000 },
      { ligne: 3, nom: "Riz 25 kg", code: "RIZ02", categorie: "Riz", prix_vente: 13000, cout_revient: 9000 },
    ]);
    const [existant, nouveau] = r.json<CompteRenduImport>().lignes;
    expect(existant!.avertissements).toEqual(["Prix de vente non modifié : il faut la permission de gérer les prix"]);
    expect(nouveau!.avertissements).toEqual(["Coût ignoré : il faut la permission de gérer les prix"]);
    expect(Number((await lire("RIZ01")).prix_vente)).toBe(25000);
    expect((await lire("RIZ02")).cout_revient).toBeNull();
  });

  it("refuse sans produits:gerer, hors périmètre, et un fichier vide", async () => {
    const ligne = [{ ligne: 2, nom: "X", code: "XX" }];
    expect((await importer("vendeur", ligne)).statusCode).toBe(403);
    expect((await importer("gerantB2", ligne)).statusCode).toBe(403);
    expect((await importer("gerant", [])).statusCode).toBe(400);
  });
});
