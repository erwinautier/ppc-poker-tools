# Le Club : mise en service

Le module « Le Club » (championnats, tournois, inscriptions, horloge) est servi à
l'adresse `/club/` de PPC Poker Tools. Il utilise le même projet Supabase et les
mêmes comptes que le Range Editor et le Poker Trainer.

Tant que la base n'est pas installée, la page affiche « Bientôt ouvert ».
La démo (`/club/?demo`) marche sans rien installer.

## 1. Installer la base (une seule fois)

1. Ouvre le projet Supabase de la suite, puis **SQL Editor**.
2. Colle tout le contenu de `club-manager/supabase/001_club.sql` et exécute-le.
   Le script ne crée que des tables préfixées `club_`. Il peut être relancé sans
   risque : il ne supprime aucune donnée.

## 2. Déclarer le premier administrateur

Toujours dans l'éditeur SQL, avec l'adresse d'un compte **déjà créé** dans la suite :

```sql
select club_bootstrap_admin('adresse-du-compte', 'Nom affiché');
```

La réponse doit être « Administrateur enregistré. ». Les autres rôles se donnent
ensuite depuis l'application : **Adhérents**, carte **Gestion du club**, **Nommer un gestionnaire**.

## 2 bis. Valider les nouveaux comptes

Dans l'éditeur SQL, exécute ensuite `supabase/002_club_accounts.sql` (une fois) :

- les comptes PPC Poker Tools existants, à l'adresse confirmée, deviennent adhérents ;
- un compte créé ensuite attend qu'un gestionnaire ou un administrateur le valide, depuis
  **Adhérents**. D'ici là, il n'ouvre ni Le Club, ni le Range Editor, ni le Trainer.

Le script se termine par un bilan : `outils_proteges` doit valoir 2. Sans lui, la suite
marche comme avant. Si tu relances un jour `001_club.sql`, relance-le juste après.

## 2 ter. Ouvrir la buvette

Dans l'éditeur SQL, exécute `supabase/003_club_bar.sql` (une fois). L'onglet **Buvette**
apparaît alors pour les adhérents. Ensuite, dans l'application :

1. **Buvette > Tarifs et réglages** : saisis les produits et les prix, et la façon de payer.
2. **Adhérents** : confie la trésorerie à quelqu'un (un administrateur seulement).
3. **Buvette > Suivi > Reprise ou correction** : reporte les soldes du tableau papier.
4. **Buvette > Tarifs et réglages > Tablettes du comptoir** : crée un accès, scanne le QR
   code avec la tablette. Le lien n'est montré qu'une fois ; on peut le retirer.

Sans ce script, l'application marche comme avant. Si tu relances `001_club.sql`, relance
ensuite `002_club_accounts.sql`, `003_club_bar.sql`, `004_club_hu.sql`, `006_club_join_page.sql`,
`008_club_bar_online.sql`, `010_club_bar_account.sql`, `011_club_bar_tarifs.sql` puis `012_club_premium.sql`.

## 2 quater. Jouer des tournois heads-up

Dans l'éditeur SQL, exécute `supabase/004_club_hu.sql` (une fois). Le format **Heads-up**
(élimination directe ou ronde suisse) s'utilise alors comme les autres : on crée le
tournoi, on pointe les joueurs, puis l'onglet **Direct** tire les tours et enregistre les
vainqueurs. Le bilan final doit afficher `table_heads_up = 1` et `fonction_tirage = 1`.

Sans ce script, le reste du Club marche comme avant ; seul un tournoi heads-up affiche
« Base à mettre à jour ». Si tu relances `001_club.sql`, relance aussi `004_club_hu.sql`.

## 2 quinquies. Ouvrir les votes du Carnet de mains

Le Carnet de mains (`/carnet/`) marche sans base : les mains restent sur le téléphone de
chacun et s'envoient par WhatsApp. Pour que les adhérents puissent aussi soumettre une
main au vote du club (« Et toi, tu fais quoi ? », réponses à choisir, pas de commentaire),
exécute `supabase/005_carnet.sql` (une fois). Le bilan final doit afficher
`tables_carnet = 2` et `fonctions_carnet = 5`.

Sans ce script, l'onglet **Club** du carnet affiche « Base à mettre à jour » ; tout le reste
marche. Ce script ne modifie rien des précédents : inutile de le relancer après eux.

## 2 sexies. Modifier la page « Rejoindre le club »

