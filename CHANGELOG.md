# Changements

L'app propose la mise à jour toute seule. Chaque section ci-dessous est
reprise telle quelle sur la page de sa release.

## v0.5.12

**Corrigé**
- Terminaux : le défilement au trackpad allait beaucoup trop vite, chaque petit mouvement comptant pour un cran entier. Il suit maintenant les doigts. À la molette, l'historique avance aussi un peu moins vite.
- Dans le terminal d'une session, le défilement remontait parfois les requêtes déjà tapées au lieu du texte. Il parcourt maintenant l'historique de la fenêtre ; taper revient en bas. Les terminaux déjà ouverts le prennent en se rouvrant.
- Sur Mac, ⌘V colle dans les terminaux.
- Sur Mac, faire défiler un terminal faisait bouger toute la fenêtre de l'app.

## v0.5.11

**Corrigé**
- Sur Mac, le trousseau redemandait le mot de passe après chaque mise à jour (« Claude Manager veut utiliser vos informations confidentielles… »). Il le demande une dernière fois à l'installation de cette version, pour chaque clé que l'app y garde ; ensuite, les clés suivent l'app quand elle se met à jour. Une version installée à la main (dmg) le redemande une fois.
- Terminaux des sessions sur ce Mac : les caractères spéciaux (accents, symboles, cadres) s'affichaient mal quand l'app était ouverte depuis le Finder, qui ne lui donne pas de langue. Un shell ouvert sur ce Mac passe aussi en UTF-8.
- L'effort choisi pour les nouvelles sessions n'était pas pris par Opus 5.5, Sonnet 5.5, Fable 5.2 et les modèles plus récents, qui partaient à « moyen » : Claude Code ignore pour eux le réglage commun à tous les modèles. L'app l'écrit maintenant aussi par famille de modèles, ce qui suit les nouvelles versions. À refaire une fois : **modifier** puis **Enregistrer** sur chaque compte, ou « appliquer à tous les comptes » dans les réglages.
- « Maximum » n'est plus proposé comme effort par défaut : Claude Code ne le prend que pour une session, avec `/effort max`. Un réglage sur « Maximum » devient « Très élevé ».

## v0.5.10

**Corrigé**
- La mise à jour du serveur (badge « màj serveur ») marche sur un Mac Apple Silicon : elle refusait tout ce qui n'était pas Linux. Le serveur arm64 de la 0.11.0-cm.8 est publié. L'agent launchd garde son PATH (Homebrew, tes outils), et les sessions continuent dans tmux.

**Amélioré**
- L'app pour Mac est construite pour Apple Silicon seulement, comme le serveur : plus de version Intel.

## v0.5.9

**Amélioré**
- Le Mac où tourne l'app peut être une machine sans SSH, comme un PC Linux : terminaux, fenêtres tmux, fichiers, usage et réglages tournent directement sur le Mac, sans activer la Session à distance de macOS. « Appairer ce PC » apparaît dans **+ Appairer une machine** quand le serveur est dans `~/.local/bin` et lancé (l'app ne l'installe que sur Linux). Un Mac déjà appairé par SSH, sur `127.0.0.1`, passe en « Ce PC, sans SSH » avec **Appairer à nouveau** sur sa page, en gardant son nom, son icône et ses réglages.
- Sur Mac, l'app trouve tmux, python3 et claude installés par Homebrew ou dans `~/.local/bin`, même ouverte depuis le Finder.

**Corrigé**
- L'état d'une machine macOS (mémoire, charge, démarrage) restait vide : il ne savait lire que Linux. La charge se lit aussi quand la session SSH est dans une langue à virgule décimale.

## v0.5.8

**Corrigé**
- La case qui répond oui à « Trust this folder? » à la création d'une session ne marchait plus : depuis Claude Code 2.1.35x, la question a changé de texte (« Trust this folder? », « Trust this repository? »), et les nouvelles sessions restaient bloquées dessus. Il faut le serveur 0.11.0-cm.8 (badge « màj serveur » sur les machines) ; les anciennes versions de Claude Code restent comprises.
- De même au démarrage d'un serveur Remote Control dans un dossier : sa question est devenue un menu, qui reçoit maintenant la réponse.

## v0.5.7

**Corrigé**
- Terminaux : quand la connexion SSH tombait (« Connection reset by peer », « Broken pipe »), le terminal restait sur « Terminé (code 255) » et il fallait fermer l'onglet. Le terminal d'une session se reconnecte maintenant tout seul : la session continue dans tmux sur la machine, rien n'est perdu. Il réessaie vite au début, puis toutes les 30 s pendant une dizaine de minutes, et tout de suite quand le réseau revient. Un shell attend le bouton « Reconnecter » (celui de la machine s'est arrêté avec la connexion), et un terminal terminé propose « Rouvrir ».
- SSH vérifie la connexion toutes les 15 s, dans les terminaux de l'app comme dans les terminaux externes : un routeur, un pare-feu ou un VPN qui coupe les connexions inactives ne la coupe plus, et une connexion morte se termine au bout de 45 s au lieu de rester figée.

