import { libellePaiement, titreRapport, type Rapport as RapportComplet } from "@multiboutique/shared";
import { autoTable } from "jspdf-autotable";
import { jsPDF } from "jspdf";
import writeXlsxFile from "write-excel-file/node";

/** Les bornes viennent du contexte, déjà mises en forme. */
type Rapport = Omit<RapportComplet, "debut" | "fin">;

// Rapport de période en fichier : PDF A4 à imprimer ou à envoyer, classeur
// Excel à retravailler. Même contenu que l'écran, avec la liste complète des
// produits vendus.

/** Ce que l'export ajoute au rapport ; dates dans le fuseau de la base, comme les bornes. */
export interface ContexteRapport {
  boutique: string;
  monnaie: string;
  /** JJ/MM/AAAA, premier et dernier jour inclus. */
  debut: string;
  dernier: string;
  /** AAAA-MM-JJ, pour le nom du fichier. */
  debut_iso: string;
  genere_le: string;
}

/** rapport-boutique-centre-mois-2026-12-01 : ASCII seul, sûr dans un en-tête HTTP. */
export function nomFichierRapport(contexte: ContexteRapport, periode: Rapport["periode"]): string {
  const slug = contexte.boutique
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `rapport-${slug || "boutique"}-${periode}-${contexte.debut_iso}`;
}

