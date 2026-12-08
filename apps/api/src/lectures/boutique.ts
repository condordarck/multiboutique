import { aPermission, identifiant, type Rapport } from "@multiboutique/shared";
import { ErreurMetier, type Db, type Utilisateur } from "@multiboutique/metier";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { type ContexteRapport, nomFichierRapport, rapportEnExcel, rapportEnPdf } from "../exports/rapport";
import { Fichier, parametre, route } from "../routes/registre";
import { bornesPeriode, boutiqueActive, estPeriode, exigerLecture } from "./commun";

// Lectures des pages /dashboard/[boutiqueId]/* : SQL repris de chaque page.
// Garde « boutique » : accès à la boutique ; certaines pages exigent en plus
// une permission de lecture, d'autres non (parité avec le monolithe).

const requete = <T extends Record<string, string | undefined>>(r: FastifyRequest) => r.query as T;

type ParametresRapport = { periode?: string; debut?: string; fin?: string; vendeur?: string; produit?: string };

/** Le coût de revient et son détail ne sont visibles qu'avec prix:gerer, quelle que soit la lecture. */
function masquerCout<T extends Record<string, unknown>>(u: Utilisateur, lignes: T[]) {
  if (aPermission(u, "prix:gerer")) return lignes;
  return lignes.map(({ cout_revient: _cout, prix_achat: _achat, frais: _frais, ...reste }) => reste);
}

