#!/usr/bin/env bash
# Prépare une machine Linux pour Claude Manager, en une fois :
#   curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | bash
#
# Deux questions d'abord (sauf si les variables ci-dessous y répondent) :
#   - un utilisateur dédié, sans sudo, pour faire tourner Claude ?
#   - comment l'app joindra la machine : Tailscale, réseau local, ou SSH seulement ?
# Puis :
# 1. tmux (3.0+) et curl
# 2. l'utilisateur dédié, s'il est choisi
# 3. Tailscale et la connexion à ton Tailnet (mode Tailscale), ou le pare-feu (réseau local)
# 4. Claude Code
# 5. remote-control-conductor-server, la version de Claude Manager (vérifiée par SHA-256) ;
#    relancer le script met à jour un serveur plus ancien, sans couper les sessions
# 6. le réseau qu'il accepte, et son service systemd, qui tourne même déconnecté
# 7. un code d'appairage à coller dans Claude Manager
#
# Relancer le script ne refait que ce qui manque, garde le mode réseau déjà
# choisi (proposé par défaut), et donne un nouveau code.
#
# Ce qu'il installe lui-même est noté, pour scripts/uninstall-linux.sh : une
# clé par ligne dans /var/lib/claude-manager/installed (la machine) et
# ~/.claude-manager/installed (l'utilisateur). Ce qui était déjà là n'y est pas.
#
# Variables facultatives :
#   CM_NETWORK=tailscale|lan|ssh     le mode réseau, sans le demander
#   CM_USER=<nom>                    installer pour cet utilisateur (créé sans sudo s'il manque) ;
#                                    CM_USER=- : l'utilisateur qui lance le script, sans le demander
#   CM_SERVER_VERSION=v0.11.0-cm.6   version du serveur (celle que l'app connaît)
#   CM_NO_TAILSCALE=1                ancien nom de CM_NETWORK=lan
#   CM_WSL=1                         lancé par l'app dans une distribution WSL de ce PC
#   CM_LOCAL=1                       lancé par l'app sur le PC où elle tourne
#   CM_PORT=7443                     le port du serveur (en WSL, un par distribution)

# Le port du serveur.
CM_PORT="${CM_PORT:-7443}"
[[ "$CM_PORT" =~ ^[0-9]{4,5}$ ]] || { echo "CM_PORT=$CM_PORT : un numéro de port." >&2; exit 1; }

# Tout est dans des fonctions, main appelé à la dernière ligne : un
# téléchargement coupé en route n'exécute rien.
main() {
  set -euo pipefail
  [[ "$(uname -s)" == "Linux" ]] || fail "ce script est pour Linux."
  if [[ "${CM_STAGE:-}" == "user" ]]; then
    user_stage
  else
    admin_stage
  fi
}