Dans l'éditeur SQL, exécute `supabase/006_club_join_page.sql` (une fois). Les
administrateurs du club trouvent alors le bouton **Modifier la page Rejoindre le club** dans
la carte « Gestion du club » de la page **Adhérents** (ou le lien **Modifier la page** en haut de
`/rejoindre`, une fois connectés) : ils y écrivent, ordonnent et suppriment les questions
fréquentes de la page publique. Le bilan final doit afficher `table_page_rejoindre = 1` et `fonction_enregistrement = 1`.

Sans ce script, la page affiche ses questions par défaut (`rejoindre/faq.json`) et l'écran
de Le Club les montre sans pouvoir les enregistrer. Si tu relances `001_club.sql`, relance
aussi `006_club_join_page.sql`.

## 2 septies. Plusieurs questions dans une main du Carnet

Après `005_carnet.sql`, exécute `supabase/007_carnet_questions.sql` (une fois). Une main
soumise au vote peut alors poser jusqu'à quatre questions « Et toi, tu fais quoi ? » (au
flop, puis à la turn…) : on y répond dans l'ordre, chacune a ses propres totaux. Les mains
déjà publiées deviennent des mains à une question et gardent leurs votes. Le bilan final
doit afficher `fonctions_carnet = 5` et `votes_par_question = 1`.

Sans ce script, l'onglet **Club** du carnet montre les mains mais refuse les votes et les
publications (« Base à mettre à jour »). Une fois ce script passé, ne relance plus
`005_carnet.sql` : il s'arrêterait sur une erreur, sans rien changer.

## 2 octies. Proposer le paiement par carte à la buvette (HelloAsso)

L'adhérent règle son ardoise par carte sur HelloAsso (gratuit pour le club ; HelloAsso
propose au payeur une contribution volontaire, facultative). Le paiement est déduit de
l'ardoise dès que HelloAsso le confirme, sans validation, et la trésorerie le voit dans
**Buvette > Suivi** jusqu'à ce qu'elle le marque comme vu. Le club ne voit jamais les cartes.

Deux fonctions serveur font le lien (`supabase/functions`) : `bar-pay` ouvre le paiement
pour l'adhérent connecté, `bar-helloasso` reçoit l'avis de HelloAsso. Elles seules
détiennent la clé HelloAsso, et elles relisent chaque paiement chez HelloAsso avant de
solder l'ardoise. Le montant est toujours l'ardoise du moment, calculée par la base.

**Si tu peux, commence par l'environnement de test** (fausses cartes, aucun argent réel),
puis refais les étapes 1, 3 et 4 avec le vrai compte. Sinon, va droit au vrai compte : rien
n'apparaît pour les adhérents tant que l'option n'est pas activée (étape 5), et le premier
essai est un vrai paiement de 1 € sur ta propre ardoise.

1. **Compte HelloAsso.** Test : crée une association sur `https://auth.helloasso-sandbox.com/inscription`
   et fais-la vérifier avec un dossier fictif (API « Toolbox » du bac à sable). Réel : le
   compte du club, déjà vérifié par HelloAsso (représentant légal, statuts, RIB au nom du
   club) s'il encaisse déjà les adhésions. Avec un accès administrateur, dans
   **Mon compte > Intégrations et API**, génère la clé si aucune
   n'existe (sinon ne la régénère pas : une autre intégration du club s'en sert peut-être),
   puis note le *client id*, le *client secret*, et le nom court du club dans l'adresse
   `helloasso.com/associations/<nom-court>`.
2. **La base.** Dans l'éditeur SQL, exécute `supabase/008_club_bar_online.sql`. Le bilan
   affiche `paiement_en_ligne_active = false` et `fonctions = 3`.
