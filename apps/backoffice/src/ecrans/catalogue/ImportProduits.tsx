import type { ActionImport, CompteRenduImport, LigneImportProduit } from "@multiboutique/shared";
import { Badge, Bouton, CaseACocher, ListeAdaptative, Panneau, type TonBadge } from "@multiboutique/ui";
import { Formulaire, formatNombre, useEcriture } from "@multiboutique/front";
import { useRef, useState } from "react";
import { importerProduits } from "../../api/catalogue";
import { lireFichierImport } from "./lireImport";

const ACTIONS: Record<ActionImport, { libelle: string; ton: TonBadge }> = {
  creation: { libelle: "Nouveau", ton: "succes" },
  mise_a_jour: { libelle: "Mis à jour", ton: "info" },
  inchange: { libelle: "Inchangé", ton: "neutre" },
  erreur: { libelle: "Erreur", ton: "danger" },
};

type Ligne = CompteRenduImport["lignes"][number];

/**
 * Import d'un fichier Excel de produits dans la boutique : le fichier est lu
 * ici, l'API l'analyse d'abord (simulation, rien n'est enregistré), puis
 * l'utilisateur confirme et le même traitement est enregistré.
 */
export function ImportProduits({ boutiqueId, onFermer }: { boutiqueId: string; onFermer: () => void }) {
  const fichierRef = useRef<HTMLInputElement>(null);
  const [fichier, setFichier] = useState<{ nom: string; feuille: string; lignes: LigneImportProduit[] } | null>(null);
  const [compteRendu, setCompteRendu] = useState<CompteRenduImport | null>(null);
  const [erreurLecture, setErreurLecture] = useState<string | null>(null);
  const [lecture, setLecture] = useState(false);
  const [aVerifierSeulement, setAVerifierSeulement] = useState(false);

  const analyse = useEcriture({
    appel: (lignes: LigneImportProduit[]) => importerProduits({ boutiqueId, simulation: true, lignes }),
    invalide: [],
  });
  const enregistrement = useEcriture({
    appel: (lignes: LigneImportProduit[]) => importerProduits({ boutiqueId, simulation: false, lignes }),
    invalide: [["boutiques", boutiqueId], ["categories"]],
    succes: "Import terminé",
  });

  async function choisir(choisi: File | undefined) {
    if (!choisi) return;
    setErreurLecture(null);
    setCompteRendu(null);
    setFichier(null);
    analyse.reinitialiser();
    enregistrement.reinitialiser();
    setLecture(true);
    try {
      const lu = await lireFichierImport(choisi);
      if ("erreur" in lu) return setErreurLecture(lu.erreur);
      setFichier({ nom: choisi.name, ...lu });
      const resultat = await analyse.envoyer(lu.lignes);
      if (resultat) setCompteRendu(resultat);
    } finally {
      setLecture(false);
      if (fichierRef.current) fichierRef.current.value = "";
    }
  }

  async function confirmer() {
    if (!fichier) return;
    const resultat = await enregistrement.envoyer(fichier.lignes);
    if (resultat) setCompteRendu(resultat);
  }

  const termine = compteRendu?.simulation === false;
  const aImporter = compteRendu ? compteRendu.lignes.length - compteRendu.resume.erreur : 0;
  const aVerifier = (l: Ligne) => l.action === "erreur" || l.avertissements.length > 0;
  const lignes = compteRendu ? (aVerifierSeulement ? compteRendu.lignes.filter(aVerifier) : compteRendu.lignes) : [];

  return (
    <Panneau ouvert titre="Importer des produits" onFermer={onFermer}>
      <div className="flex flex-col gap-5">
        {!termine && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="fichier-import" className="text-libelle font-semibold">
              Fichier Excel (.xlsx)
            </label>
            <input
              id="fichier-import"
              ref={fichierRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={lecture || enregistrement.enCours}
              onChange={(e) => void choisir(e.target.files?.[0])}
              aria-describedby="aide-import"
              className="min-w-0 text-libelle file:mr-3 file:min-h-11 file:rounded-bouton file:border-0 file:bg-primaire-fond file:px-4 file:font-semibold file:text-primaire"
            />
            <p id="aide-import" className="text-mention text-texte-discret">
              Première ligne : les titres des colonnes. Colonnes lues : <strong>Name</strong> (nom), <strong>code</strong>,{" "}
              <strong>catégorie</strong>, <strong>List price</strong> (prix de vente) et <strong>Cout</strong> (coût de revient),
              comme l'export Odoo des produits. Un produit dont le code existe est mis à jour, sans toucher au stock ; une
              catégorie inconnue est créée ; un prix vide ou à 0 ne remplace pas un prix déjà saisi.
            </p>
          </div>
        )}

        {lecture && <p role="status">Analyse du fichier…</p>}
        {(erreurLecture ?? analyse.erreur) && (
          <p role="alert" className="m-0 rounded-bouton bg-danger-fond px-4 py-3 font-semibold text-danger">
            {erreurLecture ?? analyse.erreur}
          </p>
        )}

        {compteRendu && fichier && (
          <>
            <section aria-labelledby="titre-compte-rendu" className="flex flex-col gap-3">
              <h3 id="titre-compte-rendu" className="font-semibold">
                {termine ? "Import enregistré" : `Analyse de « ${fichier.nom} » (feuille ${fichier.feuille})`}
              </h3>
              <ul className="flex flex-wrap gap-2" aria-label="Résumé">
                {(Object.keys(ACTIONS) as ActionImport[]).map((a) => (
                  <li key={a}>
                    <Badge ton={ACTIONS[a].ton}>
                      {ACTIONS[a].libelle} : {formatNombre(compteRendu.resume[a])}
                    </Badge>
                  </li>
                ))}
              </ul>
              {compteRendu.categories_creees.length > 0 && (
                <p className="text-libelle">
                  {termine ? "Catégories créées" : "Catégories à créer"} ({compteRendu.categories_creees.length}) :{" "}
                  {compteRendu.categories_creees.join(", ")}
                </p>
              )}
              <CaseACocher
                libelle="Seulement les lignes en erreur ou à vérifier"
                checked={aVerifierSeulement}
                onChange={(e) => setAVerifierSeulement(e.target.checked)}
              />
              <ListeAdaptative
                legende="Lignes du fichier"
                lignes={lignes}
                cleLigne={(l) => String(l.ligne)}
                vide="Aucune ligne à vérifier"
                colonnes={[
                  { cle: "ligne", libelle: "Ligne", rendu: (l) => l.ligne },
                  { cle: "produit", libelle: "Produit", principale: true, rendu: (l) => l.nom || "—" },
                  { cle: "code", libelle: "Code", rendu: (l) => l.code ?? "—" },
                  { cle: "action", libelle: "Sort", rendu: (l) => <Badge ton={ACTIONS[l.action].ton}>{ACTIONS[l.action].libelle}</Badge> },
                  {
                    cle: "detail",
                    libelle: "Détail",
                    rendu: (l) =>
                      [l.erreur, l.changements.length ? `Modifié : ${l.changements.join(", ")}` : null, ...l.avertissements]
                        .filter(Boolean)
                        .join(" · ") || "—",
                  },
                ]}
              />
            </section>

            {termine ? (
              <Bouton onClick={onFermer} className="self-end">
                Fermer
              </Bouton>
            ) : (
              <Formulaire
                libelleEnvoyer={aImporter > 0 ? `Importer ${formatNombre(aImporter)} produit${aImporter > 1 ? "s" : ""}` : "Rien à importer"}
                onEnvoyer={() => void confirmer()}
                erreur={enregistrement.erreur}
                enCours={enregistrement.enCours}
                desactivee={enregistrement.desactivee || aImporter === 0}
                actions={
                  <Bouton variante="discret" onClick={onFermer}>
                    Annuler
                  </Bouton>
                }
              >
                <p className="text-libelle">
                  Les lignes en erreur seront écartées. Rien n'est enregistré avant la confirmation.
                </p>
              </Formulaire>
            )}
          </>
        )}
      </div>
    </Panneau>
  );
}