# ---- Ce qui demande sudo, sous l'utilisateur qui lance le script ----
admin_stage() {
  SUDO=""
  if [[ "$(id -u)" -ne 0 ]]; then
    command -v sudo >/dev/null || fail "sudo est nécessaire pour installer les paquets."
    SUDO="sudo"
    say "Ton mot de passe peut être demandé (sudo)."
  fi

  # ---- Les questions ----
  local user network
  user="$(choose_user)"
  local user_home
  user_home="$(getent passwd "$user" 2>/dev/null | cut -d: -f6 || true)"
  [[ -n "$user_home" ]] || user_home="/home/$user"
  local before="" config="$user_home/.config/remote-control-conductor-server/config.toml"
  if [[ -r "$config" ]]; then
    before="$(config_mode <"$config")"
  elif $SUDO test -f "$config" 2>/dev/null; then
    before="$($SUDO cat "$config" | config_mode)"
  fi
  network="$(choose_network "$before")"
  [[ "$user" == "root" ]] && warn "Les sessions Claude tourneront en root. Un utilisateur dédié est préférable."

  # ---- 1. tmux et curl ----
  step "tmux"
  record_machine
  if ! command -v curl >/dev/null; then
    pkg_install curl
    record_machine pkg:curl
  fi
  if ! tmux_ok; then
    local had_tmux=""
    command -v tmux >/dev/null && had_tmux=1
    pkg_install tmux
    tmux_ok || fail "tmux $(tmux -V 2>/dev/null || echo absent) : il faut tmux 3.0 ou plus récent."
    [[ -n "$had_tmux" ]] || record_machine tmux
  fi
  ok "$(tmux -V)"

  # ---- 2. L'utilisateur (avant Tailscale, qui le nomme opérateur) ----
  if [[ "$user" != "$(id -un)" ]]; then
    step "Utilisateur $user"
    if ! id "$user" >/dev/null 2>&1; then
      command -v useradd >/dev/null || fail "useradd introuvable : crée l'utilisateur $user à la main, puis relance."
      $SUDO useradd --create-home --shell /bin/bash "$user"
      record_machine "user:$user"
      user_home="$(getent passwd "$user" | cut -d: -f6)"
      ok "créé, sans sudo et sans mot de passe (connexion par clé SSH)"
    else
      ok "existe déjà"
    fi
    share_ssh_keys "$user" "$user_home"
  fi
  # ---- 3. Le réseau ----
  step "Réseau : $(network_name "$network")"
  case "$network" in
    tailscale)
      if ! command -v tailscale >/dev/null; then
        curl -fsSL https://tailscale.com/install.sh | sh
        record_machine tailscale
      fi
      if ! tailscale ip -4 >/dev/null 2>&1; then
        say "Connexion de la machine à ton Tailnet : ouvre le lien qui va s'afficher."
        $SUDO tailscale up
      fi
      ok "Tailscale $(tailscale ip -4 2>/dev/null | head -1)"
      # L'app pourra régler Tailscale (son SSH, par exemple) sans sudo.
      local operator
      operator="$($SUDO tailscale debug prefs 2>/dev/null | sed -n 's/.*"OperatorUser": *"\([^"]*\)".*/\1/p' || true)"
      if $SUDO tailscale set --operator="$user" >/dev/null 2>&1; then
        [[ "$operator" == "$user" ]] || record_machine "operator:$user"
        ok "$user peut régler Tailscale (opérateur)"
      else
        warn "impossible de faire de $user l'opérateur de Tailscale (version trop ancienne ?)."
      fi
      ;;
    lan)
      local subnets
      subnets="$(lan_subnets)"
      [[ -n "$subnets" ]] || fail "aucun réseau local trouvé (10.x, 172.16-31.x, 192.168.x). Choisis un autre mode."
      ok "réseaux acceptés : $(echo "$subnets" | paste -sd ' ' -)"
      open_firewall "$subnets"
      ;;
    ssh)
      ok "aucun port ouvert : le serveur n'écoute que sur la machine elle-même"
      ;;
  esac

  if command -v loginctl >/dev/null; then
    if [[ "$(loginctl show-user "$user" -p Linger --value 2>/dev/null)" != "yes" ]]; then
      $SUDO loginctl enable-linger "$user"
      record_machine "linger:$user"
    fi
  fi

  # ---- La suite, sous l'utilisateur choisi ----
  if [[ "$user" == "$(id -un)" ]]; then
    CM_NETWORK="$network" user_stage
  else
    # Ce script-ci (ses fonctions), pas un nouveau téléchargement.
    { declare -p CM_PORT NOT_LAN; declare -f; echo main; } | as_user "$user" "$user_home" \
      CM_STAGE=user CM_NETWORK="$network" CM_SERVER_VERSION="${CM_SERVER_VERSION:-}" CM_ADMIN="$(id -un)" CM_WSL="${CM_WSL:-}" CM_LOCAL="${CM_LOCAL:-}"
  fi
}