3. **Les fonctions serveur**, depuis le dossier `club-manager` (Node suffit, pas besoin de
   Docker) :

   ```bash
   npx supabase@2.58.5 login
   ```

   ```bash
   npx supabase@2.58.5 functions deploy bar-pay --project-ref kbkxzvsgusakjgmnbbmx --use-api
   ```

   ```bash
   npx supabase@2.58.5 functions deploy bar-helloasso --project-ref kbkxzvsgusakjgmnbbmx --use-api --no-verify-jwt
   ```

   Puis les secrets, dans un fichier **hors du dépôt** (par exemple `~/helloasso.env`,
   jamais commité) :

   ```
   HELLOASSO_CLIENT_ID=…
   HELLOASSO_CLIENT_SECRET=…
   HELLOASSO_ORGANIZATION=<nom-court>
   HELLOASSO_SANDBOX=true
   SITE_URLS=https://www.penthievre-poker-club.fr,https://ppc-poker-tools.vercel.app
   ```

   ```bash
   npx supabase@2.58.5 secrets set --project-ref kbkxzvsgusakjgmnbbmx --env-file ~/helloasso.env
   ```

   Ensuite, supprime le fichier (`rm ~/helloasso.env`) : la clé reste dans Supabase, et elle
   donne accès aux données du compte HelloAsso du club (commandes, payeurs).

   `HELLOASSO_SANDBOX=true` pour le test, `false` pour le vrai compte. `SITE_URLS` : les
   adresses de la suite, séparées par des virgules, l'adresse principale d'abord ; on revient
   de HelloAsso sur celle d'où l'on est parti (la session est propre à chaque adresse).
4. **L'avis de HelloAsso.** Dans **Mon compte > Intégrations et API**, URL de notification :
   `https://kbkxzvsgusakjgmnbbmx.supabase.co/functions/v1/bar-helloasso` (HelloAsso en accepte
   cinq ; les autres avis du compte, adhésions comprises, y sont ignorés sans erreur).
5. **Dans l'application** : **Buvette > Tarifs et réglages > Paiement par carte**, la
   trésorerie ou un administrateur active « Proposer le paiement par carte ». Le bouton
   **Payer par carte** apparaît alors sur l'ardoise (à partir de 1 €) et dans les rappels.

Essai : note une conso, **Payer par carte**, paie avec une carte de test (vrai compte : ta
propre carte, pour 1 €) ; au retour, l'ardoise est soldée et le paiement apparaît dans **Suivi**. Si quelqu'un ferme la
page avant le retour, l'avis de HelloAsso solde l'ardoise quand même.

Sans ce script ni ces fonctions, la buvette marche comme avant (espèces, virement). Si tu
relances `003_club_bar.sql`, relance ensuite `008_club_bar_online.sql`, `010_club_bar_account.sql`, puis
`011_club_bar_tarifs.sql`.

## 2 nonies. Le compte buvette : prépayé, payé tout de suite, ou ardoise

Exécute `supabase/010_club_bar_account.sql` (après 003 et 008) **au moment de mettre en ligne
la version de l'application qui va avec** : il remplace des fonctions dont l'application se
sert (noter une conso, ouvrir un paiement par carte). Les anciens écrans continuent de marcher,
mais c'est plus sûr ainsi. Le bilan affiche `recharge_ouverte = false`,
`alcool_jamais_sur_ardoise = false`, `effacement_jours = 0`, `fonctions = 5` et
`versions_uniques = 3`.

Chaque adhérent a alors un **solde** : positif, c'est une avance ; négatif, une ardoise. Il paie
comme il veut : d'avance (**Recharger**), tout de suite (**Payé en espèces**, sur son téléphone
ou à la tablette du comptoir), ou plus tard (l'ardoise, permise par défaut). L'onglet devient
**Mon solde**, et l'équipe a un onglet **Journal** (toutes les opérations, le solde après
chacune, les encaissements par moyen de paiement, export pour la comptabilité).

Dans **Buvette > Tarifs et réglages > Compte buvette**, tout part désactivé :

- **Recharge du compte (prépaiement)** : la trésorerie ou un administrateur l'ouvre, une fois le
  dispositif validé par le bureau. Avec le paiement par carte, la recharge va de 1 € à 200 €.
  L'avance se rembourse en totalité sur demande (bouton « Me faire rembourser ») : la trésorerie
  rend l'argent, puis l'enregistre dans **Suivi**.
- **Alcool jamais sur l'ardoise** : coche d'abord « Boisson alcoolisée » sur les produits
  concernés. Une boisson alcoolisée est alors payée tout de suite ou couverte par le solde.
- **Effacer une ardoise impayée après N jours** (0 = jamais) : rien ne s'efface seul. Au-delà
  du délai, **Suivi** propose l'effacement ; un gestionnaire, un administrateur ou la trésorerie
  l'efface (le club renonce à la somme) ou garde l'ardoise.

Pour **fermer l'ardoise** de quelqu'un : **Suivi**, son nom, « Ardoise permise ». Ses consos
devront être payées tout de suite ou couvertes par son solde. Personne ne le fait pour soi.

Pour la recharge par carte, redéploie aussi les deux fonctions serveur (commandes de la
section précédente) une fois le script exécuté.

