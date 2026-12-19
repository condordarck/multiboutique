import { z } from "zod";

// Schémas des corps de requête de l'API, alignés sur les types *FormData. Les
// règles métier (stock, plafond, promo…) restent dans packages/metier : ces
// schémas ne garantissent que la forme.

// z.guid() et non z.uuid() : les identifiants du seed (1111…) ne respectent pas
// les bits de version RFC 9562 que z.uuid() exige.
export const identifiant = z.guid();

export const modePaiement = z.enum(["especes", "mobile_money", "carte", "autre"]);

const quantite = z.number().int().positive();
const montant = z.number().nonnegative();

export const schemaVente = z.object({
  mode_paiement: modePaiement,
  code_promo: z.string().optional(),
  client_id: identifiant.optional(),
  montant_paye: montant.optional(),
  lignes: z
    .array(z.object({ produit_id: identifiant, quantite, prix_unitaire: montant }))
    .min(1, "La vente doit contenir au moins un article"),
});

export const schemaReservation = z.object({
  client_nom: z.string().trim().min(1, "Nom requis"),
  client_telephone: z.string().trim().min(1, "Téléphone requis"),
  client_email: z.string().optional(),
  boutique_id: identifiant,
  date_retrait_prevue: z.string().optional(),
  lignes: z
    .array(z.object({ produit_id: identifiant, quantite }))
    .min(1, "La réservation doit contenir au moins un article"),
});

export const schemaMotif = z.object({ motif: z.string() });

export const schemaEncaissement = z.object({ mode_paiement: modePaiement });

// Produits, stock, prix. Les quantités et prix sont contrôlés par les services
// (messages métier) : le schéma n'exige ici que des nombres.
export const schemaProduit = z.object({
  reference: z.string().trim().min(1, "Référence requise"),
  nom: z.string().trim().min(1, "Nom requis"),
  description: z.string().optional(),
  // Chaîne libre : les formulaires envoient "" pour « sans catégorie ».
  categorie_id: z.string().optional(),
  image_url: z.string().optional(),
  code: z.string().optional(),
});

// Détail du coût de revient : quand il est envoyé, le coût de revient en est
// calculé (packages/shared/src/prix.ts) et cout_revient est ignoré.
export const schemaDetailCout = z.object({
  prix_achat: z.number().nonnegative(),
  frais: z
    .array(
      z.object({
        type_frais_id: identifiant,
        mode: z.enum(["montant", "pourcentage"]),
        valeur: z.number().nonnegative(),
      })
    )
    .default([]),
});

export type DetailCout = z.input<typeof schemaDetailCout>;

export const schemaCreationProduit = z.object({
  produit: schemaProduit,
  prix_vente: z.number(),
  cout_revient: z.number().optional(),
  detail_cout: schemaDetailCout.optional(),
});

// Modification des informations d'un produit (commun à toutes les boutiques).
// Tous les champs sont envoyés : un champ oublié ne doit pas en effacer la
// valeur. Chaîne vide = champ effacé ; code absent ou vide = code inchangé.
export const schemaModificationProduit = z.object({
  nom: z.string().trim().min(1, "Nom requis"),
  description: z.string(),
  categorie_id: z.string(),
  image_url: z.string(),
  code: z.string().optional(),
});

// Import de produits depuis un fichier Excel, lu par le backoffice. Les cellules
// arrivent telles quelles (nombre ou texte) : le service les lit et signale
// ligne par ligne ce qui est illisible, au lieu de refuser tout le fichier.
export const LIGNES_IMPORT_MAX = 2000;

const celluleImport = z.union([z.number(), z.string().max(50)]).nullable().optional();

export const schemaImportProduits = z.object({
  /** true : tout est vérifié et compté, rien n'est enregistré. */
  simulation: z.boolean(),
  lignes: z
    .array(
      z.object({
        /** Numéro de ligne dans le fichier, repris dans le compte rendu. */
        ligne: z.number().int().positive(),
        nom: z.string().max(200).default(""),
        code: z.string().max(50).default(""),
        categorie: z.string().max(200).default(""),
        prix_vente: celluleImport,
        cout_revient: celluleImport,
      })
    )
    .min(1, "Le fichier ne contient aucun produit")
    .max(LIGNES_IMPORT_MAX, `Au plus ${LIGNES_IMPORT_MAX} produits par import`),
});

export type LigneImportProduit = z.input<typeof schemaImportProduits>["lignes"][number];

export const schemaMouvementStock = z.object({
  quantite: z.number().int(),
  motif: z.string().default(""),
});