const nombre = (v: number | string) => Number(v).toLocaleString("fr-FR");
const montant = (v: number | string, monnaie: string) => `${nombre(v)} ${monnaie}`;
const part = (v: number | string, total: number) => (total > 0 ? Number(v) / total : 0);
const pourcentage = (p: number) => `${(p * 100).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const jourFr = (iso: string) => iso.split("-").reverse().join("/");

type Indicateur = { libelle: string; valeur: number; montant: boolean };

/** Lignes de synthèse, communes aux deux formats. */
function synthese(r: Rapport): Indicateur[] {
  const lignes: Indicateur[] = [
    { libelle: "Ventes validées", valeur: Number(r.totaux.nb_ventes), montant: false },
    { libelle: "Chiffre d'affaires", valeur: Number(r.totaux.ca), montant: true },
    { libelle: "Panier moyen", valeur: Math.round(Number(r.totaux.panier_moyen)), montant: true },
  ];
  // Une remise porte sur la vente entière : sans objet pour un produit seul.
  if (!r.produit) lignes.push({ libelle: "Remises accordées", valeur: Number(r.totaux.remises), montant: true });
  lignes.push(
    { libelle: "Réservations créées", valeur: Number(r.reservations.nb), montant: false },
    { libelle: "Montant réservé", valeur: Number(r.reservations.montant), montant: true }
  );
  return lignes;
}

/** Boutique, filtres et date de génération, sous le titre. */
function entete(r: Rapport, c: ContexteRapport): string[] {
  const vendeur = r.vendeurs.find((v) => v.id === r.vendeur)?.nom;
  const produit = r.produits.find((p) => p.id === r.produit)?.nom;
  return [
    `Boutique : ${c.boutique}`,
    ...(vendeur ? [`Vendeur : ${vendeur}`] : []),
    ...(produit ? [`Produit : ${produit} (montants de ce produit seul)`] : []),
    `Généré le ${c.genere_le}`,
  ];
}

// ---- PDF ----

// Les polices standard du PDF n'ont ni espaces insécables (format français
// « 1 350 ») ni tiret long.
const pourPdf = (texte: string) => texte.replace(/[  ]/g, " ").replace(/[–—]/g, "-");

const BLEU: [number, number, number] = [43, 80, 217]; // --mb-primaire, comme l'export du stock
const MARGE = 14;

export async function rapportEnPdf(r: Rapport, c: ContexteRapport): Promise<Buffer> {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const hauteur = doc.internal.pageSize.getHeight();
  const ca = Number(r.totaux.ca) || 0;
  let y = 16;

  doc.setFontSize(15);
  doc.text(pourPdf(titreRapport(r.periode, c.debut, c.dernier)), MARGE, y);
  doc.setFontSize(9);
  for (const ligne of entete(r, c)) {
    y += 5;
    doc.text(pourPdf(ligne), MARGE, y);
  }
  y += 4;

  const derniereLigne = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  /** Titre de section ; sur une nouvelle page s'il ne reste plus la place d'un début de tableau. */
  const section = (titre: string) => {
    if (y > hauteur - 40) {
      doc.addPage();
      y = 10;
    }
    y += 8;
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(pourPdf(titre), MARGE, y);
    doc.setFont("helvetica", "normal");
    y += 2;
  };
  const tableau = (tete: string[], corps: string[][], aDroite: number[], vide: string) => {
    autoTable(doc, {
      startY: y,
      margin: { left: MARGE, right: MARGE },
      head: [tete],
      body: corps.length ? corps.map((l) => l.map(pourPdf)) : [[pourPdf(vide), ...tete.slice(1).map(() => "")]],
      styles: { fontSize: 8.5, cellPadding: 1.6 },
      headStyles: { fillColor: BLEU },
      columnStyles: Object.fromEntries(aDroite.map((i) => [i, { halign: "right" as const }])),
      // Les en-têtes des colonnes chiffrées s'alignent sur leurs nombres.
      didParseCell: (d) => {
        if (d.section === "head" && aDroite.includes(d.column.index)) d.cell.styles.halign = "right";
      },
    });
    y = derniereLigne();
  };

  section("Synthèse");
  tableau(
    ["Indicateur", "Valeur"],
    synthese(r).map((i) => [i.libelle, i.montant ? montant(i.valeur, c.monnaie) : nombre(i.valeur)]),
    [1],
    ""
  );
  if (r.vendeur) {
    y += 4;
    doc.setFontSize(8);
    doc.text(pourPdf("Les réservations ne sont rattachées à aucun vendeur : ce filtre ne s'y applique pas."), MARGE, y);
  }

  section("Ventes par jour");
  tableau(
    ["Date", "Ventes", "Chiffre d'affaires"],
    r.par_jour.map((j) => [jourFr(j.jour), nombre(j.nb), montant(j.ca, c.monnaie)]),
    [1, 2],
    "Aucune vente sur cette période"
  );

  section("Modes de paiement");
  tableau(
    ["Mode", "Ventes", "Chiffre d'affaires", "Part"],
    r.par_mode.map((m) => [libellePaiement(m.mode_paiement), nombre(m.nb), montant(m.ca, c.monnaie), pourcentage(part(m.ca, ca))]),
    [1, 2, 3],
    "Aucun paiement sur cette période"
  );

  section(`Produits vendus (${r.produits_vendus.length})`);
  tableau(
    ["Produit", "Quantité", "Chiffre d'affaires", "Part du CA"],
    r.produits_vendus.map((p) => [p.nom, nombre(p.qte), montant(p.ca, c.monnaie), pourcentage(part(p.ca, ca))]),
    [1, 2, 3],
    "Aucune vente sur cette période"
  );

  const pages = doc.getNumberOfPages();
  doc.setFontSize(8);
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.text(pourPdf(`${c.boutique} - Page ${i} / ${pages}`), doc.internal.pageSize.getWidth() - MARGE, hauteur - 8, { align: "right" });
  }
  return Buffer.from(doc.output("arraybuffer"));
}

// ---- Excel ----

const FORMAT_NOMBRE = "#,##0";
const FORMAT_MONTANT = "#,##0.00";
const FORMAT_PART = "0.0%";
const gras = (valeur: string) => ({ value: valeur, fontWeight: "bold" as const });
const nb = (valeur: number | string, format = FORMAT_NOMBRE) => ({ value: Number(valeur), type: Number, format });

/** Classeur : une feuille par tableau, nombres typés, en-têtes figés. */
export async function rapportEnExcel(r: Rapport, c: ContexteRapport): Promise<Buffer> {
  const ca = Number(r.totaux.ca) || 0;
  const enMonnaie = (titre: string) => `${titre} (${c.monnaie})`;
  const feuilles = [
    {
      sheet: "Synthèse",
      columns: [{ width: 34 }, { width: 18 }],
      data: [
        [gras(titreRapport(r.periode, c.debut, c.dernier)), null],
        ...entete(r, c).map((l) => [{ value: l }, null]),
        [null, null],
        [gras("Indicateur"), gras("Valeur")],
        ...synthese(r).map((i) => [{ value: i.montant ? enMonnaie(i.libelle) : i.libelle }, nb(i.valeur, i.montant ? FORMAT_MONTANT : FORMAT_NOMBRE)]),
      ],
    },
    {
      sheet: "Ventes par jour",
      columns: [{ width: 14 }, { width: 10 }, { width: 22 }],
      stickyRowsCount: 1,
      data: [
        [gras("Date"), gras("Ventes"), gras(enMonnaie("Chiffre d'affaires"))],
        // Date en texte JJ/MM/AAAA : pas de décalage de fuseau à l'ouverture.
        ...r.par_jour.map((j) => [{ value: jourFr(j.jour) }, nb(j.nb), nb(j.ca, FORMAT_MONTANT)]),
      ],
    },
    {
      sheet: "Modes de paiement",
      columns: [{ width: 18 }, { width: 10 }, { width: 22 }, { width: 10 }],
      stickyRowsCount: 1,
      data: [
        [gras("Mode"), gras("Ventes"), gras(enMonnaie("Chiffre d'affaires")), gras("Part")],
        ...r.par_mode.map((m) => [{ value: libellePaiement(m.mode_paiement) }, nb(m.nb), nb(m.ca, FORMAT_MONTANT), nb(part(m.ca, ca), FORMAT_PART)]),
      ],
    },
    {
      sheet: "Produits vendus",
      columns: [{ width: 40 }, { width: 12 }, { width: 22 }, { width: 12 }],
      stickyRowsCount: 1,
      data: [
        [gras("Produit"), gras("Quantité"), gras(enMonnaie("Chiffre d'affaires")), gras("Part du CA")],
        ...r.produits_vendus.map((p) => [{ value: p.nom }, nb(p.qte), nb(p.ca, FORMAT_MONTANT), nb(part(p.ca, ca), FORMAT_PART)]),
      ],
    },
  ];
  return writeXlsxFile(feuilles as Parameters<typeof writeXlsxFile>[0]).toBuffer();
}