## v0.5.6

**Amélioré**
- Modèles : la liste ne vieillit plus quand un modèle sort. « Opus · dernière version » (et Fable, Sonnet, Haiku, avec ou sans contexte 1M) prend le dernier modèle que Claude Code connaît, Opus 5.6 aujourd'hui. « Autre modèle… » fixe une version par son identifiant (`claude-opus-5-6`). Un compte réglé sur une version précise (« Opus 5.5 ») le reste : choisis « Opus · dernière version » pour suivre les nouvelles.
- L'effort vaut pour tous les modèles, ceux qui sortiront compris, au lieu d'une liste de modèles écrite dans l'app. Il faut le serveur 0.11.0-cm.7 (badge « màj serveur » sur les machines plus anciennes, qui gardent l'ancien comportement).
- Installation sur un compte sans sudo (une VM en rootless, par exemple) : la même commande le voit et installe tout dans le compte, sans rien changer à la machine. Si tmux manque, elle prend le paquet de la distribution (dnf ou apt) et le met dans `~/.local`. Le mode réseau est alors SSH ou réseau local. La désinstallation sait retirer ce tmux.
- Installation en mode SSH : le script prévient quand sshd ne tourne pas sur la machine.

## v0.5.5

**Amélioré**
- Une session peut se lancer dans n'importe quel dossier de la machine, plus seulement sous le dossier personnel : le sélecteur remonte jusqu'à `/`. Il faut le serveur 0.11.0-cm.6 (badge « màj serveur » sur les machines plus anciennes).