## 2 decies. Non-premium : deux tarifs, ardoise, QR code de paiement

Exécute `supabase/010_club_bar_account.sql` d'abord, puis `supabase/011_club_bar_tarifs.sql`. Il
est compatible avec la version en ligne de l'application : il peut passer avant la mise en
ligne. Le bilan affiche `double_tarification = false`, `supplement_centimes = 100`,
`ardoise_non_premium = true`, `fonctions = 5` et `versions_uniques = 4`. Si tu relances 003,
008 ou 010, relance 011 ensuite.

Un **non-premium** est un adhérent dont la fiche n'est pas reliée à un compte de
l'application. Dans **Buvette > Tarifs et réglages > Non-premium** (gestionnaires,
administrateurs, trésorerie) :

- **Double tarification** : cochée, les non-premium paient le prix non premium de chaque
  produit (champ « Prix non premium », crayon d'un produit) ou, à défaut, le prix premium
  plus le **supplément** (1 € au départ). Décochée, tout le monde paie le prix premium. La
  tablette du comptoir affiche les deux prix et marque les non-premium.
- **Ardoise pour les non-premium** : la règle générale. Au cas par cas, dans la fiche de
  chacun (**Suivi**, son nom) : « Ardoise permise », puis « Revenir à la règle générale ».

**QR code de paiement** : **Suivi > QR codes de paiement** (ou la fiche d'un non-premium).
Il ouvre une page qui ne montre que l'ardoise de la personne, ses dernières consos, et le
paiement par carte (HelloAsso, dès que le paiement par carte est activé). À envoyer par
WhatsApp ou à imprimer ; il n'est montré qu'une fois, un nouveau remplace l'ancien, et on
peut le retirer. Pour le paiement par carte du QR code, redéploie `bar-pay` (section 2 octies).

## 2 undecies. Le statut premium, avec sa date de fin

Après 011, exécute `supabase/012_club_premium.sql` (compatible avec la version en ligne). Le
bilan affiche la fin de la saison en cours (`fin_de_saison`), le nombre d'adhérents premium,
de comptes validés et de non-premium : à la première exécution, **les comptes déjà validés
deviennent premium jusqu'à la fin de la saison**, rien ne change pour eux. Si tu relances 011,
relance 012 ensuite.

- Quand un compte est validé, l'adhérent devient premium **d'office jusqu'au 1er septembre
  suivant** (la fin de la saison), sauf s'il l'est déjà plus longtemps.
- Dans **Adhérents**, la liste montre « Premium » ou « Premium expiré » ; dans la fiche
  (crayon), la case **Premium** et sa date de fin se modifient.
- Le statut décide, à la buvette, du tarif (double tarification) et de la règle d'ardoise des
  non-premium. L'accès à l'application dépend toujours du compte validé : à la date de fin,
  l'adhérent garde l'application, mais repasse au tarif non premium jusqu'au renouvellement.

## 2 duodecies. Modifier les mentions légales

La page publique `/mentions-legales` (lien discret en bas de l'accueil et de « Rejoindre le
club ») affiche les informations de l'association. Pour que les gestionnaires et les
administrateurs puissent les modifier, exécute `supabase/013_club_legal_page.sql` (après
001 ; le bilan affiche `table_mentions_legales = 1` et `fonction_enregistrement = 1`). Si tu
relances `001_club.sql`, relance ce script juste après.

Ensuite : **Adhérents > Gestion du club > Modifier les mentions légales** (ou le bouton
« Modifier » en haut de la page, visible des gestionnaires connectés). Tant que rien n'est
enregistré, la page affiche ses valeurs d'origine (`hub/mentions-legales/defaults.json`, à
garder identiques au texte de la page).

## 2 terdecies. Les e-mails d'adhésion

Deux e-mails automatiques, envoyés par Brevo au nom de `contact@penthievre-poker-club.fr` :

- **au club**, quand quelqu'un a créé son compte (et confirmé son adresse, si Supabase
  le demande) : pseudo,
  adresse, date, et un lien vers **Adhérents** pour le valider. Répondre à l'e-mail
  écrit directement à la personne ;
- **à l'adhérent**, quand un gestionnaire ou un administrateur valide son compte.

Rien ne part pour les comptes déjà validés, ni pour ce qui est fait dans l'éditeur SQL.

