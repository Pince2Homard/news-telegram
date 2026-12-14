# Phase 7.1 — Installation et validation réelle

## État de l'intervention

- Revue de sécurité terminée ; 37 tests locaux hors réseau réussis.
- Version relue : `phase7.1-1`, garde VALIDATION_ONLY bloquante par défaut.
- Workflow isolé déployé : commit `b13b0c389715eb5bf9d8039ab46826aa87eba186`.
- Projet autonome créé dans le compte Google déjà connecté :
  [News Telegram — Phase 7.1 — Validation uniquement](https://script.google.com/home/projects/1JkOBqLcy_e2QaxsCGHjFNjYlGCwGODySLh7ESVnCU7xlUYbIdcGNCswS/edit).
- Aucun projet Google existant modifié. Installation du code et propriétés en cours.
- Cron natif, code métier et state.json inchangés par l'intervention.
- Aucun déclenchement de production ni envoi Telegram demandé.

Ce document est un suivi d'installation, pas encore un certificat de validation
Google → GitHub. Les README et rapport Phase 7 décrivent la proposition initiale.

## Compléments de sécurité

`installObservation` impose VALIDATION_ONLY=true. Un MODE=ACTIVE accidentel échoue
avant tout appel réseau, même si d'autres marqueurs d'approbation sont présents.
Le statut public `validationStatus` expose uniquement présence du jeton (booléen),
version, mode, compteurs, intervalles, consommation API restante et nombre de
triggers ; jamais la valeur du jeton ni l'ensemble des propriétés.

Le jeton devra être créé par le propriétaire dans GitHub, limité au seul dépôt,
Actions read/write et Contents read, puis collé directement par lui dans la
propriété GH_TOKEN du nouveau projet. Il ne doit pas transiter dans le chat,
les fichiers locaux, le code, Git ou un journal. Les autorisations Google
personnelles seront confirmées par le propriétaire à leur apparition.

## Mesures à recueillir avant rapport final

Pendant environ 60 minutes de PROBE : heures des ticks, intervalles min/moy/max,
durées Google (tableau Executions) et durées internes, nombre exact d'appels API,
compteur x-ratelimit-remaining/reset, correspondance univoque request ID/run ID,
résultat du job isolé, absence d'empilement et nombre de triggers (un).
Le journal synthétique est borné ; les propriétés n'emmagasinent pas d'articles.
Les quotas Google partagés ne sont pas tous exposés sous forme de solde API :
consommation du projet mesurée, consommation des autres projets non inventée.

Une absence de mesure réelle doit rester notée « non mesuré », jamais remplacée
par les résultats de simulation. Le rapport final devra distinguer tests locaux,
preuves d'installation, probes réels et limites de l'échantillon observé.
