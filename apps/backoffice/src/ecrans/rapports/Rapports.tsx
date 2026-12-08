import { libellePaiement, titreRapport, type Rapport } from "@multiboutique/shared";
import { Bouton, Carte, Champ, ChoixSegmente, ListeAdaptative, EtatVide, Selecteur, TuileChiffre } from "@multiboutique/ui";
import { useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { useMonnaie } from "../../api/generales";
import { exporterRapport, useRapport } from "../../api/rapports";
import { useBoutique } from "../../api/tableaux";
import { EnTeteEcran, ErreurApi, formatMontant, formatNombre, Lecture } from "@multiboutique/front";

const PERIODES = [
  { valeur: "jour", libelle: "Journalier" },
  { valeur: "semaine", libelle: "Hebdomadaire" },
  { valeur: "mois", libelle: "Mensuel" },
  { valeur: "annee", libelle: "Annuel" },
  { valeur: "personnalisee", libelle: "Personnalisée" },
];

/** Produits affichés par défaut : les plus gros chiffres d'affaires. */
const TOP = 10;

const jj = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;

/** Titre du rapport ; la fin renvoyée par l'API est exclue. */
const titre = (r: Rapport) => titreRapport(r.periode, jj(new Date(r.debut)), jj(new Date(new Date(r.fin).getTime() - 86_400_000)));

/** Rapports de période (app/(dashboard)/dashboard/[boutiqueId]/rapports/page.tsx). */
export function Rapports() {
  const { boutiqueId = "" } = useParams();
  const monnaie = useMonnaie();
  const boutique = useBoutique(boutiqueId);
  const [parametres, setParametres] = useSearchParams();
  const periode = parametres.get("periode") ?? "mois";
  const debut = parametres.get("debut") ?? "";
  const fin = parametres.get("fin") ?? "";
  const vendeur = parametres.get("vendeur") ?? "";
  const produit = parametres.get("produit") ?? "";
  const rapport = useRapport(boutiqueId, { periode, debut, fin, vendeur, produit });
  const [saisie, setSaisie] = useState({ periode, debut, fin, vendeur, produit });
  const [tousProduits, setTousProduits] = useState(false);
  const [exportation, setExportation] = useState<{ enCours: "pdf" | "xlsx" | null; erreur: string | null }>({ enCours: null, erreur: null });
  const vendeurs = (rapport.data?.vendeurs ?? []).map((v) => ({ valeur: v.id, libelle: v.nom }));
  const produits = (rapport.data?.produits ?? []).map((p) => ({ valeur: p.id, libelle: p.nom }));

  /** Exporte le rapport affiché (celui de l'adresse), pas la saisie en cours. */
  async function exporter(format: "pdf" | "xlsx") {
    setExportation({ enCours: format, erreur: null });
    try {
      await exporterRapport(boutiqueId, { periode, debut, fin, vendeur, produit }, format);
      setExportation({ enCours: null, erreur: null });
    } catch (e) {
      setExportation({ enCours: null, erreur: e instanceof ErreurApi ? e.message : "Export impossible." });
    }
  }

  function generer(evenement: FormEvent) {
    evenement.preventDefault();
    const p = new URLSearchParams({ periode: saisie.periode });
    if (saisie.debut) p.set("debut", saisie.debut);
    if (saisie.fin) p.set("fin", saisie.fin);
    if (saisie.vendeur) p.set("vendeur", saisie.vendeur);
    if (saisie.produit) p.set("produit", saisie.produit);
    setParametres(p, { replace: true });
  }

  return (
    <div className="flex flex-col gap-6 pb-6">
      <EnTeteEcran titre={`Rapports — ${boutique.data?.nom ?? ""}`} sousTitre="Choisissez la période puis « Générer le rapport »" />
      <Carte>
        <form onSubmit={generer} className="grid grid-cols-1 gap-4 tablette:grid-cols-3 tablette:items-end">
          <Selecteur libelle="Période" options={PERIODES} value={saisie.periode} onChange={(e) => setSaisie((s) => ({ ...s, periode: e.target.value }))} />
          <Champ libelle="Du" type="date" value={saisie.debut} onChange={(e) => setSaisie((s) => ({ ...s, debut: e.target.value }))} />
          <Champ libelle="Au" type="date" value={saisie.fin} onChange={(e) => setSaisie((s) => ({ ...s, fin: e.target.value }))} />
          <Selecteur
            libelle="Vendeur"
            optionVide="Tous les vendeurs"
            options={vendeurs}
            value={saisie.vendeur}
            onChange={(e) => setSaisie((s) => ({ ...s, vendeur: e.target.value }))}
          />
          <Selecteur
            libelle="Produit"
            optionVide="Tous les produits"
            options={produits}
            value={saisie.produit}
            onChange={(e) => setSaisie((s) => ({ ...s, produit: e.target.value }))}
          />
          <div className="flex flex-wrap gap-3 tablette:col-span-3">
            <Bouton type="submit">Générer le rapport</Bouton>
            <Bouton variante="secondaire" chargement={exportation.enCours === "pdf"} disabled={!rapport.data} onClick={() => void exporter("pdf")}>
              Télécharger en PDF
            </Bouton>
            <Bouton variante="secondaire" chargement={exportation.enCours === "xlsx"} disabled={!rapport.data} onClick={() => void exporter("xlsx")}>
              Télécharger en Excel
            </Bouton>
            <Bouton variante="secondaire" onClick={() => window.print()}>
              Imprimer
            </Bouton>
          </div>
          {exportation.erreur && (
            <p role="alert" className="m-0 font-semibold text-danger tablette:col-span-3">
              {exportation.erreur}
            </p>
          )}
        </form>
        <p className="m-0 text-mention text-texte-discret">
          Astuce : la date « Du » choisit le jour, la semaine, le mois ou l'année du rapport (aujourd'hui sinon) ; pour une période précise, choisissez « Personnalisée » et renseignez « Du » / « Au ». Vendeur et produit restreignent le rapport aux ventes concernées. Les fichiers PDF et Excel reprennent le rapport généré, avec tous les produits vendus.
        </p>
      </Carte>

      <Lecture requete={rapport}>
        {(r) => {
          const ca = Number(r.totaux.ca) || 0;
          const nomVendeur = r.vendeurs.find((v) => v.id === r.vendeur)?.nom;
          const nomProduit = r.produits.find((p) => p.id === r.produit)?.nom;
          return (
            <div className="zone-impression flex flex-col gap-5">
              <div>
                <h2 className="m-0 font-titre text-panneau font-bold">{titre(r)}</h2>
                <p className="m-0 text-libelle text-texte-discret">Boutique : {boutique.data?.nom}</p>
                {nomVendeur && <p className="m-0 text-libelle text-texte-discret">Vendeur : {nomVendeur}</p>}
                {nomProduit && <p className="m-0 text-libelle text-texte-discret">Produit : {nomProduit} (montants de ce produit seul)</p>}
              </div>
              <div className="grid grid-cols-2 gap-3 tablette:gap-4 bureau:grid-cols-4">
                <TuileChiffre libelle="Ventes validées" valeur={formatNombre(r.totaux.nb_ventes)} />
                <TuileChiffre libelle="Chiffre d'affaires" valeur={formatMontant(ca, monnaie)} />
                <TuileChiffre
                  libelle="Panier moyen"
                  valeur={`${Number(r.totaux.panier_moyen).toLocaleString("fr-FR", { maximumFractionDigits: 0 })} ${monnaie}`}
                />
                {/* Une remise porte sur la vente entière : sans objet pour un produit seul. */}
                {!r.produit && <TuileChiffre libelle="Remises accordées" valeur={formatMontant(r.totaux.remises, monnaie)} />}
              </div>
              <Carte titre="Ventes par jour" niveauTitre={3}>
                <ListeAdaptative
                  legende="Ventes par jour"
                  lignes={r.par_jour}
                  cleLigne={(j) => j.jour}
                  vide={<EtatVide message="Aucune vente sur cette période" />}
                  colonnes={[
                    { cle: "date", libelle: "Date", rendu: (j) => j.jour, principale: true },
                    { cle: "ventes", libelle: "Ventes", rendu: (j) => formatNombre(j.nb), alignement: "fin" },
                    { cle: "ca", libelle: "Chiffre d'affaires", rendu: (j) => formatMontant(j.ca, monnaie), alignement: "fin" },
                  ]}
                />
              </Carte>
              <div className="grid grid-cols-1 gap-4 bureau:grid-cols-2">
                <Carte titre="Modes de paiement" niveauTitre={3}>
                  {r.par_mode.length === 0 ? (
                    <p className="m-0 text-texte-discret">Aucun paiement sur cette période</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-3 p-0">
                      {r.par_mode.map((m) => {
                        const part = ca > 0 ? (Number(m.ca) / ca) * 100 : 0;
                        const libelle = libellePaiement(m.mode_paiement);
                        return (
                          <li key={m.mode_paiement} className="flex flex-col gap-1">
                            <span className="flex justify-between gap-3 text-libelle">
                              <span className="font-semibold">{libelle}</span>
                              <span className="tabular-nums">{formatMontant(m.ca, monnaie)}</span>
                            </span>
                            <div
                              role="meter"
                              aria-label={libelle}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.round(part)}
                              aria-valuetext={`${Math.round(part)} % du chiffre d'affaires`}
                              className="h-2.5 overflow-hidden rounded-full bg-neutre-fond"
                            >
                              <div className="h-full rounded-full bg-primaire" style={{ width: `${part}%` }} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Carte>
                <Carte
                  titre={tousProduits ? "Produits vendus (CA)" : `Top ${TOP} produits (CA)`}
                  niveauTitre={3}
                  className={tousProduits ? "bureau:col-span-2" : undefined}
                  action={
                    r.produits_vendus.length > TOP && (
                      <ChoixSegmente
                        legende="Produits affichés"
                        className="print:hidden"
                        options={[
                          { valeur: "top", libelle: `Top ${TOP}` },
                          { valeur: "tous", libelle: `Tous (${r.produits_vendus.length})` },
                        ]}
                        valeur={tousProduits ? "tous" : "top"}
                        onChange={(v) => setTousProduits(v === "tous")}
                      />
                    )
                  }
                >
                  <ListeAdaptative
                    legende={tousProduits ? "Produits vendus (CA)" : `Top ${TOP} produits (CA)`}
                    lignes={tousProduits ? r.produits_vendus : r.produits_vendus.slice(0, TOP)}
                    cleLigne={(p) => p.nom}
                    vide={<EtatVide message="Aucune vente sur cette période" />}
                    colonnes={[
                      { cle: "produit", libelle: "Produit", rendu: (p) => p.nom, principale: true },
                      { cle: "qte", libelle: "Qté", rendu: (p) => formatNombre(p.qte), alignement: "fin" },
                      { cle: "ca", libelle: "CA", rendu: (p) => formatMontant(p.ca, monnaie), alignement: "fin" },
                    ]}
                  />
                </Carte>
              </div>
              <Carte titre="Réservations" niveauTitre={3}>
                <div className="grid grid-cols-2 gap-3">
                  <TuileChiffre libelle="Réservations créées" valeur={formatNombre(r.reservations.nb)} />
                  <TuileChiffre libelle="Montant réservé" valeur={formatMontant(r.reservations.montant, monnaie)} />
                </div>
                {r.vendeur && (
                  <p className="m-0 text-mention text-texte-discret">Les réservations ne sont rattachées à aucun vendeur : ce filtre ne s'y applique pas.</p>
                )}
              </Carte>
            </div>
          );
        }}
      </Lecture>
    </div>
  );
}