1. **La clé Brevo.** Dans Brevo, **SMTP & API > Clés API**, crée une clé (par exemple
   « Le Club »). C'est une autre clé que celle des e-mails de mot de passe. Vérifie aussi,
   dans **Expéditeurs, domaines et IP dédiées**, que `contact@penthievre-poker-club.fr`
   figure parmi les expéditeurs.
2. **La base.** Dans l'éditeur SQL, exécute `supabase/014_club_mails.sql`. Le bilan doit
   afficher `prevenir = contact@penthievre-poker-club.fr`, `envoi_immediat = true` et
   `relance_auto = true`. Si l'un des deux vaut `false`, active l'extension `pg_net` (ou
   `pg_cron`) dans **Database > Extensions**, puis relance le script.
3. **La fonction serveur**, depuis le dossier `club-manager` :

   ```bash
   npx supabase@2.58.5 login
   ```

   ```bash
   npx supabase@2.58.5 functions deploy club-mail --project-ref kbkxzvsgusakjgmnbbmx --use-api --no-verify-jwt
   ```

   ```bash
   npx supabase@2.58.5 secrets set --project-ref kbkxzvsgusakjgmnbbmx BREVO_API_KEY=xkeysib-…
   ```

   La fonction ne fait que vider la file d'attente : l'appeler de l'extérieur n'envoie
   rien d'autre que les e-mails déjà prévus. Facultatif : `MAIL_FROM` (une autre adresse
   d'expédition vérifiée dans Brevo) et `SITE_URL` (l'adresse du site dans les liens).

Essai : crée un compte avec une autre de tes adresses, confirme-la, puis valide-le dans
**Adhérents**. Un e-mail arrive à chaque étape, en quelques secondes.

Si un e-mail ne part pas (clé absente, Brevo injoignable), il reste en attente et repart
toutes les 10 minutes, pendant 7 jours. Pour voir ce qui attend, dans l'éditeur SQL :
`select kind, to_email, attempts, last_error from club_mail_outbox where sent_at is null;`.
Pour couper les envois : `update club_mail_settings set enabled = false;`. Pour prévenir
une autre adresse : `update club_mail_settings set admin_to = '…';`.

Si tu relances un jour `001_club.sql` ou `002_club_accounts.sql`, relance celui-ci ensuite.

## 2 quaterdecies. Supprimer un compte refusé

Refuser un compte le bloque mais le garde : la même adresse ne peut plus servir à une
nouvelle inscription. Pour la libérer, exécute `supabase/015_club_delete_account.sql`
(une fois). Dans **Adhérents**, **Refusés**, un gestionnaire ou un administrateur peut
alors **Supprimer** le compte : il est effacé pour de bon (profil, demande, sauvegardes),
et la personne peut se réinscrire. Seul un compte refusé, jamais relié à une fiche
d'adhérent, peut être supprimé. Pour rendre sa chance à quelqu'un sans rien effacer,
**Reprendre** suffit : le compte repasse « à valider ».

La page **Rejoindre le club** mène directement à la création de compte
(`/club/#/compte?creer`). Si l'adresse a déjà un compte, l'écran propose de s'y connecter
ou de choisir « Mot de passe oublié ».

## 2 quindecies. L'agenda public

La page **Agenda** (`/club/#/agenda`) montre à tous, visiteurs compris, les tournois à
venir et en cours : nom, date et heure, format, état des inscriptions, nombre d'inscrits
et de places. Pour l'activer, exécute `supabase/016_club_agenda.sql` (une fois ; il
n'ajoute qu'une fonction, sans toucher aux données). Le bilan affiche `fonction_agenda = 1`
et le nombre de tournois à l'agenda.

Sans compte validé, la carte « Le Club » de l'accueil n'a pas de cadenas : elle ouvre
Le Club sur cet agenda. Toutes les autres pages du Club restent sous cadenas.

Rien d'autre n'est dévoilé : ni les noms des joueurs, ni la description, ni la structure.
Le lieu n'apparaît que pour un tournoi « Public », déjà visible de tous. Les brouillons et
les tournois annulés ou terminés n'y figurent pas. S'inscrire demande toujours un compte
validé : le bouton « Se connecter pour s'inscrire » mène à la connexion, puis au tournoi.

Si tu relances un jour `001_club.sql`, relance celui-ci ensuite.

## 2 sexdecies. Fusionner deux fiches d'adhérent