# ---- Sous l'utilisateur qui fera tourner Claude : rien ne demande sudo ----
user_stage() {
  cd "$HOME"
  local network="${CM_NETWORK:-tailscale}"
  local server_version="${CM_SERVER_VERSION:-}"
  server_version="${server_version:-v0.11.0-cm.6}"
  # Le fork de Claude Manager (github.com/marcusadolfsson/remote-control-cli-servers
  # et ce que l'app y ajoute).
  local server_repo="https://github.com/Leizar06001/remote-control-cli-servers"
  local server_name="remote-control-conductor-server"
  local bin_dir="$HOME/.local/bin"
  export PATH="$bin_dir:$PATH"

  local arch
  arch="$(uname -m)"
  case "$arch" in
    x86_64 | aarch64) ;;
    arm64) arch="aarch64" ;;
    *) fail "architecture $arch non prise en charge (x86_64 ou aarch64)." ;;
  esac

  # ---- 4. Claude Code ----
  step "Claude Code ($(id -un))"
  record_user
  if ! command -v claude >/dev/null; then
    curl -fsSL https://claude.ai/install.sh | bash
    command -v claude >/dev/null || fail "Claude Code ne s'est pas installé."
    record_user claude
  fi
  ok "$(claude --version 2>/dev/null || echo claude) ($(command -v claude))"

  # ---- 5. Le serveur ----
  step "$server_name $server_version"
  local current=""
  if command -v "$server_name" >/dev/null; then
    current="$("$server_name" --version 2>/dev/null | awk '{print $NF}')"
  fi
  if [[ "v${current#v}" != "$server_version" ]]; then
    local asset="$server_name-$arch-linux"
    local url="$server_repo/releases/download/$server_version/$asset"
    local tmp
    tmp="$(mktemp -d)"
    # shellcheck disable=SC2064 # le dossier est fixé maintenant, voulu.
    trap "rm -rf '$tmp'" EXIT
    curl -fsSL "$url" -o "$tmp/$asset"
    curl -fsSL "$url.sha256" -o "$tmp/$asset.sha256"
    local expected actual
    expected="$(awk '{print $1}' "$tmp/$asset.sha256")"
    actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')"
    [[ -n "$expected" && "$expected" == "$actual" ]] || fail "le binaire téléchargé ne correspond pas à son SHA-256."
    mkdir -p "$bin_dir"
    install -m 0755 "$tmp/$asset" "$bin_dir/$server_name"
  fi
  ok "$("$server_name" --version)"

  # ~/.local/bin dans le PATH des prochaines connexions.
  if ! grep -qs '.local/bin' "$HOME/.profile"; then
    printf '\n# Ajouté par Claude Manager\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$HOME/.profile"
  fi

  # Le Claude Code déjà installé (~/.claude) apparaît comme le compte
  # « default », avec ses sessions. Le serveur ne le montre que si
  # include_default est à true (question que pose `setup`).
  local config_file="${XDG_CONFIG_HOME:-$HOME/.config}/$server_name/config.toml"
  if [[ -d "$HOME/.claude" ]] && ! grep -qs '^[[:space:]]*include_default' "$config_file"; then
    mkdir -p "$(dirname "$config_file")"
    # En tête du fichier : une clé de premier niveau doit précéder toute [table].
    { echo "include_default = true"; cat "$config_file" 2>/dev/null || true; } >"$config_file.tmp"
    mv "$config_file.tmp" "$config_file"
    ok "~/.claude visible comme compte « default »"
  fi

  # ---- 6. Réseau et service ----
  step "Service"
  case "$network" in
    tailscale) set_network_config "$config_file" "" "" ;;
    lan) set_network_config "$config_file" "" "$(lan_subnets | allow_list)" ;;
    ssh) set_network_config "$config_file" "127.0.0.1:$CM_PORT" "" ;;
  esac
  ok "n'accepte que : $(network_reach "$network")"
  # `systemctl --user` a besoin de la session systemd de l'utilisateur.
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [[ -S "$XDG_RUNTIME_DIR/bus" ]] && break
    sleep 1
  done
  export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
  # Installe ou redémarre le service : il relit sa configuration.
  "$server_name" install-service
  ok "service installé et démarré, même quand personne n'est connecté"

  "$server_name" doctor || warn "doctor signale un problème ci-dessus."

  # ---- 7. Appairage ----
  step "Appairage"
  local hosts=()
  if [[ "$network" == "lan" ]]; then
    local address
    while read -r address; do
      [[ -n "$address" ]] && hosts+=(--host "$address")
    done < <(lan_addresses)
  fi
  if [[ "${CM_WSL:-}" == "1" ]]; then
    say "Retourne dans Claude Manager : « Appairer » est apparu à côté de cette"
    say "distribution. Tu peux fermer cette fenêtre."
    return
  fi
  if [[ "${CM_LOCAL:-}" == "1" ]]; then
    say "Retourne dans Claude Manager : « Appairer ce PC » est apparu dans la"
    say "fenêtre d'appairage. Tu peux fermer cette fenêtre."
    return
  fi
  "$server_name" pair ${hosts[@]+"${hosts[@]}"}
  echo
  say "Dans Claude Manager : « + Appairer une machine », colle le code ci-dessus"
  say "et vérifie que l'empreinte du certificat est la même."
  say "Le code vaut 10 minutes. Expiré ? Relance simplement le même lien."
  case "$network" in
    lan) say "L'app joindra la machine depuis ton réseau local seulement." ;;
    ssh)
      say "Mode SSH seulement : dans la fenêtre d'appairage, coche « Par un tunnel SSH »"
      say "et indique $(id -un)@<l'adresse de cette machine pour ssh> ($(id -un)@$(hostname))."
      say "Ta clé SSH doit déjà ouvrir ce compte : l'app ouvre le tunnel sans mot de passe."
      ;;
  esac
  if [[ -n "${CM_ADMIN:-}" ]]; then
    say "Dans l'app, l'utilisateur SSH de cette machine est $(id -un)."
  fi
}

