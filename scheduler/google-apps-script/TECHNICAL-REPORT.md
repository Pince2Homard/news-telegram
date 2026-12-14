# Phase 7 — Rapport technique avant activation

## Conclusion

La proposition remplace l'horloge GitHub par un trigger Google de cinq minutes,
conserve GitHub Actions comme exécuteur et ne modifie aucun module métier ni état.
Le coût cible de 0 € est compatible avec un compte Google grand public et le
runner GitHub standard d'un dépôt public. Ce n'est pas une garantie de service
24/7 ni une garantie absolue contre la saturation : le débit d'entrée doit rester
inférieur au débit de traitement et les fournisseurs peuvent être indisponibles.

Le suivi de la validation réelle Apps Script → GitHub est consigné dans
[PHASE-7.1-VALIDATION.md](PHASE-7.1-VALIDATION.md). Le cron natif reste actif
pendant cette phase et aucune bascule de production n'est autorisée automatiquement.

La première observation réelle a identifié un effet de seuil : un délai minimum
strict de 300 secondes entre POST faisait sauter les ticks Google arrivant
quelques secondes en avance. La version `phase7.1-2` tolère 15 secondes sur ce
seul délai (minimum 285 secondes). Le trigger reste réglé à cinq minutes ;
le verrou, le rapprochement des demandes et les contrôles d'exécutions actives
restent inchangés. Cette tolérance ne concerne pas la cadence Telegram.

## Architecture et sécurité

Un seul projet possède un trigger et un ScriptLock. Le verrou couvre lecture et
écriture du journal, inventaire GitHub, décision, POST et notification. Le jeton
est lu exclusivement depuis les propriétés du script ; les URL sortantes sont
fixées à `https://api.github.com/repos/Pince2Homard/news-telegram/...`. TLS reste
vérifié, aucun redirect n'est suivi avec l'en-tête Authorization. Les erreurs
brutes et corps HTTP ne sont jamais journalisés ou envoyés par e-mail.

Le jeton finement limité utilise Actions write et Contents read, pour le seul
dépôt. Le script ne lit pas les secrets GitHub, ne crée pas de commit, ne modifie
pas le workflow, ne lit pas les logs Telegram et ne possède aucun endpoint
Telegram. Les propriétés Apps Script ne sont pas un coffre-fort contre les
éditeurs du projet : limiter les éditeurs est nécessaire.

La décision vérifie le workflow actif et les cinq statuts non terminaux via
l'API du dépôt : in_progress, queued, pending, waiting, requested. Le filtre main
inclut volontairement la CI : cela peut retarder un passage mais évite de
dispatcher derrière une autre exécution. L'API et le POST ne constituent pas une
transaction : un producteur manuel peut se glisser entre les deux. Le groupe de
concurrence GitHub existant reste la protection finale contre les traitements
simultanés. Le retrait du cron élimine le second producteur automatique.

Un request ID UUID est persisté avant chaque POST et inclus dans le titre du run.
Une seule demande est suivie à la fois. Une réponse perdue bloque les demandes
suivantes jusqu'à rapprochement ; ce choix privilégie l'absence de doublons à la
disponibilité. Une expiration d'Apps Script après écriture de l'intention mais
avant émission peut donc nécessiter une intervention : aucune garantie exactly-once.
La recherche est bornée aux 100 derniers runs du workflow ; sans correspondance,
elle reste bloquée et alerte, elle ne suppose jamais que la demande a échoué.

## Contrôle du résultat et de la persistance

Le statut success du run n'est pas suffisant. Pour la production : job `poster`
réussi, étape `Publier les articles` réussie, étape de sauvegarde réussie, puis
lecture de state.json **à distance**, avec une entrée metrics_history dont le
début tombe dans la fenêtre temporelle de l'étape publish (tolérance 2 secondes).
La sauvegarde existante effectue déjà une vérification du blob distant ; le
planificateur complète cette preuve sans changer ce mécanisme. Les runs de
récupération réussis mais sans publication sont signalés, tout en autorisant un
nouveau passage pour retrouver le fonctionnement normal.

Limite : les métriques ne portent pas le run ID. La corrélation temporelle et
les jobs sont les meilleures preuves disponibles sans modifier le bot. Un run
ancien sorti des 12 métriques retenues reste non vérifié ; pas de rétablissement
inventé. Les réponses d'état sont lues en mémoire, seuls les compteurs restent
dans les propriétés. Toute ambiguïté de lecture ou format bloque le dispatch du tick.