Une même personne peut se retrouver avec deux fiches : un deuxième compte créé puis
validé, ou une fiche sans compte (venue en invitée, avec son ardoise) puis une nouvelle
fiche à la validation de son compte. Elle peut aussi avoir joué des tournois en invitée,
inscrite à son nom sans fiche. Pour tout réunir, exécute
`supabase/017_club_merge.sql` (une fois ; il n'ajoute que des fonctions, sans toucher
aux données : on peut l'exécuter avant la mise en ligne).

Dans **Adhérents**, ouvre la fiche (crayon), puis **Fusionner avec une autre fiche** :
- **Une autre fiche** : tournois (donc points et KO du championnat), consos, paiements,
  rappels et remboursements de la buvette passent sur une seule fiche, puis l'autre
  disparaît. La fiche qui reste est celle qui a un compte : la personne se connecte comme
  avant, aucun e-mail n'est envoyé. Si les deux ont un compte, le second passe avec les
  comptes refusés (tu peux ensuite le supprimer). Le récapitulatif montre, avant de
  valider, les tournois et le solde de la buvette de chaque fiche, et laisse choisir le
  nom gardé.
- **Un invité des tournois** : ses inscriptions (même nom, majuscules et espaces ignorés)
  passent sur la fiche ; ses résultats comptent alors pour son classement.

Refus si les deux fiches (ou la fiche et l'invité) sont inscrites au même tournoi. La
fiche d'un gestionnaire, d'un administrateur ou de la trésorerie ne se fusionne que par
un administrateur ; la fiche qui reste garde le rôle le plus élevé et la date premium la
plus lointaine. Une fusion est définitive.

Si tu relances un jour `001_club.sql`, relance celui-ci ensuite.

## 2 septdecies. Publications Facebook et Instagram

La section **Sur nos réseaux** montre les dernières publications de la page Facebook et du
compte Instagram du club : sur l'accueil pour les adhérents, en bas de l'Agenda pour les
visiteurs, et en bas de la page publique « Rejoindre le club » (rejoindre/index.html, qui
lit la même fonction `club_social_feed`). La fonction serveur `club-social` lit Meta toutes les heures, copie les photos
dans le stockage Supabase (dossier public `club-social`) et note les publications dans la
base. Le navigateur des visiteurs ne contacte jamais Meta : aucun traceur, aucun bandeau
de consentement à ajouter. Tant que rien n'est relié, la section reste invisible (l'équipe
voit un message à la place).

Il faut une **Page** Facebook (pas un profil personnel) et un compte Instagram
**professionnel** (Créateur ou Entreprise, réglage gratuit dans l'application Instagram).
Le plus simple : relier le compte Instagram à la Page (paramètres de la Page, comptes
liés) ; un seul jeton sert alors aux deux, et il n'expire pas.

1. **La base.** Dans l'éditeur SQL, exécute `supabase/018_club_social.sql`. Le bilan doit
   afficher `reveil = true`, `lecture_horaire = true` et `stockage = true` (sinon, active
   `pg_net` ou `pg_cron` dans **Database > Extensions** et relance le script).
2. **La fonction serveur**, depuis le dossier `club-manager` :

   ```bash
   npx supabase@2.58.5 functions deploy club-social --project-ref kbkxzvsgusakjgmnbbmx --use-api --no-verify-jwt
   ```

   Appelée de l'extérieur, elle ne fait rien de plus qu'une lecture, au plus une fois
   toutes les 10 minutes.
3. **Les clés Meta** (avec le compte Facebook d'un administrateur de la Page ; les
   intitulés de Meta changent parfois un peu) :
   - Sur developers.facebook.com : **Mes apps > Créer une app** (type Entreprise), par
     exemple « PPC Le Club ». Elle reste en **mode développement** : c'est suffisant pour
     lire les comptes du club, sans examen de Meta.
   - **Outils > Explorateur de l'API Graph** : choisis l'app, puis génère un jeton
     d'utilisateur avec les autorisations `pages_show_list`, `pages_read_engagement` et
     `instagram_basic` (plus `business_management` si la Page est dans un portefeuille
     Business). Accepte l'accès à la Page et au compte Instagram.
   - **Outils > Débogueur de token d'accès** : colle ce jeton, puis **Étendre le token
     d'accès** (jeton de 60 jours).
   - De retour dans l'Explorateur avec ce jeton long, demande
     `me/accounts?fields=id,name,access_token,instagram_business_account`. La ligne de la
     Page donne `FACEBOOK_PAGE_ID` (id), `FACEBOOK_PAGE_TOKEN` (access_token) et
     `INSTAGRAM_ACCOUNT_ID` (instagram_business_account, si le compte est relié). Vérifie
     dans le Débogueur que ce jeton de Page **n'expire jamais**.
   - Instagram **sans** Page reliée : dans l'app, ajoute le produit Instagram (API avec
     la connexion Instagram), ajoute le compte du club comme testeur, puis génère un
     jeton : c'est `INSTAGRAM_TOKEN`. Il dure 60 jours, mais la fonction le renouvelle
     toute seule (elle le garde dans la base) ; poser un nouveau jeton dans les secrets
     reprend la main.
4. **Les secrets.** Dans un fichier hors du dépôt, par exemple `~/meta.env` :

   ```
   FACEBOOK_PAGE_ID=…
   FACEBOOK_PAGE_TOKEN=…
   INSTAGRAM_ACCOUNT_ID=…
   ```

   ```bash
   npx supabase@2.58.5 secrets set --project-ref kbkxzvsgusakjgmnbbmx --env-file ~/meta.env
   ```

   Puis supprime le fichier. Un seul des deux comptes suffit (Facebook seul : les deux
   premières lignes).
5. **Premier passage.** Sur l'accueil de Le Club, connecté en administrateur, section
   **Sur nos réseaux** : **Mettre à jour maintenant**. Les publications arrivent en
   quelques secondes.

Ensuite, tout se fait seul : une lecture par heure (à la 17e minute), les 12 dernières
publications de chaque compte gardées (quatre affichées sur ordinateur, huit à faire
défiler sur téléphone). Une publication supprimée sur Facebook ou Instagram disparaît
dans l'heure, avec sa photo. Si Meta refuse la lecture (jeton révoqué, mot de passe
changé, administrateur retiré de la Page), l'équipe voit l'erreur sur l'accueil, les
publications déjà là restent : refais l'étape 3, puis l'étape 4. Pour tout arrêter :
`update public.club_social_settings set enabled = false;` dans l'éditeur SQL.