# ---- Les questions ----

# Un terminal pour poser les questions (le script lui-même arrive par un tuyau).
has_tty() {
  { exec 3</dev/tty; } 2>/dev/null || return 1
  exec 3<&-
}

# Lit une réponse au clavier. Rien quand il n'y a pas de terminal : la
# valeur par défaut s'applique.
ask() {
  local answer=""
  if { exec 3</dev/tty; } 2>/dev/null; then
    printf '%s' "$1" >/dev/tty
    read -r answer <&3 || true
    exec 3<&-
  fi
  printf '%s' "$answer"
}

# L'utilisateur qui fera tourner Claude, sur la sortie.
choose_user() {
  local me
  me="$(id -un)"
  if [[ "${CM_USER:-}" == "-" ]]; then
    echo "$me"
    return
  fi
  if [[ -n "${CM_USER:-}" ]]; then
    valid_user "$CM_USER" || fail "CM_USER=$CM_USER : un nom d'utilisateur en minuscules, chiffres, - ou _."
    echo "$CM_USER"
    return
  fi
  # Sans terminal, rien n'est créé sans qu'on l'ait demandé (CM_USER).
  if ! has_tty; then
    echo "$me"
    return
  fi
  local default="n" prompt="[o/N]"
  [[ "$me" == "root" ]] && default="o" && prompt="[O/n]"
  {
    echo
    echo "Utilisateur dédié ?"
    echo "  Les sessions Claude ont les droits de l'utilisateur qui les fait tourner."
    echo "  Un utilisateur dédié, sans sudo, limite ce que Claude (ou quelqu'un qui"
    echo "  prendrait la main sur l'app) peut faire ici : ni tes fichiers, ni"
    echo "  l'administration de la machine. Il se connecte par clé SSH seulement."
  } 2>/dev/null >/dev/tty || true
  local answer
  answer="$(ask "  Utiliser un utilisateur dédié ? $prompt ")"
  answer="${answer:-$default}"
  if [[ "$answer" != [oOyY]* ]]; then
    echo "$me"
    return
  fi
  local name
  while :; do
    name="$(ask "  Son nom [claude] : ")"
    name="${name:-claude}"
    valid_user "$name" && break
    echo "  Minuscules, chiffres, - ou _, 32 caractères au plus." >/dev/tty
  done
  echo "$name"
}