La lecture utilise le média `application/vnd.github.raw+json` sur l'API Contents
officielle, et non raw.githubusercontent.com : les états dépassant 1 MB ne
dépendent pas de l'encodage base64 limité de l'API. Une réponse de plus de
10 millions de caractères est refusée avec alerte plutôt que traitée sans borne.
Référence : [API Contents et tailles](https://docs.github.com/en/rest/repos/contents).

La pression de file est un incident malgré un run vert. Elle déclenche une alerte
si elle persiste, mais ne provoque ni purge, ni accélération Telegram, ni hausse
de plafond. À 15 secondes et avec les budgets actuels, environ 30 publications
par passage chargé ont été observées ; un contrôle toutes les cinq minutes avec
exclusion mutuelle donne plutôt un départ toutes les dix minutes pour un run de
8–9 minutes, soit environ 180 publications/h, à confirmer en production. Ce débit
ne garantit pas l'absorption d'arrivées durablement supérieures à 180/h.

## Quotas vérifiés le 14 décembre 2026

Sources Google : [quotas](https://developers.google.com/apps-script/guides/services/quotas),
[trigger cinq minutes](https://developers.google.com/apps-script/reference/script/clock-trigger-builder),
[LockService](https://developers.google.com/apps-script/reference/lock/lock-service),
[UrlFetchApp et timeoutSeconds](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app).
Sources GitHub : [dispatch et permissions](https://docs.github.com/en/rest/actions/workflows),
[limites API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
[facturation](https://docs.github.com/en/actions/concepts/billing-and-usage).

| Ressource | Compte gratuit / hypothèse | Budget de ce projet |
|---|---|---|
| Horloge Google | everyMinutes(5) autorisé | 288 ticks/jour, horaires non garantis |
| Runtime trigger Google | 90 min/jour ; 6 min/exécution | moyenne à tenir <18,75 s/tick |
| URL Fetch Google | 20 000 appels/jour | plafond 12/tick, ≤3 456/jour nominalement |
| E-mail Google | 100 destinataires/jour | 1 destinataire ; incident/rétablissement, pas de rappel à chaque tick |
| Propriétés Google | 9 KB/valeur ; 500 KB total | journal synthétique borné, sans historique d'articles |
| Déclencheurs Google | 20 par utilisateur/projet | un trigger de ce propriétaire |
| API GitHub authentifiée | normalement 5 000 requêtes/h, partagées avec le compte | plafond 144/h ; ≤12 POST/h |
| Runner GitHub | standard, dépôt public | gratuit sous les conditions actuelles |

Les quotas Google se réinitialisent 24 h après la première requête, sont partagés
par utilisateur et peuvent changer. Le plafond de 12 appels est un garde-fou,
pas une estimation de latence : un tick froid ACTIVE demande typiquement 11
appels, un tick suivant peut utiliser le résultat mis en cache et faire moins.
Le code coupe les nouveaux appels après 20 secondes et fixe 5 s par fetch ; la
requête déjà en cours peut porter le temps réseau à environ 25 secondes. Une
latence durable de cette ampleur dépasserait 90 min/jour. Il faut mesurer la
durée Google réelle, y compris les e-mails et les services, pendant la validation.
`totalTickMs/ticks` est indicatif ; le tableau de bord Executions fait foi.

Les 403/429 respectent Retry-After et le reset de quota s'il est épuisé, avec
backoff croissant de 5 à 60 min, sans sleep prolongé ni retry POST. Réseau, HTTP
5xx, réponse JSON invalide et redirect échouent sans envoyer une deuxième demande.
Un HTTP 200 contenant workflow_run_id est supporté selon l'API 2026-03-10 ; un
ancien accusé 204 est aussi accepté. La validation ne présume pas qu'un accusé
signifie traitement ou sauvegarde réussis.

## Alertes et arrêt complet de Google

Une panne observée depuis 30 minutes déclenche une alerte au prochain tick ; une
nouvelle preuve de traitement sain déclenche un rétablissement. Les envois sont
conditionnés au quota MailApp. Un envoi ambigu est réessayé au plus tôt après une
heure : doublon de mail possible si l'accusé local est perdu. Échec e-mail visible
dans les logs, sans empêcher les traitements GitHub déjà autorisés.

Le script ne peut pas s'envoyer un e-mail quand le projet est totalement arrêté,
quand Google ne déclenche plus rien ou quand son quota runtime est épuisé. Le
prochain tick détecte un trou >10 min ; les notifications natives d'échec Google
et les contrôles humains 48 h complètent la surveillance. Une alerte garantie
pendant une panne totale de Google exigerait un deuxième fournisseur de watchdog,
hors de ce livrable. Ne pas annoncer une garantie d'alerte 30 min dans ce cas.

## Validation et critères de mise en service

Résultat local : **35 tests réussis, 0 échec**, Node v26.13.0. Commande :
`node --test scheduler/google-apps-script/scheduler.test.cjs`.
Le scénario `Simulation.gs` a aussi été exécuté dans un contexte V8 Node sans
aucun service Google ou réseau injecté : zéro appel réel, zéro e-mail, zéro Telegram.
Cela ne remplace pas l'exécution ultérieure dans le runtime Google.

Vérification d'intégrité : `git diff --exit-code -- state.json newsbot poster.py
.github/workflows` ne signale aucun changement. Le blob local de state.json est
identique à HEAD (`7bdc6810a8e7419484c69630627ebf2bd5f28341`). Tous les fichiers
nouveaux sont sous `scheduler/google-apps-script/` ; les propositions YAML y
restent inertes. Aucun push, aucune fusion, aucun dispatch ni aucune modification
des propriétés ou autorisations Google n'a été effectué pendant cette phase.

Les tests hors réseau couvrent le verrou, tous les statuts actifs, l'intention
avant POST, 200/204, réponse perdue et run tardif, rapprochement exact, doublons,
backoff, expiration de jeton, données invalides, budgets, simulation, contrôle de
sauvegarde, métrique absente, récupération seule, pression de file, incident,
rétablissement, quota e-mail et préparation réversible des workflows.

Avant activation, compléter les preuves réelles suivantes : simulation dans V8,
deux observations GET seules, trois probes isolés terminés, jeton limité et date
d'expiration contrôlés, destinataire d'alerte validé, marge de runtime mesurée,
workflow production à input corrélable relu, cron retiré uniquement après accord,
aucune demande incertaine, puis preuve du premier traitement/sauvegarde externe.
Les tests locaux ne prouvent ni les scopes du futur jeton, ni la ponctualité des
triggers, ni la livraison réelle des e-mails. Voir README pour les manipulations,
la surveillance 48 h et le retour arrière.