Si tu relances un jour `001_club.sql`, relance celui-ci ensuite.

## 2 octodecies. Les gestes entre adhérents : offrir une conso, régler une ardoise

Dans l'éditeur SQL, exécute `supabase/019_club_bar_offer.sql` (une fois), après `010_club_bar_account.sql`.
Le bilan affiche `tables_gestes = 2`, `fonctions = 10` et `fusion_completee = 1` (0 si `017_club_merge.sql`
n'est pas passé : rien de grave, relance 019 après lui).

**Se faire offrir une conso.** Un adhérent qui se fait inviter demande à un autre adhérent de lui offrir
sa conso : au moment de la prendre (**Offerte par…** à côté de **Pour un invité**) ou après coup
(**Transférer** dans **Mes consos**, pendant trois jours). Celui qui invite voit une fenêtre à l'ouverture
de l'application, une carte sur l'accueil et dans la Buvette, et la pastille du menu : il **offre** ou
**refuse**.

- Tant qu'il n'a pas accepté, la conso reste sur l'ardoise de celui qui a bu ; sans réponse sous 48 heures,
  la demande expire.
- Acceptée, elle passe sur l'ardoise de celui qui offre, au prix noté pour celui qui a bu (le supplément
  d'un non-premium reste dû), avec les règles de **son** ardoise (fermée, alcool) ; il peut aussi la payer
  tout de suite en espèces.
- Seuls les adhérents qui ont l'application peuvent recevoir une demande. Une conso payée tout de suite
  ne s'offre pas.

**Régler l'ardoise de quelqu'un.** Carte à part, en bas de **Mon solde** : **Faire un geste**. On choisit
l'adhérent, un plafond si on veut (sinon toute son ardoise), signé ou discret (« quelqu'un du club »), et un
petit mot. L'autre reçoit la proposition (fenêtre à l'ouverture, avant le rappel d'ardoise) et l'accepte
ou non.

- Celui qui paie ne voit jamais l'ardoise de l'autre : le montant n'est fixé qu'à l'acceptation (l'ardoise
  du moment, déclarations en attente déduites, au plus le plafond) et passe alors sur son compte. Il le
  découvre à ce moment-là et le règle comme d'habitude. Si son ardoise est fermée, au plus son avance.
- Discret : la trésorerie voit toujours qui a payé (journal, colonne « Par »).
- Sans réponse sous 48 heures, la proposition expire. Un règlement fait ne s'annule pas : la trésorerie
  ajoute une correction si besoin.

Sans ce script, rien ne change. Si tu relances `003_club_bar.sql` ou `017_club_merge.sql`, relance
celui-ci ensuite.

