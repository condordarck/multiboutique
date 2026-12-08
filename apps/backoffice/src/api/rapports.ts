import type { Rapport } from "@multiboutique/shared";
import { useQuery } from "@tanstack/react-query";
import { appeler, telechargerFichier } from "@multiboutique/front";
import { cle } from "./tableaux";

export interface ParametresRapport {
  periode: string;
  debut?: string;
  fin?: string;
  vendeur?: string;
  produit?: string;
}

const enChaine = (p: ParametresRapport) => new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();

export const useRapport = (boutiqueId: string, p: ParametresRapport) => {
  const chaine = enChaine(p);
  return useQuery({
    queryKey: [...cle.boutique(boutiqueId), "rapports", chaine],
    queryFn: () => appeler<Rapport>("GET", `/boutiques/${boutiqueId}/rapports?${chaine}`),
    // Garde les choix de vendeurs et de produits affichés pendant le changement de filtre.
    placeholderData: (precedent) => precedent,
  });
};

/** Le rapport, en fichier généré par l'API : PDF ou classeur Excel. */
export const exporterRapport = (boutiqueId: string, p: ParametresRapport, format: "pdf" | "xlsx") =>
  telechargerFichier(`/boutiques/${boutiqueId}/rapports/export?${enChaine({ ...p, format } as ParametresRapport)}`, `rapport.${format}`);
