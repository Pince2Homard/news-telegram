# Phase 7 — Google Apps Script, proposition avant activation

Proposition initiale de phase 7, base examinée : `b71004573e77a225eef4d0db4f3086c71f8414a2`.
Pour l'état réel de l'installation en validation, consulter
[PHASE-7.1-VALIDATION.md](PHASE-7.1-VALIDATION.md). La bascule de production
reste soumise à une décision séparée.

## Livrables et vérification locale

- `Code.gs` : moteur et adaptateur Apps Script, sans dépendance Node en production.
- `Simulation.gs` : scénario synthétique exécutable aussi dans Apps Script ; zéro réseau.
- `ValidationSetup.gs` : installation PROBE sans rouvrir les propriétés contenant le jeton.
- `appsscript.json` : manifeste et trois autorisations Google explicites.
- `scheduler.test.cjs` : tests Node entièrement hors réseau, API et e-mails simulés.
- `scheduler-validation.yml` : workflow candidat inerte ici, à installer après revue.
- `prepare-workflow.cjs` : imprime deux variantes du workflow de production ; aucune écriture.
- `poster.stage.yml` et `poster.cutover.yml` : ces deux variantes, déjà générées pour revue.
- `TECHNICAL-REPORT.md` : architecture, dimensionnement, limites et décision de mise en service.

Depuis la racine du dépôt, avec Node 22 ou plus récent :

```powershell
node --test scheduler/google-apps-script/scheduler.test.cjs
node scheduler/google-apps-script/prepare-workflow.cjs stage
node scheduler/google-apps-script/prepare-workflow.cjs cutover
```

Les deux dernières commandes impriment des candidats à examiner ; elles ne les
copient pas dans `.github/workflows`. `stage` conserve le cron et ajoute uniquement
un input facultatif `scheduler_request_id` et un `run-name` corrélable. `cutover`
retire ensuite uniquement le bloc `schedule`. Les jobs, la cadence et la
persistance restent identiques. Ne pas appliquer ces candidats avant validation.

## Installation proposée — après accord sur les livrables

Un seul compte propriétaire et un seul projet Apps Script doivent assurer ce rôle.
LockService ne protège pas deux projets distincts. Ne pas partager le projet avec
d'autres éditeurs : un éditeur pourrait lire les propriétés et le jeton.

1. Sur GitHub, créer un **fine-grained personal access token**, propriétaire
   `Pince2Homard`, **Only select repositories → news-telegram**. Permissions :
   **Actions: read and write**, **Contents: read-only**, Metadata en lecture
   automatique. Aucun droit Contents write, Workflows write, Administration,
   Secrets, organisation ou compte. Expiration conseillée : 90 jours avec rappel
   de renouvellement dans votre agenda avant échéance. Le jeton ne peut pas être
   limité au seul endpoint dispatch : Actions write autorise aussi d'autres
   opérations Actions ; le code proposé n'en utilise aucune. Ne jamais coller le
   jeton dans le code, Git, ce chat, une capture ou un journal.
