import { describe, expect, it } from "vitest";
import { lignesDuClasseur, lireFichierImport } from "./lireImport";

// Forme de l'export Odoo « Produit (product.template) » : id, Name, code,
// catégorie, List price, Cout, puis des feuilles de calcul (arrivages).
const ODOO = [
  ["id", "Name", "code", "catégorie", "List price", "Cout"],
  ["__export__.product_template_110_c2a2905a", "Golden Penny 1 x 15 kg", "BEU02", "Beurre", 0, 4805],
  [null, "Matanti Coquillette", null, "All / Saleable / Coquillette", "7 500", null],
  [null, null, null, null, null, null],
  ["__export__.product_template_1_x", "Tasty 600 g", "CUB04", "Cube", null, 0],
];
const ARRIVAGE = [
  [null, null, "Name", "Naira", "FCFA", "Transport", "Prix de Revient"],
  [null, null, "222 Tomate", 26000, 10660, 500, 11160],
];

describe("lecture du fichier d'import", () => {
  it("lit l'export Odoo : colonnes par leur titre, id ignoré, lignes vides sautées, numéros de ligne du fichier", () => {
    expect(lignesDuClasseur([{ sheet: "Sheet1", data: ODOO }, { sheet: "Arrivage", data: ARRIVAGE }])).toEqual({
      feuille: "Sheet1",
      lignes: [
        { ligne: 2, nom: "Golden Penny 1 x 15 kg", code: "BEU02", categorie: "Beurre", prix_vente: 0, cout_revient: 4805 },
        { ligne: 3, nom: "Matanti Coquillette", code: "", categorie: "All / Saleable / Coquillette", prix_vente: "7 500", cout_revient: null },
        { ligne: 5, nom: "Tasty 600 g", code: "CUB04", categorie: "Cube", prix_vente: null, cout_revient: 0 },
      ],
    });
  });

  it("saute une feuille sans en-tête reconnu, accepte des titres français dans un autre ordre", () => {
    const francais = [
      ["Prix de vente", "Catégorie", "Nom", "Référence", "Code"],
      [1500, "Riz", "Riz 5 kg", "R-5", "RIZ05"],
    ];
    const lu = lignesDuClasseur([{ sheet: "Arrivage", data: ARRIVAGE }, { sheet: "Produits", data: francais }]);
    expect(lu).toEqual({
      feuille: "Produits",
      // « Code » l'emporte sur « Référence ».
      lignes: [{ ligne: 2, nom: "Riz 5 kg", code: "RIZ05", categorie: "Riz", prix_vente: 1500, cout_revient: null }],
    });
  });

  it("explique un fichier sans feuille reconnue ou sans produit", () => {
    expect(lignesDuClasseur([{ sheet: "Arrivage", data: ARRIVAGE }])).toEqual({ erreur: expect.stringContaining("Aucune feuille reconnue") });
    expect(lignesDuClasseur([{ sheet: "Vide", data: [ODOO[0]!] }])).toEqual({ erreur: "La feuille « Vide » ne contient aucun produit" });
  });

  it("lit un vrai classeur .xlsx", async () => {
    const { default: writeXlsxFile } = await import("write-excel-file/browser");
    const blob = await writeXlsxFile(ODOO.slice(0, 2).map((r) => r.map((v) => (v == null ? null : { value: v }))), { sheet: "Sheet1" }).toBlob();
    const lu = await lireFichierImport(new File([blob], "produits.xlsx"));
    expect(lu).toEqual({
      feuille: "Sheet1",
      lignes: [{ ligne: 2, nom: "Golden Penny 1 x 15 kg", code: "BEU02", categorie: "Beurre", prix_vente: 0, cout_revient: 4805 }],
    });
    expect(await lireFichierImport(new File(["pas un classeur"], "x.xlsx"))).toEqual({ erreur: "Fichier illisible : choisissez un classeur Excel (.xlsx)" });
  });
});