export const schemaTransfert = z.object({
  boutique_destination_id: identifiant,
  produit_id: identifiant,
  quantite: z.number().int(),
  motif: z.string().default(""),
});

export const schemaPrix = z.object({
  prix_vente: z.number(),
  cout_revient: z.number().optional(),
  detail_cout: schemaDetailCout.optional(),
});

export const schemaPrixReference = z.object({
  produit_id: identifiant,
  prix_vente: z.number(),
  cout_revient: z.number().nullable().optional(),
  actif: z.boolean().optional(),
});

export const schemaApplicationPrixConseilles = z.object({
  produit_ids: z.array(identifiant).optional(),
});

// Clients, crédit, codes promo.
export const schemaClient = z.object({
  nom: z.string(),
  telephone: z.string().optional(),
  email: z.string().optional(),
  adresse: z.string().optional(),
  type_client: z.enum(["grossiste", "detaillant"]),
  plafond_credit: z.number().optional(),
  est_vip: z.boolean().optional(),
});

export const schemaReglement = z.object({ montant: z.number() });

export const schemaCodePromo = z.object({
  code: z.string(),
  description: z.string().optional(),
  type_reduction: z.enum(["pourcentage", "montant"]),
  valeur_reduction: z.number(),
  max_utilisations: z.number().int().nullable().optional(),
  date_debut: z.string().nullable().optional(),
  date_fin: z.string().nullable().optional(),
});

// Commandes grossistes. Le service contrôle le client, les quantités et les prix.
export const schemaCommande = z.object({
  client_id: z.string(),
  terme_paiement: z.enum(["comptant", "credit"]),
  code_promo: z.string().optional(),
  note: z.string().optional(),
  lignes: z.array(z.object({ produit_id: identifiant, quantite: z.number(), prix_unitaire: z.number() })),
});

// Modification d'une commande avant livraison : le client et le code promo
// restent ceux de la création ; note vide = note effacée.
export const schemaModificationCommande = z.object({
  terme_paiement: z.enum(["comptant", "credit"]),
  note: z.string().default(""),
  lignes: z.array(z.object({ produit_id: identifiant, quantite: z.number(), prix_unitaire: z.number() })),
});

// Fournisseurs et commandes d'achat.
export const schemaFournisseur = z.object({
  nom: z.string(),
  telephone: z.string().optional(),
  email: z.string().optional(),
  adresse: z.string().optional(),
});

export const schemaCommandeFournisseur = z.object({
  fournisseur_id: z.string(),
  note: z.string().optional(),
  lignes: z.array(z.object({ produit_id: identifiant, quantite: z.number(), prix_unitaire: z.number() })),
});

// Modification d'une commande d'achat tant que rien n'est reçu : le fournisseur reste le même.
export const schemaModificationCommandeFournisseur = z.object({
  note: z.string().default(""),
  lignes: z.array(z.object({ produit_id: identifiant, quantite: z.number(), prix_unitaire: z.number() })),
});

export const schemaReception = z.object({
  receptions: z.array(z.object({ ligne_id: identifiant, quantite_recue: z.number() })),
});

// Administration.
export const role = z.enum([
  "administrateur",
  "proprietaire",
  "directeur_groupe",
  "directeur_region",
  "gerant",
  "gerant_stock",
  "comptable",
  "vendeur",
  "client",
]);

export const schemaNouvelUtilisateur = z.object({
  nom_complet: z.string(),
  email: z.string(),
  password: z.string(),
  role,
  boutique_ids: z.array(identifiant),
  region_id: z.string().nullable().optional(),
  groupe_id: z.string().nullable().optional(),
  telephone: z.string().optional(),
});

export const schemaMotDePasse = z.object({ mot_de_passe: z.string() });

export const schemaBoutique = z.object({
  nom: z.string(),
  adresse: z.string().optional(),
  telephone: z.string().optional(),
  email: z.string().optional(),
  region_id: z.string().nullable().optional(),
  statut: z.enum(["active", "inactive"]),
});

export const schemaParametres = z.object({
  parametres: z.array(z.object({ cle: z.string().min(1), valeur: z.string() })),
});

export const schemaGroupe = z.object({
  nom: z.string(),
  adresse: z.string().optional(),
  telephone: z.string().optional(),
  email: z.string().optional(),
});

export const schemaRegion = z.object({ nom: z.string(), groupe_id: z.string() });

export const schemaCategorie = z.object({ nom: z.string(), description: z.string().optional() });

export const schemaTypeFrais = z.object({ libelle: z.string(), actif: z.boolean().default(true) });

export const schemaActivationPermission = z.object({ active: z.boolean() });