export const lecturesBoutique: FastifyPluginAsync<{ db: Db }> = async (app, { db }) => {
  const b = (r: FastifyRequest) => parametre(r, "boutiqueId");
  // Toutes les lectures d'une boutique commencent par vérifier qu'elle est active.
  const lecture = (chemin: string, gerer: (r: FastifyRequest, u: Utilisateur) => Promise<unknown>) =>
    route(app, {
      methode: "GET",
      chemin: `/boutiques/:boutiqueId${chemin}`,
      garde: "boutique",
      gerer: async (r, u) => {
        await boutiqueActive(db, b(r));
        return gerer(r, u);
      },
    });

  // Les 12 pages relisent la boutique ; ici, une seule route.
  route(app, {
    methode: "GET",
    chemin: "/boutiques/:boutiqueId",
    garde: "boutique",
    gerer: (r) => boutiqueActive(db, b(r)),
  });

  // [boutiqueId]/page.tsx:31-58
  lecture("/resume", async (r, u) => {
    const id = b(r);
    const [resume, ventes, reservations, alertes] = await Promise.all([
      db.query(`SELECT * FROM resume_jour WHERE boutique_id = $1`, [id]),
      db.query(
        `SELECT v.*, u.nom_complet AS vendeur_nom
         FROM ventes v
         JOIN utilisateurs u ON u.id = v.vendeur_id
         WHERE v.boutique_id = $1 AND v.statut = 'validee'
         ORDER BY v.created_at DESC
         LIMIT 5`,
        [id]
      ),
      db.query(
        `SELECT * FROM reservations
         WHERE boutique_id = $1 AND statut = 'en_attente'
         ORDER BY created_at DESC
         LIMIT 5`,
        [id]
      ),
      db.query(
        `SELECT * FROM stock_disponible
         WHERE boutique_id = $1 AND statut_stock IN ('alerte', 'rupture')
         ORDER BY disponible`,
        [id]
      ),
    ]);
    return {
      resume: resume.rows[0] ?? null,
      dernieres_ventes: ventes.rows,
      reservations_en_attente: reservations.rows,
      alertes_stock: masquerCout(u, alertes.rows),
    };
  });

  // ventes/page.tsx:40
  lecture("/ventes", async (r) => {
    const limite = Math.min(Math.max(Number(requete<{ limite?: string }>(r).limite) || 50, 1), 200);
    const { rows } = await db.query(
      `SELECT v.*, u.nom_complet AS vendeur_nom
       FROM ventes v
       JOIN utilisateurs u ON u.id = v.vendeur_id
       WHERE v.boutique_id = $1
       ORDER BY v.created_at DESC
       LIMIT $2`,
      [b(r), limite]
    );
    return rows;
  });

  // Remplace ventes/page.tsx:92-112, qui filtrait en JavaScript les 50 dernières
  // ventes sur une chaîne de date qui ne correspondait jamais.
  lecture("/ventes/statistiques", async (r) => {
    const { rows } = await db.query(
      `SELECT COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now())) AS ventes_jour,
              COALESCE(SUM(montant_total) FILTER (WHERE created_at >= date_trunc('day', now())), 0) AS ca_jour,
              COUNT(*) FILTER (WHERE created_at >= date_trunc('month', now())) AS ventes_mois,
              COALESCE(SUM(montant_total) FILTER (WHERE created_at >= date_trunc('month', now())), 0) AS ca_mois
       FROM ventes
       WHERE boutique_id = $1 AND statut = 'validee'`,
      [b(r)]
    );
    return rows[0];
  });

  // ventes/[venteId]/page.tsx:41,51
  lecture("/ventes/:venteId", async (r) => {
    const venteId = parametre(r, "venteId");
    const { rows } = await db.query(
      `SELECT v.*, u.nom_complet AS vendeur_nom, cl.nom AS client_nom
       FROM ventes v
       JOIN utilisateurs u ON u.id = v.vendeur_id
       LEFT JOIN clients cl ON cl.id = v.client_id
       WHERE v.id = $1 AND v.boutique_id = $2`,
      [venteId, b(r)]
    );
    if (!rows[0]) throw new ErreurMetier("Vente introuvable", 404);
    const lignes = await db.query(
      `SELECT l.quantite, l.prix_unitaire,
              COALESCE(l.produit_nom, p.nom) AS produit_nom, p.reference AS produit_reference,
              COALESCE(l.produit_code, p.code) AS produit_code
       FROM lignes_vente l
       JOIN produits p ON p.id = l.produit_id
       WHERE l.vente_id = $1
       ORDER BY l.created_at`,
      [venteId]
    );
    return { vente: rows[0], lignes: lignes.rows };
  });

  // reservations/page.tsx:37,52 — lignes des réservations à traiter
  lecture("/reservations", async (r) => {
    const { rows: reservations } = await db.query(
      `SELECT * FROM reservations
       WHERE boutique_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [b(r)]
    );
    const aTraiter = reservations.filter((x) => x.statut === "en_attente" || x.statut === "prete").map((x) => x.id);
    const { rows: lignes } = aTraiter.length
      ? await db.query(
          `SELECT lr.reservation_id, lr.id, p.nom AS produit_nom, lr.quantite, lr.prix_unitaire
           FROM lignes_reservation lr
           JOIN produits p ON p.id = lr.produit_id
           WHERE lr.reservation_id = ANY($1::uuid[])
           ORDER BY lr.created_at`,
          [aTraiter]
        )
      : { rows: [] };
    return reservations.map((x) => ({
      ...x,
      lignes: aTraiter.includes(x.id) ? lignes.filter((l) => l.reservation_id === x.id) : [],
    }));
  });

  // stock/page.tsx:57
  lecture("/stock", async (r, u) => {
    const { rows } = await db.query(`SELECT * FROM stock_disponible WHERE boutique_id = $1 ORDER BY produit_nom`, [b(r)]);
    return masquerCout(u, rows);
  });

  // stock/page.tsx:64-108 ; une période inconnue n'impose pas de borne, comme la page.
  lecture("/mouvements-stock", async (r) => {
    const { periode, type, produit } = requete<{ periode?: string; type?: string; produit?: string }>(r);
    const conditions = ["m.boutique_id = $1"];
    const parametres: unknown[] = [b(r)];
    if (estPeriode(periode)) {
      parametres.push((await bornesPeriode(db, periode)).debut);
      conditions.push(`m.created_at >= $${parametres.length}`);
    }
    if (type) {
      parametres.push(type);
      conditions.push(`m.type = $${parametres.length}`);
    }
    if (produit && produit.trim()) {
      parametres.push(`%${produit.trim()}%`);
      conditions.push(`(p.nom ILIKE $${parametres.length} OR p.reference ILIKE $${parametres.length})`);
    }
    // Seuls des $n entrent dans le SQL ; toutes les valeurs sont liées.
    const { rows } = await db.query(
      `SELECT m.*, p.nom AS produit_nom, u.nom_complet AS auteur_nom
       FROM mouvements_stock m
       JOIN produits p ON p.id = m.produit_id
       LEFT JOIN utilisateurs u ON u.id = m.auteur_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY m.created_at DESC
       LIMIT 500`,
      parametres
    );
    return rows;
  });

  // produits/page.tsx:48 (sur-ensemble des listes de ventes, commandes et achats).
  // Le coût de revient n'est renvoyé qu'avec prix:gerer.
  lecture("/produits", async (r, u) => {
    const { rows } = await db.query(
      `SELECT pb.id, pb.produit_id, p.nom AS produit_nom, p.reference AS produit_reference,
              p.code AS produit_code, p.image_url AS produit_image,
              p.description AS produit_description, p.actif AS produit_actif,
              p.categorie_id, c.nom AS categorie_nom,
              pb.prix_vente, pb.cout_revient, pb.prix_achat,
              COALESCE((SELECT json_agg(json_build_object('type_frais_id', f.type_frais_id, 'libelle', t.libelle,
                                                          'mode', f.mode, 'valeur', f.valeur) ORDER BY t.libelle)
                        FROM frais_prix f JOIN types_frais t ON t.id = f.type_frais_id
                        WHERE f.produit_id = pb.produit_id AND f.boutique_id = pb.boutique_id), '[]') AS frais,
              s.quantite, s.quantite_reservee, s.seuil_alerte
       FROM prix_boutique pb
       JOIN produits p ON p.id = pb.produit_id
       LEFT JOIN categories c ON c.id = p.categorie_id
       LEFT JOIN stocks s ON s.produit_id = pb.produit_id AND s.boutique_id = pb.boutique_id
       WHERE pb.boutique_id = $1 AND pb.actif = true
       ORDER BY c.nom, p.nom`,
      [b(r)]
    );
    return masquerCout(u, rows);
  });

  // clients/page.tsx:30,53 ; ?actifs=1 : liste réduite de ventes:77 et commandes:57.
  lecture("/clients", async (r, u) => {
    const id = b(r);
    if (requete<{ actifs?: string }>(r).actifs === "1") {
      if (!(["clients:voir", "ventes:creer", "commandes:gerer"] as const).some((p) => aPermission(u, p))) {
        exigerLecture(u, id, "clients:voir");
      }
      const { rows } = await db.query(
        `SELECT id, nom, telephone, type_client, encours, plafond_credit, est_vip
         FROM clients
         WHERE boutique_id = $1 AND actif = true
         ORDER BY nom`,
        [id]
      );
      return rows;
    }
    exigerLecture(u, id, "clients:voir");
    const [clients, delai] = await Promise.all([
      db.query(
        `SELECT c.*,
                (SELECT MAX(created_at) FROM registre_credits rc
                 WHERE rc.client_id = c.id) AS derniere_activite
         FROM clients c
         WHERE c.boutique_id = $1
         ORDER BY c.actif DESC, c.nom`,
        [id]
      ),
      db.query(`SELECT valeur FROM parametres WHERE cle = 'relance_delai_jours'`),
    ]);
    const delaiRelance = Number(delai.rows[0]?.valeur) || 30;
    const maintenant = Date.now();
    // Relances : créance active restée inerte au-delà du délai (clients/page.tsx:60-71).
    const relances = clients.rows
      .filter((c) => Number(c.encours) > 0 && c.actif)
      .map((c) => ({
        client_id: c.id as string,
        jours: Math.max(
          0,
          Math.floor((maintenant - (c.derniere_activite ? new Date(c.derniere_activite).getTime() : maintenant)) / 86400000)
        ),
      }))
      .filter((x) => x.jours >= delaiRelance);
    return { clients: clients.rows, relances, delai_relance: delaiRelance };
  });

  // commandes/page.tsx:71
  lecture("/commandes", async (r, u) => {
    exigerLecture(u, b(r), "commandes:voir");
    const { rows } = await db.query(
      `SELECT c.*, cl.nom AS client_nom, cl.type_client AS client_type,
              cp.code AS code_promo,
              (SELECT COUNT(*)::int FROM lignes_commandes lc WHERE lc.commande_id = c.id) AS nb_lignes,
              -- Lignes des commandes encore modifiables (avant livraison), pour les rouvrir ;
              -- les lignes d'une même commande ont la même date : le nom les départage.
              CASE WHEN c.statut IN ('en_attente', 'confirmee') THEN
                COALESCE((SELECT json_agg(json_build_object('produit_id', lc.produit_id, 'produit_nom', p.nom,
                                                            'quantite', lc.quantite, 'prix_unitaire', lc.prix_unitaire)
                                          ORDER BY lc.created_at, p.nom, lc.id)
                          FROM lignes_commandes lc JOIN produits p ON p.id = lc.produit_id
                          WHERE lc.commande_id = c.id), '[]')
              ELSE '[]' END AS lignes
       FROM commandes c
       INNER JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN codes_promo cp ON cp.id = c.code_promo_id
       WHERE c.boutique_id = $1
       ORDER BY c.created_at DESC`,
      [b(r)]
    );
    return rows;
  });

  // achats/page.tsx:58
  lecture("/fournisseurs", async (r, u) => {
    exigerLecture(u, b(r), "achats:voir");
    const { rows } = await db.query(`SELECT * FROM fournisseurs WHERE boutique_id = $1 ORDER BY actif DESC, nom`, [b(r)]);
    return rows;
  });

  // achats/page.tsx:63,73 — lignes regroupées par commande
  lecture("/commandes-fournisseurs", async (r, u) => {
    exigerLecture(u, b(r), "achats:voir");
    const [commandes, lignes] = await Promise.all([
      db.query(
        `SELECT cf.*, f.nom AS fournisseur_nom,
                (SELECT COUNT(*)::int FROM lignes_cmd_fournisseur lc WHERE lc.commande_id = cf.id) AS nb_lignes
         FROM commandes_fournisseur cf
         INNER JOIN fournisseurs f ON f.id = cf.fournisseur_id
         WHERE cf.boutique_id = $1
         ORDER BY cf.created_at DESC`,
        [b(r)]
      ),
      db.query(
        `SELECT lc.commande_id, lc.id AS ligne_id, lc.produit_id, p.nom AS produit_nom,
                lc.quantite_commandee, lc.quantite_recue, lc.prix_unitaire
         FROM lignes_cmd_fournisseur lc
         INNER JOIN produits p ON p.id = lc.produit_id
         INNER JOIN commandes_fournisseur cf ON cf.id = lc.commande_id
         WHERE cf.boutique_id = $1
         ORDER BY cf.created_at DESC, lc.created_at, p.nom, lc.id`,
        [b(r)]
      ),
    ]);
    // Le prix d'achat unitaire ne sert qu'à rouvrir la commande : réservé à qui peut la modifier.
    const prixVisibles = aPermission(u, "achats:modifier");
    return commandes.rows.map((c) => ({
      ...c,
      lignes: lignes.rows
        .filter((l) => l.commande_id === c.id)
        .map(({ prix_unitaire, ...l }) => (prixVisibles ? { ...l, prix_unitaire } : l)),
    }));
  });

  // prix-conseilles/page.tsx:43,58
  lecture("/prix-conseilles", async (r, u) => {
    exigerLecture(u, b(r), "prix_conseilles:voir");
    const [prix, produits] = await Promise.all([
      db.query(
        `SELECT pr.*, p.nom AS produit_nom,
                EXISTS(
                  SELECT 1 FROM prix_boutique pb
                  WHERE pb.produit_id = pr.produit_id
                    AND pb.boutique_id = $1
                    AND pb.actif = true
                ) AS applique
         FROM prix_reference pr
         INNER JOIN produits p ON p.id = pr.produit_id
         WHERE pr.actif = true
         ORDER BY p.nom`,
        [b(r)]
      ),
      db.query(
        `SELECT p.id AS produit_id, p.nom, pb.prix_vente
         FROM produits p
         LEFT JOIN prix_boutique pb
           ON pb.produit_id = p.id AND pb.boutique_id = $1 AND pb.actif = true
         ORDER BY p.nom`,
        [b(r)]
      ),
    ]);
    return { prix: prix.rows, produits: produits.rows };
  });

  // promotions/page.tsx:31
  lecture("/codes-promo", async (r, u) => {
    exigerLecture(u, b(r), "promos:voir");
    const { rows } = await db.query(
      `SELECT * FROM codes_promo
       WHERE boutique_id = $1
       ORDER BY actif DESC, created_at DESC`,
      [b(r)]
    );
    return rows;
  });

  // rapports/page.tsx:45-88,143-185, bornes calculées par la base.
  // Bornes en Date : sérialisées en chaînes ISO dans la réponse JSON.
  const calculerRapport = async (id: string, q: ParametresRapport): Promise<Omit<Rapport, "debut" | "fin"> & { debut: Date; fin: Date }> => {
    const periode = estPeriode(q.periode) || q.periode === "personnalisee" ? q.periode : "mois";
    let bornes: { debut: Date; fin: Date };
    const dateValide = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
    if (periode === "personnalisee") {
      bornes =
        dateValide(q.debut) && dateValide(q.fin) && q.debut! <= q.fin!
          ? (await db.query(`SELECT $1::date::timestamptz AS debut, ($2::date + 1)::timestamptz AS fin`, [q.debut, q.fin])).rows[0]
          : await bornesPeriode(db, "annee");
    } else {
      // La date « Du » choisit le jour, la semaine, le mois ou l'année du rapport.
      bornes = await bornesPeriode(db, periode, dateValide(q.debut) ? q.debut : undefined);
    }
    // Filtres facultatifs ; un identifiant mal formé est ignoré, comme une période inconnue.
    const vendeur = identifiant.safeParse(q.vendeur).success ? q.vendeur! : null;
    const produit = identifiant.safeParse(q.produit).success ? q.produit! : null;
    const valeurs = [id, bornes.debut, bornes.fin, vendeur, produit];
    // Ventes retenues ; avec un produit, le montant d'une vente est celui de ses lignes de ce produit
    // et la remise, portée par la vente entière, n'est pas attribuable.
    const retenues = `WITH v AS (
      SELECT v.id, v.created_at, v.mode_paiement, v.code_promo_id,
             CASE WHEN $5::uuid IS NULL THEN v.montant_total
                  ELSE (SELECT SUM(lv.quantite * lv.prix_unitaire) FROM lignes_vente lv WHERE lv.vente_id = v.id AND lv.produit_id = $5::uuid)
             END AS montant,
             CASE WHEN $5::uuid IS NULL THEN v.remise ELSE 0 END AS remise
      FROM ventes v
      WHERE v.boutique_id = $1 AND v.statut = 'validee'
        AND v.created_at >= $2 AND v.created_at < $3
        AND ($4::uuid IS NULL OR v.vendeur_id = $4::uuid)
        AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM lignes_vente lv WHERE lv.vente_id = v.id AND lv.produit_id = $5::uuid))
    )`;
    const [totaux, parJour, parMode, produitsVendus, reservations, vendeurs, produits] = await Promise.all([
      db.query(
        `${retenues}
         SELECT COUNT(*) AS nb_ventes,
                COALESCE(SUM(montant), 0) AS ca,
                COALESCE(SUM(remise), 0) AS remises,
                COUNT(*) FILTER (WHERE code_promo_id IS NOT NULL) AS nb_promos
         FROM v`,
        valeurs
      ),
      db.query(
        `${retenues}
         SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS jour,
                COUNT(*) AS nb,
                COALESCE(SUM(montant), 0) AS ca
         FROM v
         GROUP BY 1 ORDER BY 1`,
        valeurs
      ),
      db.query(
        `${retenues}
         SELECT mode_paiement, COUNT(*) AS nb, COALESCE(SUM(montant), 0) AS ca
         FROM v
         GROUP BY mode_paiement ORDER BY 3 DESC`,
        valeurs
      ),
      db.query(
        `${retenues}
         SELECT p.nom, SUM(lv.quantite) AS qte, SUM(lv.quantite * lv.prix_unitaire) AS ca
         FROM lignes_vente lv
         JOIN v ON v.id = lv.vente_id
         JOIN produits p ON p.id = lv.produit_id
         WHERE $5::uuid IS NULL OR lv.produit_id = $5::uuid
         GROUP BY p.id, p.nom ORDER BY 3 DESC, 1`,
        valeurs
      ),
      // Une réservation n'a pas de vendeur : seul le filtre produit s'y applique.
      db.query(
        `SELECT COUNT(*) AS nb,
                COALESCE(SUM(CASE WHEN $4::uuid IS NULL THEN r.montant_total
                                  ELSE (SELECT SUM(lr.quantite * lr.prix_unitaire) FROM lignes_reservation lr WHERE lr.reservation_id = r.id AND lr.produit_id = $4::uuid)
                             END), 0) AS montant
         FROM reservations r
         WHERE r.boutique_id = $1 AND r.statut <> 'annulee'
           AND r.created_at >= $2 AND r.created_at < $3
           AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM lignes_reservation lr WHERE lr.reservation_id = r.id AND lr.produit_id = $4::uuid))`,
        [id, bornes.debut, bornes.fin, produit]
      ),
      // Choix des filtres : ceux qui ont déjà vendu dans la boutique, ce qui a déjà été vendu.
      db.query(
        `SELECT DISTINCT u.id, u.nom_complet AS nom
         FROM ventes v JOIN utilisateurs u ON u.id = v.vendeur_id
         WHERE v.boutique_id = $1 ORDER BY 2`,
        [id]
      ),
      db.query(
        `SELECT DISTINCT p.id, p.nom
         FROM lignes_vente lv
         JOIN ventes v ON v.id = lv.vente_id
         JOIN produits p ON p.id = lv.produit_id
         WHERE v.boutique_id = $1 ORDER BY 2`,
        [id]
      ),
    ]);
    const t = totaux.rows[0];
    return {
      periode,
      debut: bornes.debut,
      fin: bornes.fin,
      vendeur,
      produit,
      totaux: { ...t, panier_moyen: t.nb_ventes > 0 ? t.ca / t.nb_ventes : 0 },
      par_jour: parJour.rows,
      par_mode: parMode.rows,
      produits_vendus: produitsVendus.rows,
      reservations: reservations.rows[0],
      vendeurs: vendeurs.rows,
      produits: produits.rows,
    };
  };

  lecture("/rapports", async (r, u) => {
    exigerLecture(u, b(r), "rapports:voir");
    return calculerRapport(b(r), requete<ParametresRapport>(r));
  });

  // Le rapport affiché, en fichier : PDF (A4) ou classeur Excel.
  lecture("/rapports/export", async (r, u) => {
    const id = b(r);
    exigerLecture(u, id, "rapports:voir");
    const q = requete<ParametresRapport & { format?: string }>(r);
    if (q.format !== "pdf" && q.format !== "xlsx") throw new ErreurMetier("Format attendu : pdf ou xlsx", 400);
    const rapport = await calculerRapport(id, q);
    const { rows } = await db.query(
      `SELECT b.nom AS boutique,
              COALESCE((SELECT valeur FROM parametres WHERE cle = 'monnaie'), '$') AS monnaie,
              to_char($2::timestamptz, 'DD/MM/YYYY') AS debut,
              to_char($3::timestamptz - interval '1 day', 'DD/MM/YYYY') AS dernier,
              to_char($2::timestamptz, 'YYYY-MM-DD') AS debut_iso,
              to_char(now(), 'DD/MM/YYYY') AS genere_le
       FROM boutiques b WHERE b.id = $1`,
      [id, rapport.debut, rapport.fin]
    );
    const contexte = rows[0] as ContexteRapport;
    const nom = nomFichierRapport(contexte, rapport.periode);
    return q.format === "pdf"
      ? new Fichier(await rapportEnPdf(rapport, contexte), "application/pdf", `${nom}.pdf`)
      : new Fichier(await rapportEnExcel(rapport, contexte), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${nom}.xlsx`);
  });
};
