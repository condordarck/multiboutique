import type { Rapport } from "./reponses";

/** Modes de paiement, tels qu'affichés au personnel. */
export const LIBELLES_PAIEMENT: Record<string, string> = {
  especes: "Espèces",
  mobile_money: "Mobile Money",
  carte: "Carte",
};

export const libellePaiement = (mode: string) => LIBELLES_PAIEMENT[mode] ?? (mode === "autre" ? "Autre" : mode);

/**
 * Titre d'un rapport, à l'écran comme dans les exports. `debut` et `dernier`
 * (dernier jour inclus) au format JJ/MM/AAAA.
 */
export function titreRapport(periode: Rapport["periode"], debut: string, dernier: string): string {
  switch (periode) {
    case "jour":
      return `Rapport journalier — ${debut}`;
    case "semaine":
      return `Rapport hebdomadaire — ${debut} au ${dernier}`;
    case "mois":
      return `Rapport mensuel — ${debut} au ${dernier}`;
    case "annee":
      return `Rapport annuel — ${debut.slice(-4)}`;
    default:
      return `Rapport personnalisé — ${debut} au ${dernier}`;
  }
}