**Corrigé**
- Terminaux : après « Redémarrer » ou « Tout redémarrer », les terminaux des sessions montraient la fenêtre d'une autre session, souvent la même partout. Chaque terminal ne contient plus que la fenêtre de sa session : quand elle se ferme, il se termine, puis se rouvre tout seul sur la nouvelle fenêtre. De même quand une session arrêtée est relancée.
- Arrêter une session ou un serveur Remote Control dont le terminal est ouvert : le terminal se termine, au lieu de montrer une autre fenêtre.
- Sessions : une session lancée par l'app pouvait être marquée « lancée à la main », et un clic ouvrait un terminal au lieu de sa fenêtre.
- Terminal d'une session WSL dont la distribution est arrêtée : le bouton « Démarrer » est revenu.
- Ce PC : « Réinstaller » garde le port et le mode réseau du serveur déjà installé, au lieu de le déplacer (ce qui coupait l'accès par tunnel SSH).

## v0.5.4

**Corrigé**
- Linux : les machines n'étaient plus joignables après un redémarrage du PC (« The token … is missing »). Les tokens étaient gardés dans le trousseau du noyau, vidé à chaque redémarrage ; ils vont maintenant dans le trousseau de ta session (GNOME Keyring, KWallet). Les machines dont le token est déjà perdu : « Appairer à nouveau » sur leur page, une seule fois.
- Terminaux : après un redémarrage de la machine, un onglet remis en place pouvait montrer une autre session que la sienne (tmux renumérote ses fenêtres). L'app redemande au serveur la fenêtre de la session à chaque ouverture ; sans réponse, un message et « Réessayer ».

**Nouveau**
- « Appairer à nouveau » : « Obtenir le code par SSH » pour une machine joignable en SSH, sans rien recopier.

## v0.5.3

**Nouveau**
- Ce PC comme machine (Linux) : dans « + Appairer une machine », « Installer sur ce PC » installe le serveur pour ton utilisateur, joignable seulement depuis ce PC, puis « Appairer ce PC » l'appaire sans code à recopier. Ses terminaux, ses fichiers et ses commandes tournent directement, sans SSH.
- « Appairer à nouveau », sur la page d'une machine : un nouveau code la rattache, même si son serveur a été réinstallé (nouveau certificat). Elle garde son nom, son icône et ses réglages. Pour ce PC et une distribution WSL, en un clic.
- Terminaux : un bouton dans la barre d'un terminal ouvre un terminal de la même machine à droite, et « Ajouter un terminal » dans le menu d'un onglet.

## v0.5.2

**Corrigé**
- Fenêtre étroite : les boutons ne sortent plus de l'écran. Ceux d'une session (page d'un compte, tableau de bord), d'un serveur Remote Control, d'une archive ou d'une redirection de port passent sous son titre ; ceux du haut des pages et des cadres, sous le titre aussi.

## v0.5.1

**Nouveau**
- claude.ai : une couleur par compte (le carré devant son nom dans la barre latérale), reprise sur son onglet. Ouvert depuis la page d'un compte, il prend la couleur du compte.

**Corrigé**
- claude.ai : la connexion par e-mail échouait sur « Impossible de vérifier votre navigateur ». Elle se fait maintenant dans une fenêtre à part, qui s'ouvre quand claude.ai demande de se connecter (ou avec le bouton « Se connecter » de l'onglet), puis se ferme toute seule.
- claude.ai : les sessions d'un compte qui exige des appareils vérifiés (Trusted devices) restaient bloquées sur « Vérifier cet appareil ». La fenêtre de connexion attend que claude.ai ait vérifié l'appareil avant de se fermer.
- Terminaux, sous Linux : un clic molette ne colle plus la dernière sélection dans le terminal cliqué en dernier. Coller : Ctrl V, Ctrl Maj V ou clic droit.

## v0.5.0

**Nouveau**
- **claude.ai dans l'app** : claude.ai/code dans un onglet de la page Terminaux, un par compte Claude, chacun avec sa propre connexion. On y voit toutes les sessions Remote Control du compte, sur toutes les machines, même celles où le serveur n'est pas installé. Section « claude.ai » de la barre latérale (+ pour un autre compte), bouton « claude.ai » sur la page d'un compte connecté, ou « + » des onglets.

**Corrigé**
- Deux onglets sur deux sessions de la même machine montrent chacun la leur : chaque terminal a sa propre vue tmux, au lieu d'afficher tous la fenêtre choisie en dernier.

## v0.4.0

**Nouveau**
- **Explorateur de fichiers** des machines (SFTP par le même ssh que les terminaux ; WSL par `wsl.exe`) : naviguer, télécharger, envoyer (bouton ou glisser-déposer depuis le PC), renommer, supprimer, nouveau dossier. En onglet, ou à côté d'un terminal : il s'ouvre dans le dossier de la session Claude.
- **Redirections de ports** par SSH, sur la page d'une machine : un port de ce PC mène à un port de la machine (un site qui y tourne, par exemple). Démarrer, arrêter, ouvrir dans le navigateur, « au démarrage ».
- **Notes** dans la page Terminaux : en onglet ou à côté d'un terminal, enregistrées toutes seules, Ctrl S pour les mettre dans un fichier.
- **Onglets** : glisser un onglet dans un autre (ou sur le côté d'un terminal) ; renommer (double clic ou clic droit).
- **macOS** : l'app est construite pour Mac (Apple Silicon et Intel). Elle n'est pas signée par Apple : la première fois, clic droit sur l'app puis « Ouvrir ».

**Amélioré**
- Barre latérale : icônes devant les pages, icône du mode de connexion d'une machine, et une version réduite aux icônes.
- Tableau de bord : les mêmes actions sur les sessions que sur la page d'un compte (redémarrer, arrêter, renommer, transférer).
- Paramètres : titres de section plus visibles ; à l'ouverture, reprendre les onglets ou commencer sans terminal.
- Icône de l'app en orange.

**Corrigé**
- Ce qu'un programme copie dans un terminal (le « c pour copier » de Claude, tmux, vim) arrive dans le presse-papiers.
- Le clavier revient au terminal actif quand on revient dans l'app, même en cliquant à côté.
- Les connexions ssh de l'app s'arrêtent avant l'installation d'une mise à jour.

**Serveur** : Claude Manager attend le serveur 0.11.0-cm.5 (construit aussi pour macOS ; le service WSL reçoit un PATH correct). Les machines plus anciennes montrent le badge « màj serveur ».

## v0.3.0

**Nouveau**
- **Terminaux dans l'app** : onglets, partagés entre plusieurs terminaux (de machines différentes si on veut), à réarranger en glissant ; police réglable (Ctrl + / Ctrl −), clic droit, clic milieu pour fermer.
- **WSL** : créer une distribution pour Claude et y installer le serveur depuis l'app ; l'app ne démarre jamais une distribution arrêtée toute seule (bouton « Démarrer »).
- **Tableau de bord** (ex-« Remote Control ») : les sessions par machine ou par compte Claude.
- **Icônes de machine** et **couleurs de compte** à choisir depuis la barre latérale.
- **Transférer une session** vers un autre compte de la même machine.
- **Désinstaller le serveur** d'une machine, en demandant pour chaque dépendance installée.

**Amélioré**
- L'état de Claude (travaille, attend ta réponse, a fini) vient du serveur, et apparaît sur les onglets ; un onglet clignote quand Claude y a fini.
- La fenêtre, la page et les onglets de terminaux reviennent à la réouverture.
- Usage : un même compte Claude branché sur plusieurs machines n'a plus qu'une carte de limites.
- Alertes en badges cliquables sur les machines et les sessions.
- Paramètres des terminaux : où ouvrir le terminal d'une session, et reprendre l'onglet déjà ouvert.