valid_user() {
  [[ "$1" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]
}

# Le mode réseau, sur la sortie. $1 : celui d'avant, proposé par défaut.
choose_network() {
  local before="$1" chosen="${CM_NETWORK:-}"
  [[ -z "$chosen" && "${CM_NO_TAILSCALE:-}" == "1" ]] && chosen="lan"
  if [[ -n "$chosen" ]]; then
    case "$chosen" in
      tailscale | lan | ssh) echo "$chosen" ;;
      *) fail "CM_NETWORK=$chosen : tailscale, lan ou ssh." ;;
    esac
    return
  fi
  local default="${before:-tailscale}"
  local number=1
  [[ "$default" == "lan" ]] && number=2
  [[ "$default" == "ssh" ]] && number=3
  {
    echo
    echo "Comment Claude Manager joindra cette machine ?"
    echo "  1) Tailscale (recommandé)"
    echo "     Seuls les appareils de ton Tailnet, un réseau privé chiffré, peuvent"
    echo "     joindre le serveur, de chez toi comme d'ailleurs. Tailscale est installé."
    echo "  2) Réseau local"
    echo "     Seuls les appareils de ton réseau local (ta box, ton bureau) peuvent le"
    echo "     joindre, rien depuis Internet. Rien à installer, mais l'app ne marche"
    echo "     que sur ce réseau."
    echo "  3) SSH seulement"
    echo "     Aucun port ouvert : l'app passe par SSH, qui doit déjà marcher. Le plus"
    echo "     fermé."
    echo "  Dans tous les cas : un code d'appairage pour se connecter, et tout en TLS."
    [[ -n "$before" ]] && echo "  Mode actuel : $number) $(network_name "$before")."
  } 2>/dev/null >/dev/tty || true
  local answer
  while :; do
    answer="$(ask "  Ton choix [$number] : ")"
    case "${answer:-$number}" in
      1) echo tailscale && return ;;
      2) echo lan && return ;;
      3) echo ssh && return ;;
    esac
    echo "  1, 2 ou 3." >/dev/tty
  done
}

network_name() {
  case "$1" in
    tailscale) echo "Tailscale" ;;
    lan) echo "réseau local" ;;
    ssh) echo "SSH seulement" ;;
  esac
}

network_reach() {
  case "$1" in
    tailscale) echo "ton Tailnet, WireGuard et la machine elle-même" ;;
    lan) echo "ton réseau local ($(lan_subnets | paste -sd ' ' -)) et la machine elle-même" ;;
    ssh) echo "la machine elle-même (127.0.0.1:$CM_PORT), par SSH" ;;
  esac
}

# ---- Le réseau ----

