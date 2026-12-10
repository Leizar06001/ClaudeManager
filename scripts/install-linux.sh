#!/usr/bin/env bash
# Prépare une machine Linux pour Claude Manager, en une fois :
#   curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/install-linux.sh | bash
#
# 1. tmux (3.0+) et curl
# 2. Claude Code
# 3. Tailscale, et la connexion de la machine à ton Tailnet
# 4. remote-control-conductor-server, la version de Claude Manager (vérifiée par SHA-256) ;
#    relancer le script met à jour un serveur plus ancien, sans couper les sessions
# 5. son service systemd, qui tourne même déconnecté (lingering)
# 6. un code d'appairage à coller dans Claude Manager
#
# Relancer le script ne refait que ce qui manque, et donne un nouveau code.
#
# Variables facultatives :
#   CM_SERVER_VERSION=v0.11.0-cm.2   version du serveur (celle que l'app connaît)
#   CM_NO_TAILSCALE=1           ne pas installer ni connecter Tailscale

# Tout est dans main, appelé à la dernière ligne : un téléchargement coupé en
# route n'exécute rien.
main() {
  set -euo pipefail

  local server_version="${CM_SERVER_VERSION:-v0.11.0-cm.2}"
  # Le fork de Claude Manager (github.com/marcusadolfsson/remote-control-cli-servers
  # et ce que l'app y ajoute).
  local server_repo="https://github.com/Leizar06001/remote-control-cli-servers"
  local server_name="remote-control-conductor-server"
  local bin_dir="$HOME/.local/bin"

  export PATH="$bin_dir:$PATH"

  [[ "$(uname -s)" == "Linux" ]] || fail "ce script est pour Linux."

  local arch
  arch="$(uname -m)"
  case "$arch" in
    x86_64 | aarch64) ;;
    arm64) arch="aarch64" ;;
    *) fail "architecture $arch non prise en charge (x86_64 ou aarch64)." ;;
  esac

  SUDO=""
  if [[ "$(id -u)" -ne 0 ]]; then
    command -v sudo >/dev/null || fail "sudo est nécessaire pour installer les paquets."
    SUDO="sudo"
    say "Ton mot de passe peut être demandé (sudo)."
  else
    warn "Lancé en root : les sessions Claude tourneront en root. Un utilisateur normal est préférable."
  fi

  # ---- 1. tmux et curl ----
  step "tmux"
  if ! command -v curl >/dev/null; then
    pkg_install curl
  fi
  if ! tmux_ok; then
    pkg_install tmux
    tmux_ok || fail "tmux $(tmux -V 2>/dev/null || echo absent) : il faut tmux 3.0 ou plus récent."
  fi
  ok "$(tmux -V)"

  # ---- 2. Claude Code ----
  step "Claude Code"
  if ! command -v claude >/dev/null; then
    curl -fsSL https://claude.ai/install.sh | bash
    command -v claude >/dev/null || fail "Claude Code ne s'est pas installé."
  fi
  ok "$(claude --version 2>/dev/null || echo claude) ($(command -v claude))"

  # ---- 3. Tailscale ----
  step "Tailscale"
  if [[ "${CM_NO_TAILSCALE:-}" == "1" ]]; then
    say "Ignoré (CM_NO_TAILSCALE=1). Le serveur n'acceptera que Tailscale, WireGuard et la machine elle-même."
  else
    if ! command -v tailscale >/dev/null; then
      curl -fsSL https://tailscale.com/install.sh | sh
    fi
    if ! tailscale ip -4 >/dev/null 2>&1; then
      say "Connexion de la machine à ton Tailnet : ouvre le lien qui va s'afficher."
      $SUDO tailscale up
    fi
    ok "Tailscale $(tailscale ip -4 2>/dev/null | head -1)"
  fi

  # ---- 4. Le serveur ----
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

  # ---- 5. Le service ----
  step "Service"
  if command -v loginctl >/dev/null; then
    if [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != "yes" ]]; then
      $SUDO loginctl enable-linger "$(id -un)"
    fi
    ok "tourne même quand tu es déconnecté (lingering)"
  fi
  # `systemctl --user` a besoin de la session systemd de l'utilisateur.
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [[ -S "$XDG_RUNTIME_DIR/bus" ]] && break
    sleep 1
  done
  export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
  "$server_name" install-service
  ok "service installé et démarré"

  "$server_name" doctor || warn "doctor signale un problème ci-dessus."

  # ---- 6. Appairage ----
  step "Appairage"
  "$server_name" pair
  echo
  say "Dans Claude Manager : « + Appairer une machine », colle le code ci-dessus"
  say "et vérifie que l'empreinte du certificat est la même."
  say "Le code vaut 10 minutes. Expiré ? Relance simplement le même lien."
}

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

main "$@"