## 3. Autoriser le lien « mot de passe oublié »

Dans **Authentication > URL Configuration > Redirect URLs**, ajoute l'adresse
publique du module, par exemple `https://<domaine de la suite>/club/`.

## 4. Premiers pas dans l'application

1. **Adhérents** : colle la liste des noms, un par ligne.
2. **Structures** : ajoute les trois modèles proposés, ou génère la tienne.
3. **Championnats** : crée la saison et vérifie le barème de points.
4. **Tournois** : programme la première manche.

Une personne crée son compte, confirme son adresse, et peut indiquer son nom (page Compte).
Un gestionnaire ou un administrateur la valide dans **Adhérents**, en choisissant sa fiche
si elle en a déjà une. Un administrateur peut lui donner un rôle au même moment.

## Rôles

| Rôle | Peut faire |
| --- | --- |
| Visiteur | voir les championnats et tournois « publics » |
| Adhérent | tout consulter (sauf brouillons et règlements), s'inscrire, se désinscrire |
| Gestionnaire | gérer championnats, tournois, horloge, éliminations, structures, adhérents |
| Administrateur | en plus, nommer et retirer gestionnaires et administrateurs, détacher un compte |

Ces droits sont appliqués par la base elle-même (RLS), pas seulement par l'écran. Les
adresses des adhérents ne sont montrées qu'aux administrateurs ; celles des comptes à
valider, à toute l'équipe.

La **trésorerie** de la buvette est un droit à part, confié par un administrateur : elle
valide les paiements et voit toutes les ardoises. Les gestionnaires voient et relancent ;
personne ne valide son propre paiement. Une fiche qui a une ardoise ne se supprime pas.

Détacher un compte ou supprimer sa fiche le remet « à valider ». Un ancien adhérent, lui,
garde les outils mais n'entre plus dans l'espace du club.

## Le soir du tournoi

1. Onglet **Joueurs** : pointer « Sur place ».
2. Onglet **Tables** : tirer les places au sort. Avant le lancement, un plan de chaque
   table montre qui est assis où.
3. Onglet **Direct** : lancer. **Écran d'horloge** sur la télé ou le vidéoprojecteur,
   puis « Son coupé » pour activer le son, et « Plein écran ».
4. Depuis un téléphone, onglet **Direct** : bouton **KO** à chaque élimination. Tous
   les écrans suivent.
   Dès qu'une table est à fermer, que la table finale peut se former ou que deux tables
   ont deux joueurs d'écart, une fenêtre le propose d'office à l'équipe (« Plus tard »
   la referme jusqu'à la prochaine élimination, un bandeau la rappelle) ; après coup,
   elle dit qui va où, à annoncer à la salle. Pour deux tables déséquilibrées, le joueur
   qui change de table et sa place sont déjà tirés au sort (le même tirage sur tous les
   écrans de l'équipe) ; **Modifier** permet d'en choisir un autre, souvent celui qui
   doit payer la prochaine grosse blinde.
5. Quand il ne reste qu'un joueur : **Valider le classement**. Les points du
   championnat se calculent seuls.

Raccourcis de l'écran d'horloge (gestionnaire) : espace = lancer ou arrêter, flèches
gauche et droite = niveau précédent ou suivant, haut et bas = plus ou moins une minute.

L'horloge avance toute seule sur chaque écran : une coupure du réseau ne l'arrête
pas. Les éliminations et les inscriptions, elles, demandent une connexion.

## Développement

```bash
npm --prefix club-manager run dev
npm --prefix club-manager test
```

`npm test` vérifie le moteur (horloge, points, primes, tables) et exécute le script SQL
et les droits dans un vrai PostgreSQL embarqué (PGlite), sans toucher à Supabase.
Le paiement par carte y est vérifié de bout en bout (base, fonctions serveur, application)
avec un faux HelloAsso : `tests/online.test.ts`. Aucun appel ne sort de la machine.
Le compte buvette (010) : `tests/accountsql.test.ts` pour la base, `tests/account.test.ts`
pour la démo, avec un même scénario joué des deux côtés (mêmes refus, mêmes soldes, même journal).
Les tarifs et le QR code (011) : `tests/tarifsql.test.ts`, le même scénario, et `tests/online.test.ts`.
Le statut premium (012) : `tests/premiumsql.test.ts`, et le même scénario.
Les mentions légales (013) : `tests/legalsql.test.ts`.