# Le mode d'une configuration (sur l'entrée) : ssh si le serveur n'écoute que
# sur la machine, lan si elle liste ses réseaux, tailscale sinon (le défaut).
config_mode() {
  awk '
    /^[[:space:]]*\[/ { exit }
    /^[[:space:]]*listen[[:space:]]*=/ && /127\.0\.0\.1|localhost|::1/ { ssh = 1 }
    /^[[:space:]]*allow_from[[:space:]]*=/ { allow = 1 }
    END { if (ssh) print "ssh"; else if (allow) print "lan"; else print "tailscale" }'
}

# Les interfaces qui ne sont pas le réseau local : conteneurs, VPN, ponts.
NOT_LAN='^(docker|br-|veth|virbr|tailscale|wg|lxc|lxd|cni|flannel|vmnet|vboxnet|zt|tun|tap)'

# Les réseaux locaux (IPv4 privés) des interfaces, un par ligne. $1 : la
# sortie de `ip -4 route show proto kernel scope link`, pour les tests.
lan_subnets() {
  local routes="${1-$(ip -4 route show proto kernel scope link 2>/dev/null || true)}"
  printf '%s\n' "$routes" | awk -v skip="$NOT_LAN" '
    {
      dev = ""
      for (i = 2; i < NF; i++) if ($i == "dev") dev = $(i + 1)
      if (dev ~ skip) next
      if ($1 ~ /^10\./ || $1 ~ /^192\.168\./ || $1 ~ /^172\.(1[6-9]|2[0-9]|3[01])\./) print $1
    }' | sort -u
}

# Les adresses de la machine sur ces réseaux, un par ligne. $1 : la sortie
# de `ip -o -4 addr show scope global`, pour les tests.
lan_addresses() {
  local addresses="${1-$(ip -o -4 addr show scope global 2>/dev/null || true)}"
  printf '%s\n' "$addresses" | awk -v skip="$NOT_LAN" '
    {
      if ($2 ~ skip) next
      split($4, parts, "/")
      ip = parts[1]
      if (ip ~ /^10\./ || ip ~ /^192\.168\./ || ip ~ /^172\.(1[6-9]|2[0-9]|3[01])\./) print ip
    }' | sort -u
}

# Les réseaux (sur l'entrée) en liste TOML, avec la machine elle-même.
allow_list() {
  local list="" net
  while read -r net; do
    [[ -n "$net" ]] && list+="\"$net\", "
  done
  printf '%s"127.0.0.0/8", "::1/128"' "$list"
}

# Écrit `listen` et `allow_from` en tête de la configuration ($2, $3 : leurs
# valeurs, vide pour le défaut du serveur) et retire les anciens, même sur
# plusieurs lignes. Le reste du fichier ne change pas.
set_network_config() {
  local file="$1" listen="$2" allow="$3"
  mkdir -p "$(dirname "$file")"
  {
    if [[ -n "$listen" ]]; then printf 'listen = "%s"\n' "$listen"; fi
    if [[ -n "$allow" ]]; then printf 'allow_from = [%s]\n' "$allow"; fi
    if [[ -f "$file" ]]; then
      awk '
        /^[[:space:]]*\[/ { table = 1 }
        !table && skipping { if ($0 ~ /\]/) skipping = 0; next }
        !table && /^[[:space:]]*(listen|allow_from)[[:space:]]*=/ {
          if ($0 ~ /=[[:space:]]*\[/ && $0 !~ /\]/) skipping = 1
          next
        }
        { print }' "$file"
    fi
  } >"$file.tmp"
  mv "$file.tmp" "$file"
}

# Le pare-feu (ufw), s'il est actif : le port, pour le réseau local seulement.
open_firewall() {
  if command -v ufw >/dev/null && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
    local net said
    while read -r net; do
      [[ -n "$net" ]] || continue
      said="$($SUDO env LC_ALL=C ufw allow from "$net" to any port "$CM_PORT" proto tcp 2>&1)"
      # « Skipping adding existing rule » : elle y était déjà.
      [[ "$said" == *Skipping* ]] || record_machine "ufw:allow from $net to any port $CM_PORT proto tcp"
    done <<<"$1"
    ok "pare-feu (ufw) : port $CM_PORT ouvert au réseau local"
  elif command -v firewall-cmd >/dev/null && $SUDO firewall-cmd --state >/dev/null 2>&1; then
    warn "firewalld est actif : ouvre le port $CM_PORT/tcp à ton réseau local."
  fi
}

# ---- L'utilisateur dédié ----

# Lui donne les clés SSH de l'utilisateur qui installe, si celui-ci veut :
# l'app pourra s'y connecter comme à lui.
share_ssh_keys() {
  local user="$1" home="$2" keys="$HOME/.ssh/authorized_keys"
  [[ -s "$keys" ]] || {
    say "Pour que l'app s'y connecte en SSH, ajoute ta clé dans $home/.ssh/authorized_keys."
    return 0
  }
  local answer
  answer="$(ask "  Autoriser pour $user les mêmes clés SSH que $(id -un) ? [O/n] ")"
  [[ "${answer:-o}" == [oOyY]* ]] || return 0
  local dest="$home/.ssh/authorized_keys"
  $SUDO install -d -m 700 -o "$user" -g "$(id -gn "$user")" "$home/.ssh"
  # Sans doublons, dans l'ordre.
  { $SUDO cat "$dest" 2>/dev/null || true; cat "$keys"; } | awk 'NF && !seen[$0]++' | $SUDO tee "$dest.tmp" >/dev/null
  $SUDO install -m 600 -o "$user" -g "$(id -gn "$user")" "$dest.tmp" "$dest"
  $SUDO rm -f "$dest.tmp"
  ok "mêmes clés SSH que $(id -un)"
}

# Lance bash sous $1 (dossier personnel $2), le script sur l'entrée, avec
# les variables qui suivent.
as_user() {
  local user="$1" home="$2"
  shift 2
  if command -v sudo >/dev/null; then
    sudo -H -u "$user" env "$@" bash -s
  else
    runuser -u "$user" -- env HOME="$home" USER="$user" LOGNAME="$user" "$@" bash -s
  fi
}

# ---- Ce que le script installe lui-même ----

# Note la clé $1 pour la machine, sans doublon (sans clé : crée le fichier,
# signe que ce qui n'y est pas était déjà là).
record_machine() {
  local file="${CM_RECORD_DIR:-/var/lib/claude-manager}/installed"
  $SUDO mkdir -p "$(dirname "$file")"
  $SUDO touch "$file"
  if [[ -n "${1:-}" ]] && ! $SUDO grep -qxF -- "$1" "$file"; then
    printf '%s\n' "$1" | $SUDO tee -a "$file" >/dev/null
  fi
}

# Pareil pour l'utilisateur, sans sudo.
record_user() {
  local file="$HOME/.claude-manager/installed"
  mkdir -p "$HOME/.claude-manager"
  touch "$file"
  if [[ -n "${1:-}" ]] && ! grep -qxF -- "$1" "$file"; then
    printf '%s\n' "$1" >>"$file"
  fi
}

# ---- Outils ----

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
say() { printf '  %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1" >&2; }
fail() {
  printf '\n\033[31mErreur :\033[0m %s\n' "$1" >&2
  exit 1
}

tmux_ok() {
  command -v tmux >/dev/null || return 1
  local major
  major="$(tmux -V | grep -oE '[0-9]+' | head -1)"
  [[ -n "$major" && "$major" -ge 3 ]]
}

pkg_install() {
  if command -v apt-get >/dev/null; then
    $SUDO apt-get update -qq
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  elif command -v dnf >/dev/null; then
    $SUDO dnf install -y -q "$@"
  elif command -v yum >/dev/null; then
    $SUDO yum install -y -q "$@"
  elif command -v pacman >/dev/null; then
    $SUDO pacman -Sy --noconfirm --needed "$@"
  elif command -v zypper >/dev/null; then
    $SUDO zypper --non-interactive install "$@"
  elif command -v apk >/dev/null; then
    $SUDO apk add "$@"
  else
    fail "gestionnaire de paquets inconnu : installe $* à la main, puis relance."
  fi
}

# CM_SOURCE_ONLY=1 : les fonctions seulement, pour les tests.
[[ "${CM_SOURCE_ONLY:-}" == "1" ]] || main "$@"