2. Créer un projet autonome dans [Apps Script](https://script.google.com/).
   Copier `Code.gs`, `ValidationSetup.gs` et, facultativement, `Simulation.gs`. Dans les paramètres,
   afficher le manifeste puis remplacer `appsscript.json` par le fichier fourni.
   Aucun déploiement Web App, serveur HTTP ou abonnement Workspace n'est nécessaire.
3. Dans **Project Settings → Script properties**, renseigner :

   | Propriété | Valeur initiale |
   |---|---|
   | `GH_TOKEN` | jeton finement limité |
   | `ALERT_EMAIL` | une seule adresse contrôlée par le propriétaire |
   | `MODE` | `OBSERVE` |
   | `ENABLED` | `false` |
   | `ALERTS_ENABLED` | `false` |

   Ne pas créer ou modifier `JOURNAL` : il est géré par le script. Identité du dépôt,
   branche `main` et noms des workflows sont fixés dans le code, pas dans une URL libre.
4. Exécuter `simulateScheduler` : vérifier `realNetworkCalls: 0`, `realEmails: 0`,
   `telegramMessages: 0`. Cette fonction n'utilise pas les propriétés réelles.
5. Exécuter `installObservation`, approuver les autorisations Google dans votre
   propre session. Cette fonction installe **un** déclencheur `schedulerTick`
   toutes les cinq minutes, force `OBSERVE` et désactive les e-mails. Vérifier deux
   passages consécutifs dans Executions et le journal JSON. OBSERVE est en lecture
   seule sur GitHub : aucun POST, aucun traitement Telegram. Installer à nouveau
   ne crée pas de deuxième trigger du même propriétaire.
6. Après revue, installer le workflow de validation en copiant le candidat vers
   `.github/workflows/scheduler-validation.yml`. Il ne contient ni checkout,
   ni secret, ni appel au bot, ni sauvegarde, et partage `poster-production`.
   Conserver le cron natif. Exécuter `stopScheduler` avant toute édition des
   propriétés afin de préserver le journal. Régler `MODE=PROBE` et
   `VALIDATION_ONLY=true`, enregistrer, puis quitter les paramètres.
   Exécuter `installProbeValidation` : cette fonction exige le mode PROBE,
   le verrou de validation et la présence du jeton, conserve le journal et
   les autres déclencheurs, et rétablit un seul déclencheur de cinq minutes.
   Ne pas rappeler `installObservation`, qui remettrait MODE à OBSERVE.
7. Observer au moins **trois cycles PROBE terminés et rapprochés**. Les seuls
   POST ciblent le workflow isolé. Vérifier le `run-name`, le run terminé, le job
   de validation et `probeVerifiedAt`/`probeVersion` dans JOURNAL. Le cron natif
   continue ses passages normaux ; les tests ne déclenchent aucune publication.
   Pour tester les e-mails en vrai, obtenir séparément l'autorisation d'envoyer
   à l'adresse choisie ; les tests fournis simulent déjà incident et rétablissement.

## Bascule de production — décision séparée, aucune activation automatique

Avant la bascule, vérifier que les probes ont été effectués avec la version exacte
du script relue et qu'aucune demande n'est encore dans `JOURNAL.dispatch`.
Toute modification fonctionnelle impose de changer NEWS_SCHEDULER_VERSION et de
refaire cette validation. Le marqueur n'est pas une signature de sécurité.

1. Mettre `ENABLED=false`, attendre la fin d'un éventuel tick et la fin des runs.
2. Appliquer le candidat **stage** au workflow production, puis le candidat
   **cutover** : retirer le bloc cron seulement après les preuves PROBE et la
   validation du propriétaire. Conserver `workflow_dispatch`, la concurrence,
   les timeouts, la vérification de persistance et la variable cadence à 15 s.
   Ne pas utiliser « Disable workflow » : cela bloquerait aussi les dispatches.
   Utiliser une PR revue et un push normal ; ne pas forcer une branche.
3. Vérifier les runs existants et les déclenchements cron déjà émis. Attendre la
   fin de tous les runs de production ou en attente ; ne pas annuler un envoi actif.
4. Régler `MODE=ACTIVE`, `ALERTS_ENABLED=true`,
   `PRODUCTION_APPROVED=YES_AFTER_REVIEW`, puis `ENABLED=true`.
   Le trigger déjà installé reprend. Aucune exécution manuelle du bot n'est nécessaire.
   À l'entrée en ACTIVE (ou après changement de version), le script refuse de
   dispatcher si la preuve PROBE date de plus de 48 heures ou si sa version diffère.
   À chaque demande, il refuse si les alertes ne sont pas configurées, si le contrat
   d'input manque ou si le fichier distant contient encore `schedule:`.
   La fraîcheur PROBE doit être vérifiée **au premier démarrage ACTIVE** ; voir
   le rapport pour les contrôles de version et la surveillance continue.
5. Vérifier le premier run externe et sa sauvegarde distante. Suivre la procédure
   48 h ci-dessous. Ne pas restaurer `state.json` en cas de problème.

## Surveillance renforcée pendant 48 heures

Le trigger de cinq minutes reste permanent. Le journal conserve les compteurs
bornés de ticks, appels, résultats, durée maximale/cumulée, dernière complétion,
dernier traitement, profondeur de file et incident courant. `observation48hComplete`
passe à vrai après 48 heures dans un mode continu ; ce marqueur ne vaut pas
validation de bon fonctionnement et n'arrête pas le planificateur.

Le délai anti-répétition accepte une tolérance de 15 secondes autour des cinq
minutes pour éviter qu'un tick légèrement anticipé soit reporté au cycle suivant.
Il refuse les nouvelles demandes avant 4 min 45 s, et toute demande encore
incertaine ou exécution active continue de bloquer les POST. Le réglage du trigger
reste de cinq minutes et la cadence Telegram ne change pas.

Contrôles humains suggérés : T+15 min, +1 h, +6 h, +24 h et +48 h. À chaque
contrôle : aucun doublon de request ID, un seul projet/trigger propriétaire,
aucun run empilé, traitements avec étape publish réussie et sauvegarde réussie,
métriques distantes récentes, file/tampon décroissants ou stables, durée moyenne
Apps Script inférieure à 18,75 s/tick sur un compte gratuit et marge de quota mail.
À T+48 h, archiver uniquement le journal synthétique et les liens de runs, jamais
le jeton ou le contenu d'articles. Ce dossier ne crée aucun rappel externe.

Une panne persistante est signalée après 30 minutes à partir du premier défaut
observé (ou du timestamp connu de la demande/run bloqué). Premier tick après ce
seuil, donc précision nominale de cinq minutes, sous réserve de fonctionnement
Google. Une seule alerte par incident ; notification après un nouveau traitement
sain. Un mode récupération sans publication ne suffit pas au rétablissement.
File totale ≥500 ou âge en file >30 min constituent aussi une panne persistante.

## Demande de déclenchement incertaine

Ne jamais supprimer JOURNAL, ni effacer simplement `dispatch`. L'intention est
enregistrée **avant** le POST et survit à un timeout ou à l'arrêt d'Apps Script.
Le tick suivant recherche le titre exact `Scheduler <id>` et le bon événement.
Un accusé 200 peut fournir un run ID ; 204 est également toléré. Sans run visible,
aucune répétition automatique du POST, même après 30 minutes : alerte et attente.

Si une demande reste sans run visible : mettre ENABLED=false, vérifier les
historiques GitHub (toutes pages nécessaires) et Apps Script, les permissions et
la réponse API, attendre une éventuelle reprise de GitHub, puis décider avec le
propriétaire. L'API dispatch n'a pas de clé d'idempotence serveur ; l'absence de
run visible ne prouve pas qu'aucun ne pourra apparaître. Une levée manuelle du
verrou demande une décision explicite après analyse ; ce paquet n'automatise pas
cette prise de risque. Un changement de MODE avec dispatch non résolu est bloqué.

## Retour arrière immédiat

1. Exécuter `stopScheduler` : verrou ScriptLock, ENABLED=false, suppression des
   triggers schedulerTick de ce propriétaire, **journal préservé**. Si un tick
   tient le verrou, la fonction échoue : attendre sa fin puis relancer.
2. Vérifier l'absence de POST en vol et attendre les runs déjà créés. Une demande
   incertaine non résolue doit être analysée avant tout deuxième producteur.
3. Restaurer uniquement le bloc cron `2/5 * * * *` par un commit normal sur le
   workflow courant, en conservant workflow_dispatch et toutes les protections.
   Ne pas revenir à un ancien commit contenant un ancien state.json.
4. Vérifier le cron actif et son prochain run naturel. Révoquer le jeton dédié si
   Apps Script est abandonné. Les délais propres au cron GitHub restent possibles.

Le retour arrière est opérationnel rapidement mais ne garantit ni l'annulation
d'une demande déjà acceptée ni un prochain passage GitHub en exactement cinq minutes.
