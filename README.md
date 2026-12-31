# Claude Manager

Une app de bureau (Tauri 2 + React ; Windows aujourd'hui, Linux et macOS ensuite) pour piloter,
depuis un seul endroit, les comptes et les sessions Claude Code de plusieurs machines Linux.

Côté Linux, l'app installe le serveur de
[remote-control-cli-servers](https://github.com/marcusadolfsson/remote-control-cli-servers)
(`remote-control-conductor-server`), dans [son fork](https://github.com/Leizar06001/remote-control-cli-servers),
qui suit l'original et y ajoute ce dont l'app a besoin (versions `-cm.N`). Cette app en est un client, comme l'app Mac
[remote-control-conductor](https://github.com/marcusadolfsson/remote-control-conductor), dont
elle reprend la partie « machines distantes ».

## Ce que fait l'app

- **Machines** : appairage par code (avec vérification de l'empreinte du certificat), renommer,
  retirer, infos (versions de Claude Code et tmux), suffixe Remote Control, état (disque, mémoire,
  charge).
- **Comptes** : créer, renommer, supprimer, couleur ; se connecter (la page Claude s'ouvre dans ton
  navigateur et tu recolles le code), se déconnecter, changer de compte en gardant les sessions ;
  modèle et effort des nouvelles sessions (comme `/model` et `/effort`). « Opus · dernière version »
  (et Fable, Sonnet, Haiku) suit les nouveaux modèles dès que Claude Code les connaît ; « Autre
  modèle… » fixe une version. L'effort vaut pour tous les modèles.
- **Sessions** : liste en direct, nouvelle session dans un dossier choisi sur la machine, reprendre,
  arrêter, redémarrer (et « tout redémarrer » après une mise à jour de Claude Code), renommer,
  archiver ; ouvrir sur claude.ai ou dans l'app Claude. Un clic sur une session ouvre sa fenêtre
  (ou SSH, au choix).
- **Fenêtre tmux** : voir l'écran d'une session et taper dedans (tes messages, la zone de saisie, les outils,
  les diffs et les questions en couleur), ou l'ouvrir en SSH dans un terminal. Quand la connexion tombe, la
  fenêtre se reconnecte toute seule (la session continue dans tmux sur la machine).
- **Serveurs Remote Control** : démarrer dans un dossier, arrêter, ouvrir leur page claude.ai.
- **Archives** : restaurer, supprimer.
- **Vue Remote Control** : toutes les sessions connectées, sur toutes les machines, par compte.
- **claude.ai dans l'app** : claude.ai/code dans un onglet de la page Terminaux, un par compte Claude, chacun
  avec sa propre connexion et sa couleur. Il montre toutes les sessions Remote Control du compte, même sur des
  machines sans le serveur. La connexion, et la vérification de l'appareil quand le compte l'exige, se font dans
  une fenêtre à part qui se ferme ensuite toute seule. La connexion Google peut y être refusée par Google : se
  connecter par e-mail.
- **Usage** : limites du forfait de chaque compte (session de 5 h, semaine ; % utilisé et
  réinitialisation, comme `/usage`), et tokens consommés par jour, compte et session.
- **Favoris** : un dossier où démarrer une session en un clic.
- **Suivi de Claude** : « Claude travaille », « a fini », « attend ta réponse » sur chaque session, le nombre de
  sessions qui t'attendent dans la barre latérale. Un petit hook installé par l'app dans chaque compte
  (Paramètres → Suivi de Claude) le dit à l'app ; tes autres hooks sont conservés.
- **Notifications** quand Claude a fini ou attend ta réponse, quand une session s'arrête ou perd Remote Control.
- **Palette** <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> sur Mac) et raccourcis clavier.
- **SSH** : utilisateur et clé par machine, création d'une clé et installation sur la machine (le
  mot de passe n'est demandé qu'une fois).

L'usage, les limites, l'état des machines et le modèle/effort passent par SSH (par clé) et
demandent `python3` sur la machine : le serveur ne les fournit pas.

Pas encore repris : le déplacement d'une session entre comptes (et la fusion des mémoires), le
serveur MCP.

## Installer une machine Linux

Sur chaque machine (x86_64 ou arm64, avec systemd), une seule commande :

```sh
curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | bash
```

Le script ([scripts/install-linux.sh](scripts/install-linux.sh)) pose d'abord deux questions :

- **Comment l'app joindra la machine.**
  - **Tailscale** (recommandé) : seuls les appareils de ton Tailnet peuvent joindre le serveur, de
    partout. Le script installe Tailscale et connecte la machine (ouvre le lien qu'il affiche) ; le
    PC doit être sur le même Tailnet.
  - **Réseau local** : seuls les appareils de ton réseau local, rien depuis Internet. Le pare-feu
    (ufw) est ouvert à ce réseau seulement.
  - **SSH seulement** : aucun port ouvert, l'app passe par un tunnel SSH.
- **Un utilisateur dédié**, sans sudo ni mot de passe, pour faire tourner Claude : il ne touche ni à
  tes fichiers ni à l'administration de la machine. Il peut reprendre tes clés SSH.

Il installe ensuite tmux, Claude Code et le serveur (le fork de Claude Manager, vérifié par SHA-256),
le service, qui tourne même déconnecté, et affiche à la fin un code d'appairage. Colle ce code dans
**+ Appairer une machine**. Relancer la commande ne refait que ce qui manque, propose le mode
réseau déjà choisi, met le serveur à jour sans couper les sessions, et donne un nouveau code.
Sans terminal, `CM_NETWORK=tailscale|lan|ssh` et `CM_USER=<nom>` répondent aux questions.

**Sans sudo** (un compte qui n'administre pas la machine, une VM en rootless…) : la même commande le
voit et installe tout dans ton compte, sans rien changer à la machine. Si tmux manque, elle prend le
paquet de la distribution (dnf ou apt) et le déballe dans `~/.local`. Le mode réseau est alors SSH ou
réseau local (Tailscale demande sudo, sauf s'il tourne déjà). Pour que le serveur tourne même
déconnecté, il faut le « linger ». Le script le demande lui-même, ce qui marche depuis la console de
la machine. Depuis SSH, il dit quoi faire.

**Le PC où tourne l'app** (Linux) : dans **+ Appairer une machine**, « Installer sur ce PC » lance le même
script pour ton utilisateur, serveur joignable seulement depuis ce PC, puis « Appairer ce PC » l'appaire sans
code à recopier. Ses terminaux, ses fichiers et ses commandes tournent ensuite directement, sans SSH.

**Le Mac où tourne l'app** : pareil, sans la Session à distance de macOS. L'app n'y installe pas le serveur : une fois
`remote-control-conductor-server` dans `~/.local/bin` et lancé, « Appairer ce PC » apparaît dans **+ Appairer une
machine**. Un Mac déjà appairé par SSH (sur `127.0.0.1`) le devient avec **Appairer à nouveau**, sur sa page. L'app
trouve tmux et python3 dans Homebrew (`/opt/homebrew/bin`, `/usr/local/bin`). La mise à jour du serveur depuis l'app
marche sur les Mac Apple Silicon (pas d'Intel) et garde le PATH de son agent launchd.

Une machine déjà appairée dont le serveur a été réinstallé (ou dont l'app a perdu l'accès) : **Appairer à
nouveau**, sur sa page, avec un nouveau code ; elle garde son nom, son icône et ses réglages.

Pour SSH, l'utilisateur par défaut est le propriétaire du dossier personnel de la machine, et
tout se règle dans l'app (page de la machine, carte **Accès SSH**) : utilisateur, clé, et
**Installer la clé sur la machine** pour ne plus taper de mot de passe.

## Développer

Le frontend se construit dans WSL (Node), le Rust avec la toolchain Windows (MSVC).
`scripts\cargo.cmd` lance Cargo avec son cache et ses fichiers temporaires sur D: plutôt que C:.

```sh
# WSL
npm install            # le cache npm est dans .npm-cache (voir .npmrc)
npm run dev            # Vite sur http://localhost:1420
```

```bat
:: Windows, dans un autre terminal : l'app en dev, qui charge Vite
scripts\cargo.cmd run
```

## Construire l'exe

```sh
npm run build          # WSL : produit dist/
```

```bat
scripts\cargo.cmd build --release --features tauri/custom-protocol
```

L'exe est `src-tauri\target\release\claude-manager.exe` (il a besoin de WebView2, déjà présent
sous Windows 10/11). Les installeurs signés sont produits par la CI (voir plus bas).

## Releases et mises à jour

- **CI** (`.github/workflows/ci.yml`) : à chaque push sur `master`, build du frontend et tests Rust
  sous Linux et Windows.
- **Release** (`.github/workflows/release.yml`) : pousser un tag `vX.Y.Z` construit l'installeur
  Windows (NSIS) et les paquets Linux (AppImage, .deb), signe les mises à jour et publie la release
  avec son `latest.json`.
- **Dans l'app** : au démarrage, puis toutes les 6 h, l'app lit
  `releases/latest/download/latest.json` sur GitHub. Si une version plus récente existe, elle
  propose « Installer et redémarrer » en bas de la barre latérale. Bouton « Vérifier les mises à
  jour » pour forcer. Sous Linux, la mise à jour automatique ne marche qu'avec l'AppImage.

Pour sortir une version :

1. Changer `version` dans `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` et `package.json`.
2. `git commit`, puis `git tag vX.Y.Z && git push --follow-tags`.

### Signature

- **Mises à jour** (obligatoire) : clé minisign de Tauri. La clé publique est dans
  `tauri.conf.json`. La clé privée et son mot de passe vont dans les secrets GitHub
  `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. La perdre empêche toute
  mise à jour des apps déjà installées : garde-en une copie.
- **Installeur Windows** (facultatif) : avec un certificat de signature de code, mettre le `.pfx` en
  base64 dans `WINDOWS_CERTIFICATE` et son mot de passe dans `WINDOWS_CERTIFICATE_PASSWORD`. Sans
  lui, SmartScreen avertit au premier lancement.

## Où sont les données

- La liste des machines : `%APPDATA%\ClaudeManager\remote-hosts.json`.
- Le token de chaque machine : le Gestionnaire d'identifiants Windows
  (`claude-manager.remote-host`).

Licence des parties reprises : voir [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
