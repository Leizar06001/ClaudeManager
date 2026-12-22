#!/usr/bin/env bash
# Retire de cette machine le serveur de Claude Manager, en une fois :
#   curl -fsSL https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/uninstall-linux.sh | bash
#
# Sous l'utilisateur du serveur, ou en administrateur pour tout pouvoir faire
# (pare-feu, linger, paquets, utilisateur dédié) :
#   curl -fsSL …/uninstall-linux.sh | sudo CM_USER=<l'utilisateur du serveur> bash
#
# Toujours, après une confirmation qui dit ce qui part :
#   - le service systemd du serveur, arrêté et retiré ;
#   - remote-control-conductor-server, sa configuration et ses données
#     (certificat TLS, appareils appairés) ;
#   - les hooks d'activité de Claude Manager dans les settings.json des
#     comptes, et ~/.claude-manager ;
#   - les règles de pare-feu et le linger que l'installation avait ajoutés.
# Puis une question par dépendance, Non par défaut : l'utilisateur dédié,
# Tailscale, tmux, Claude Code, les comptes (~/.claude-accounts), les clés SSH
# de l'app, les autres paquets. Elle dit si l'installation l'avait mis
# elle-même (elle le note : /var/lib/claude-manager/installed,
# ~/.claude-manager/installed), si c'était déjà là, ou si on ne sait pas.
#
# Relancer le script ne fait que ce qui reste.
#
# Variables facultatives :
#   CM_USER=<nom>      le serveur de cet utilisateur ; - : celui qui lance le script
#   CM_YES=1           sans la confirmation (nécessaire sans terminal)
#   CM_REMOVE=a,b      les dépendances à retirer, sans les questions : user,
#                      tailscale, tmux, claude, accounts, ssh-keys, packages ;
#                      CM_REMOVE= (vide) : aucune
#   CM_DRY_RUN=1       dit ce qu'il ferait, sans rien changer
#
# Pour l'app, une ligne par chose : cm:removed <chose>, cm:kept <chose>,
# cm:needs-root <chose> (gardée : il faut root), cm:failed <chose>,
# cm:removing tailscale (en cours à part : la connexion va couper) ; à la fin
# cm:done, ou cm:cancelled (confirmation refusée), ou cm:refused (sans
# terminal ni CM_YES=1).

SERVER="remote-control-conductor-server"
UNIT="$SERVER.service"
# Le nom du serveur avant que l'app ne soit renommée.
LEGACY="ai-profiles-server"
# Ce qui distingue les hooks de Claude Manager dans un settings.json.
HOOK_MARK="/.claude-manager/hook.sh"
# Les clés SSH que l'app crée : leur commentaire.
APP_KEY=' claude-manager@[A-Za-z0-9._-]*[[:space:]]*$'
SCRIPT_URL="https://raw.githubusercontent.com/Leizar06001/ClaudeManager/master/scripts/uninstall-linux.sh"
DEPENDENCIES="user tailscale tmux claude accounts ssh-keys packages"
# tmux installé sans sudo par install-linux.sh, sous le dossier personnel.
TMUX_HOME=".local/share/claude-manager/tmux"

# Tout est dans des fonctions, main appelé à la dernière ligne : un
# téléchargement coupé en route n'exécute rien.
main() {
  set -euo pipefail
  [[ "$(uname -s)" == "Linux" ]] || fail "ce script est pour Linux."
  case "${CM_STAGE:-}" in
    user) user_stage ;;
    inventory) inventory ;;
    *) admin_stage ;;
  esac
}

# ---- Sous l'utilisateur qui lance le script, root ou sudo si besoin ----
admin_stage() {
  ME="$(id -un)"
  SUDO="" ADMIN=0 SUDO_OK=""
  if [[ "$(id -u)" -eq 0 ]]; then
    ADMIN=1
  elif command -v sudo >/dev/null; then
    SUDO="sudo"
    if sudo -n true 2>/dev/null || id -nG | grep -qwE 'sudo|wheel|admin'; then
      ADMIN=1
    fi
  fi
  RECORDS="${CM_RECORD_DIR:-/var/lib/claude-manager}/installed"
  CHOSEN="" APPLICABLE="" NEEDS_ROOT=()
  check_remove_list
  dry && say "Essai (CM_DRY_RUN=1) : rien n'est changé, les commandes sont seulement affichées."

  # ---- Le serveur de qui ----
  load_records
  TARGET="$(choose_user)"
  TARGET_HOME=""
  if id "$TARGET" >/dev/null 2>&1; then
    TARGET_HOME="$(home_of "$TARGET")"
  fi
  if [[ "$TARGET" != "$ME" ]]; then
    [[ "$ADMIN" == 1 ]] || fail "le serveur est à $TARGET : lance ce script sous $TARGET, ou en administrateur :
  curl -fsSL $SCRIPT_URL | sudo CM_USER=$TARGET bash"
    need_admin || fail "il faut root (ou sudo) pour le serveur de $TARGET."
  fi

  # ---- Ce qu'il y a ----
  PATHS=() HOOKED=() USER_RECORDS=() USER_KNOWN=0 CM_DIR="" CLAUDE="" CLAUDE_OTHER="" TMUX_IN_HOME=""
  ACCOUNTS="" ACCOUNTS_N=0 APP_KEYS=0 SESSIONS=""
  local found="" kind value extra
  [[ -z "$TARGET_HOME" ]] || found="$(run_stage inventory)"
  while IFS=$'\t' read -r kind value extra; do
    case "$kind" in
      path) PATHS+=("$value") ;;
      cm) CM_DIR="$value" ;;
      hooks) HOOKED+=("$value") ;;
      claude) CLAUDE="$value" ;;
      claude-other) CLAUDE_OTHER="$value" ;;
      accounts) ACCOUNTS="$value" ACCOUNTS_N="$extra" ;;
      ssh-keys) APP_KEYS="$value" ;;
      tmux) SESSIONS="$value" ;;
      tmux-home) TMUX_IN_HOME="$value" ;;
      records) USER_KNOWN=1 ;;
      record) USER_RECORDS+=("$value") ;;
    esac
  done <<<"$found"

  step "Désinstaller le serveur de Claude Manager"
  say "Celui de l'utilisateur $TARGET${TARGET_HOME:+ ($TARGET_HOME)}."
  echo
  say "Toujours retiré :"
  local listed="" path key thing
  for path in ${PATHS[@]+"${PATHS[@]}"}; do
    item "$path" && listed=1
  done
  if [[ ${#HOOKED[@]} -gt 0 ]]; then
    item "les hooks d'activité de Claude Manager, dans ${#HOOKED[@]} settings.json" && listed=1
  fi
  [[ -z "$CM_DIR" ]] || { item "$CM_DIR" && listed=1; }
  for key in ${MACHINE[@]+"${MACHINE[@]}"}; do
    case "$key" in
      ufw:*) item "la règle de pare-feu ufw « ${key#ufw:} »" && listed=1 ;;
      "linger:$TARGET") item "le linger de $TARGET (ses services sans session ouverte)" && listed=1 ;;
      "operator:$TARGET")
        if command -v tailscale >/dev/null; then item "$TARGET comme opérateur de Tailscale" && listed=1; fi
        ;;
    esac
  done
  [[ -n "$listed" ]] || say "  rien : le serveur n'est pas, ou plus, là."
  if [[ -n "$SESSIONS" ]]; then
    say "Les sessions tmux en cours ($SESSIONS) continuent, jusqu'à ce qu'on les ferme."
  fi

  # ---- Les questions, puis la confirmation ----
  decide_dependencies
  if [[ -n "$CHOSEN" ]]; then
    echo
    say "Retiré aussi :"
    for thing in $CHOSEN; do item "$(dependency_name "$thing")"; done
  fi
  confirm

  # ---- Ce qui est à l'utilisateur ----
  if [[ -n "$TARGET_HOME" ]]; then
    local todo=""
    if ! chosen user; then
      for thing in claude accounts ssh-keys; do
        if chosen "$thing"; then todo+="$thing "; fi
      done
      if chosen tmux && [[ -n "$TMUX_IN_HOME" ]]; then todo+="tmux "; fi
    fi
    step "Le serveur ($TARGET)"
    run_stage user CM_DO="$todo" || warn "la partie de $TARGET s'est arrêtée en route (ci-dessus)."
  fi

  # ---- La machine ----
  step "La machine"
  for thing in ${NEEDS_ROOT[@]+"${NEEDS_ROOT[@]}"}; do
    echo "cm:needs-root $thing"
  done
  for thing in $APPLICABLE; do
    if ! chosen "$thing" && [[ " ${NEEDS_ROOT[*]-} " != *" $thing "* ]]; then echo "cm:kept $thing"; fi
  done
  remove_firewall_rules
  chosen user || remove_linger
  reset_operator
  if chosen tmux && [[ -z "$TMUX_IN_HOME" ]]; then remove_package tmux tmux tmux; fi
  if chosen packages; then
    local name
    for name in $(recorded_packages); do remove_package packages "pkg:$name" "$name"; done
  fi
  if chosen user; then remove_user; fi
  # En dernier : il peut couper cette connexion.
  if chosen tailscale; then remove_tailscale; fi
  tidy_records

  step "Fini"
  if dry; then
    ok "essai seulement : rien n'a changé."
  else
    ok "le serveur de Claude Manager est désinstallé."
  fi
  if [[ ${#NEEDS_ROOT[@]} -gt 0 ]]; then
    warn "gardé, il faut root : ${NEEDS_ROOT[*]}. En administrateur :"
    say "  curl -fsSL $SCRIPT_URL | sudo CM_USER=$TARGET bash"
  fi
  if chosen tailscale; then
    say "Retire aussi la machine de ta console Tailscale : https://login.tailscale.com/admin/machines"
  fi
  say "Dans Claude Manager, retire la machine de la liste."
  echo "cm:done"
}

# ---- Sous l'utilisateur du serveur : rien ne demande sudo ----
user_stage() {
  HOME="${HOME%/}"
  cd "$HOME" 2>/dev/null || return 0
  # `systemctl --user` a besoin de la session systemd de l'utilisateur.
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
  local todo=" ${CM_DO:-} " accounts dirs=()
  # Avant que la configuration, qui peut le déplacer, ne parte.
  accounts="$(accounts_dir)"

  stop_service
  discard server "$HOME/.local/bin/$SERVER"
  mapfile -t dirs < <(server_dirs config)
  discard config "${dirs[@]}"
  mapfile -t dirs < <(server_dirs state)
  discard data "${dirs[@]}"
  if [[ "$todo" == *" accounts "* ]]; then discard accounts "$accounts"; fi
  if [[ "$todo" == *" claude "* ]]; then
    discard claude "$HOME/.local/bin/claude" "$HOME/.local/share/claude" "$HOME/.local/state/claude" "$HOME/.cache/claude"
    if [[ -e "$HOME/.claude" || -e "$HOME/.claude.json" ]]; then
      say "Gardés : ~/.claude et ~/.claude.json (réglages, compte « default » et ses conversations)."
    fi
  fi
  if [[ "$todo" == *" ssh-keys "* ]]; then drop_app_keys; fi
  if [[ "$todo" == *" tmux "* ]]; then
    local launcher="$HOME/.local/bin/tmux"
    # Le lanceur seulement s'il est le nôtre.
    grep -qs "$TMUX_HOME" "$launcher" || launcher=""
    discard tmux "$HOME/$TMUX_HOME" ${launcher:+"$launcher"}
    rmdir "$HOME/.local/share/claude-manager" 2>/dev/null || true
  fi
  unhook "$accounts"
  tidy_profile
  return 0
}

# Ce qu'il y a chez l'utilisateur du serveur, une chose par ligne :
# <genre>\t<valeur>[\t<plus>].
inventory() {
  HOME="${HOME%/}"
  cd "$HOME" 2>/dev/null || return 0
  local path accounts keys
  while read -r path; do
    if [[ -e "$path" || -L "$path" ]]; then printf 'path\t%s\n' "$path"; fi
  done < <(server_paths)
  if [[ -d "$HOME/.claude-manager" ]]; then printf 'cm\t%s\n' "$HOME/.claude-manager"; fi
  accounts="$(accounts_dir)"
  while read -r path; do
    printf 'hooks\t%s\n' "$path"
  done < <(hooked_settings "$accounts")
  if [[ -e "$HOME/.local/bin/claude" || -L "$HOME/.local/bin/claude" || -d "$HOME/.local/share/claude" ]]; then
    printf 'claude\t%s\n' "$HOME/.local/bin/claude"
  else
    path="$(PATH="$HOME/.local/bin:$PATH" command -v claude || true)"
    if [[ -n "$path" ]]; then printf 'claude-other\t%s\n' "$path"; fi
  fi
  if [[ -d "$accounts" ]]; then
    printf 'accounts\t%s\t%s\n' "$accounts" "$(find "$accounts" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
  fi
  keys="$(app_keys_count)"
  if [[ "$keys" -gt 0 ]]; then printf 'ssh-keys\t%s\n' "$keys"; fi
  if [[ -x "$HOME/$TMUX_HOME/tmux" ]]; then printf 'tmux-home\t%s\n' "$HOME/$TMUX_HOME"; fi
  path="$(PATH="$HOME/.local/bin:$PATH" command -v tmux || true)"
  if [[ -n "$path" ]]; then
    path="$(PATH="$HOME/.local/bin:$PATH" tmux ls -F '#S' 2>/dev/null | paste -sd ' ' - || true)"
    if [[ -n "$path" ]]; then printf 'tmux\t%s\n' "$path"; fi
  fi
  if [[ -f "$HOME/.claude-manager/installed" ]]; then
    printf 'records\t\n'
    while read -r path; do
      if [[ -n "$path" ]]; then printf 'record\t%s\n' "$path"; fi
    done <"$HOME/.claude-manager/installed"
  fi
  return 0
}

# ---- Le serveur, chez son utilisateur ----

# Les chemins du serveur : unités systemd, binaire, configuration, données.
server_paths() {
  printf '%s\n' "$HOME/.config/systemd/user/$UNIT" "$HOME/.config/systemd/user/$LEGACY.service" \
    "$HOME/.local/bin/$SERVER"
  server_dirs config
  server_dirs state
}

# Les dossiers de configuration ($1 = config) ou de données (state) du
# serveur, noms d'avant compris, et ceux de XDG_*_HOME s'il le dit.
server_dirs() {
  local base="$HOME/.config" xdg="${XDG_CONFIG_HOME:-}"
  if [[ "$1" == state ]]; then
    base="$HOME/.local/state" xdg="${XDG_STATE_HOME:-}"
  fi
  printf '%s\n' "$base/$SERVER" "$base/$LEGACY"
  if [[ "$xdg" == /* && "${xdg%/}" != "$base" ]]; then
    printf '%s\n' "${xdg%/}/$SERVER" "${xdg%/}/$LEGACY"
  fi
}

# Le dossier des comptes : accounts_base dans la configuration, sinon
# ~/.claude-accounts.
accounts_dir() {
  local config="$HOME/.config/$SERVER/config.toml" base=""
  if [[ -r "$config" ]]; then
    base="$(awk '
      /^[[:space:]]*\[/ { exit }
      /^[[:space:]]*accounts_base[[:space:]]*=/ {
        value = $0
        sub(/^[^=]*=[[:space:]]*/, "", value)
        sub(/[[:space:]]*(#.*)?$/, "", value)
        gsub(/^["\047]|["\047]$/, "", value)
        print value
        exit
      }' "$config")"
  fi
  [[ -n "$base" ]] || base="$HOME/.claude-accounts"
  case "$base" in
    "~") base="$HOME" ;;
    "~/"*) base="$HOME/${base#\~/}" ;;
  esac
  printf '%s\n' "${base%/}"
}

# Arrête et retire le service (et celui d'avant le renommage). Ne touche une
# unité que si systemd la lit bien dans ce dossier-ci.
stop_service() {
  local name unit fragment found="" reload=""
  for name in "$UNIT" "$LEGACY.service"; do
    unit="$HOME/.config/systemd/user/$name"
    fragment="$(systemctl --user show -p FragmentPath --value "$name" 2>/dev/null || true)"
    if [[ -n "$fragment" && "$fragment" == "$unit" ]]; then
      act -q systemctl --user disable --now "$name" || warn "systemctl --user disable --now $name a échoué."
      found=1 reload=1
    fi
    if [[ -e "$unit" || -L "$unit" ]]; then
      act rm -f -- "$unit"
      found=1
    fi
  done
  if [[ -n "$reload" ]]; then act -q systemctl --user daemon-reload || true; fi
  # Lancé sans systemd : celui de ce dossier seulement.
  local bin="$HOME/.local/bin/$SERVER"
  if pgrep -u "$(id -u)" -xf "$bin serve" >/dev/null 2>&1; then
    act -q pkill -u "$(id -u)" -xf "$bin serve" || true
    found=1
  fi
  if [[ -n "$found" ]]; then
    ok "service arrêté et retiré"
    echo "cm:removed service"
  fi
  return 0
}

# Retire ceux des chemins ($2…) qui existent, et le dit ; $1 : leur nom pour
# l'app. Rien quand aucun n'existe.
discard() {
  local thing="$1" path gone=()
  shift
  for path in "$@"; do
    [[ -e "$path" || -L "$path" ]] || continue
    if ! remove_tree "$path"; then
      echo "cm:failed $thing"
      return 0
    fi
    gone+=("~${path#"$HOME"}")
  done
  if [[ ${#gone[@]} -gt 0 ]]; then
    ok "retiré : ${gone[*]}"
    echo "cm:removed $thing"
  fi
  return 0
}

# rm -rf, seulement sous $HOME (jamais $HOME lui-même), sans « .. ».
remove_tree() {
  local path="$1"
  if [[ "$HOME" != /?* || -z "$path" ]]; then
    warn "chemin vide, ou HOME ($HOME) douteux : rien retiré."
    return 1
  fi
  case "$path" in
    "$HOME"/?*) ;;
    *)
      warn "$path n'est pas sous $HOME : gardé, retire-le à la main."
      return 1
      ;;
  esac
  case "$path/" in
    */../* | */./*)
      warn "$path : chemin douteux, gardé."
      return 1
      ;;
  esac
  act rm -rf -- "$path"
}

# Les settings.json qui appellent les hooks de Claude Manager ; $1 : le
# dossier des comptes.
hooked_settings() {
  local file
  for file in "$HOME/.claude/settings.json" "$1"/*/settings.json; do
    if [[ -f "$file" ]] && grep -qF "$HOOK_MARK" "$file" 2>/dev/null; then
      printf '%s\n' "$file"
    fi
  done
  return 0
}

# Retire les hooks de Claude Manager des settings.json, puis ~/.claude-manager.
# Si l'un d'eux les appelle encore (sans python3, ou illisible), hook.sh reste :
# sans lui, chaque message à Claude échouerait. $1 : le dossier des comptes.
unhook() {
  local files=() left=() file cm="$HOME/.claude-manager"
  mapfile -t files < <(hooked_settings "$1")
  if [[ ${#files[@]} -gt 0 ]]; then
    if dry; then
      act strip_hooks "${files[@]}"
    elif command -v python3 >/dev/null; then
      python3 -c "$(strip_hooks_py)" "${files[@]}" >/dev/null || true
      mapfile -t left < <(hooked_settings "$1")
    else
      left=("${files[@]}")
    fi
    if [[ ${#left[@]} -eq 0 ]]; then
      ok "hooks d'activité retirés de ${#files[@]} settings.json"
      echo "cm:removed hooks"
    fi
  fi
  if [[ ${#left[@]} -eq 0 ]]; then
    discard claude-manager "$cm"
    return 0
  fi
  for file in "$cm"/* "$cm"/.[!.]*; do
    [[ -e "$file" || -L "$file" ]] || continue
    [[ "$file" == "$cm/hook.sh" ]] || remove_tree "$file" || true
  done
  warn "gardé : ~/.claude-manager/hook.sh, que ces settings.json appellent encore :"
  for file in "${left[@]}"; do say "  $file"; done
  say "Retires-en les hooks « .claude-manager/hook.sh » (python3 le fait tout seul), puis ce dossier."
  echo "cm:kept hooks"
}

# Le programme qui retire les hooks : les mêmes règles que l'app
# (claude_settings.py), le reste du fichier ne change pas.
strip_hooks_py() {
  cat <<'PY'
import json, os, sys, tempfile
MARK = "/.claude-manager/hook.sh"
def ours(hook):
    return isinstance(hook, dict) and MARK in str(hook.get("command", ""))
for arg in sys.argv[1:]:
    path = os.path.realpath(arg)
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        hooks = data.get("hooks") if isinstance(data, dict) else None
        if not isinstance(hooks, dict):
            continue
        kept = {}
        for event, groups in hooks.items():
            if not isinstance(groups, list):
                kept[event] = groups
                continue
            new_groups = []
            for group in groups:
                if isinstance(group, dict) and isinstance(group.get("hooks"), list):
                    entries = [h for h in group["hooks"] if not ours(h)]
                    if entries:
                        new_groups.append(dict(group, hooks=entries))
                else:
                    new_groups.append(group)
            if new_groups:
                kept[event] = new_groups
        if kept == hooks:
            continue
        if kept:
            data["hooks"] = kept
        else:
            data.pop("hooks", None)
        bits = os.stat(path).st_mode & 0o777
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".settings.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(data, handle, indent=2, ensure_ascii=False)
                handle.write("\n")
            os.chmod(tmp, bits)
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        print(arg)
    except (OSError, ValueError) as err:
        print("  ! %s : %s" % (arg, err), file=sys.stderr)
PY
}

# Le nombre de clés SSH de l'app dans ~/.ssh/authorized_keys.
app_keys_count() {
  local count
  count="$(grep -cE "$APP_KEY" "$HOME/.ssh/authorized_keys" 2>/dev/null || true)"
  printf '%s\n' "${count:-0}"
}

drop_app_keys() {
  local keys="$HOME/.ssh/authorized_keys" count
  count="$(app_keys_count)"
  [[ "$count" -gt 0 ]] || return 0
  if act without_app_keys "$keys"; then
    ok "$count clé(s) SSH de Claude Manager retirée(s) de ~/.ssh/authorized_keys"
    echo "cm:removed ssh-keys"
  else
    echo "cm:failed ssh-keys"
  fi
}

# Réécrit $1 sans les clés de l'app (même fichier : droits gardés).
without_app_keys() {
  local tmp="$1.cm-tmp"
  { grep -vE "$APP_KEY" "$1" || true; } >"$tmp"
  cat "$tmp" >"$1"
  rm -f "$tmp"
}

# Le PATH que l'installation a ajouté à ~/.profile, quand ~/.local/bin est vide.
tidy_profile() {
  local profile="$HOME/.profile"
  grep -qxF "# Ajouté par Claude Manager" "$profile" 2>/dev/null || return 0
  [[ -z "$(ls -A "$HOME/.local/bin" 2>/dev/null)" ]] || return 0
  if act without_profile_path "$profile"; then
    ok "~/.profile : le PATH ajouté par Claude Manager retiré"
  fi
  return 0
}

without_profile_path() {
  local tmp="$1.cm-tmp"
  awk '
    { lines[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) {
        if (lines[i] == "# Ajouté par Claude Manager" && lines[i + 1] ~ /^export PATH="\$HOME\/\.local\/bin:\$PATH"$/) {
          if (n > 0 && out[n] == "") n--
          i++
          continue
        }
        out[++n] = lines[i]
      }
      for (i = 1; i <= n; i++) print out[i]
    }' "$1" >"$tmp"
  cat "$tmp" >"$1"
  rm -f "$tmp"
}

# ---- Le serveur de qui ----

# L'utilisateur dont on retire le serveur, sur la sortie.
choose_user() {
  if [[ "${CM_USER:-}" == "-" ]]; then
    echo "$ME"
    return
  fi
  if [[ -n "${CM_USER:-}" ]]; then
    valid_user "$CM_USER" || fail "CM_USER=$CM_USER : un nom d'utilisateur en minuscules, chiffres, - ou _."
    echo "$CM_USER"
    return
  fi
  # Sans root, seulement le sien.
  if [[ "$ADMIN" != 1 ]]; then
    echo "$ME"
    return
  fi
  local found=() name
  while read -r name; do
    if [[ -n "$name" ]]; then found+=("$name"); fi
  done < <(server_users)
  case "${#found[@]}" in
    0) echo "$ME" ;;
    1) echo "${found[0]}" ;;
    *)
      has_tty || fail "plusieurs utilisateurs ont un serveur (${found[*]}) : dis lequel avec CM_USER=<nom>."
      local i answer
      {
        echo
        echo "Plusieurs utilisateurs ont un serveur Claude Manager :"
        for i in "${!found[@]}"; do echo "  $((i + 1))) ${found[$i]}"; done
      } >/dev/tty
      while :; do
        answer="$(ask "  Lequel désinstaller ? [1] ")"
        answer="${answer:-1}"
        if [[ "$answer" =~ ^[0-9]+$ ]] && ((answer >= 1 && answer <= ${#found[@]})); then
          echo "${found[$((answer - 1))]}"
          return
        fi
        echo "  Un numéro de 1 à ${#found[@]}." >/dev/tty
      done
      ;;
  esac
}

valid_user() {
  [[ "$1" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]
}

# Les utilisateurs qui ont un serveur (celui qui lance le script d'abord),
# et ceux que l'installation a créés (leur dossier peut être fermé).
server_users() {
  local name home key created=" "
  for key in ${MACHINE[@]+"${MACHINE[@]}"}; do
    if [[ "$key" == user:* ]]; then created+="${key#user:} "; fi
  done
  {
    echo "$ME"
    getent passwd 2>/dev/null | awk -F: '$3 == 0 || ($3 >= 1000 && $3 != 65534) { print $1 }'
  } | awk 'NF && !seen[$0]++' | while read -r name; do
    home="$(home_of "$name")"
    [[ -n "$home" ]] || continue
    if has_server "$home" || [[ "$created" == *" $name "* ]]; then echo "$name"; fi
  done
  return 0
}

# Le dossier personnel de $1 (le HOME de cette session pour soi-même, sauf
# sous sudo, qui peut garder celui d'avant).
home_of() {
  if [[ "$1" == "$ME" && ("${SUDO_USER:-}" == "" || "$SUDO_USER" == "$ME") ]]; then
    echo "${HOME%/}"
  else
    getent passwd "$1" 2>/dev/null | cut -d: -f6 || true
  fi
}

has_server() {
  local path
  for path in "$1/.local/bin/$SERVER" "$1/.config/$SERVER" "$1/.config/systemd/user/$UNIT" "$1/.local/state/$SERVER"; do
    [[ -e "$path" ]] && return 0
    if [[ -n "$SUDO" ]] && sudo -n test -e "$path" 2>/dev/null; then return 0; fi
  done
  return 1
}

# Lance l'étape $1 (inventory, user) sous l'utilisateur du serveur, avec les
# variables qui suivent (NOM=valeur).
run_stage() {
  local stage="$1"
  shift
  if [[ "$TARGET" == "$ME" ]]; then
    (
      export HOME="$TARGET_HOME" CM_STAGE="$stage"
      if [[ $# -gt 0 ]]; then export "$@"; fi
      main
    )
  else
    # Ce script-ci (ses fonctions), pas un nouveau téléchargement.
    { declare -p SERVER UNIT LEGACY HOOK_MARK APP_KEY TMUX_HOME; declare -f; echo main; } |
      as_user "$TARGET" "$TARGET_HOME" CM_STAGE="$stage" CM_DRY_RUN="${CM_DRY_RUN:-}" "$@"
  fi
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

# ---- Ce que l'installation a noté ----

load_records() {
  MACHINE=() MACHINE_KNOWN=0
  local text="" key
  if [[ -r "$RECORDS" ]]; then
    text="$(cat "$RECORDS")"
    MACHINE_KNOWN=1
  elif [[ -n "$SUDO" ]] && sudo -n test -f "$RECORDS" 2>/dev/null; then
    text="$(sudo -n cat "$RECORDS")"
    MACHINE_KNOWN=1
  fi
  while read -r key; do
    if [[ -n "$key" ]]; then MACHINE+=("$key"); fi
  done <<<"$text"
  return 0
}

# Si l'installation a noté $1 (pour la machine, ou chez l'utilisateur).
recorded() {
  local key
  for key in ${MACHINE[@]+"${MACHINE[@]}"} ${USER_RECORDS[@]+"${USER_RECORDS[@]}"}; do
    [[ "$key" == "$1" ]] && return 0
  done
  return 1
}

# D'où vient $1 : « installé par Claude Manager », « déjà là avant Claude
# Manager » ou « origine inconnue » (pas de notes : une installation plus
# ancienne). $2 : machine ou user, où ce serait noté ; $3 : le verbe.
origin() {
  local verb="${3:-installé}" known="$MACHINE_KNOWN"
  [[ "$2" == user ]] && known="$USER_KNOWN"
  if recorded "$1"; then
    echo "$verb par Claude Manager"
  elif [[ "$known" == 1 ]]; then
    echo "déjà là avant Claude Manager"
  else
    echo "origine inconnue"
  fi
}

# Oublie $1 : ce n'est plus là.
forget() {
  local key="$1" kept=() other
  for other in ${MACHINE[@]+"${MACHINE[@]}"}; do
    [[ "$other" == "$key" ]] || kept+=("$other")
  done
  [[ ${#kept[@]} -ne ${#MACHINE[@]} ]] || return 0
  MACHINE=(${kept[@]+"${kept[@]}"})
  dry && return 0
  [[ -f "$RECORDS" ]] || return 0
  [[ -w "$RECORDS" || -n "$SUDO_OK" ]] || return 0
  { grep -vxF -- "$key" "$RECORDS" || true; } | $SUDO tee "$RECORDS.tmp" >/dev/null &&
    $SUDO mv -f "$RECORDS.tmp" "$RECORDS" || true
}

# Plus rien de noté : le fichier part.
tidy_records() {
  dry && return 0
  [[ -f "$RECORDS" && ${#MACHINE[@]} -eq 0 ]] || return 0
  [[ -w "$RECORDS" || -n "$SUDO_OK" ]] || return 0
  $SUDO rm -f "$RECORDS"
  $SUDO rmdir "$(dirname "$RECORDS")" 2>/dev/null || true
}

recorded_packages() {
  local key name
  for key in ${MACHINE[@]+"${MACHINE[@]}"}; do
    [[ "$key" == pkg:* ]] || continue
    name="${key#pkg:}"
    if [[ "$name" =~ ^[a-z0-9][a-z0-9+._-]*$ ]] && command -v "$name" >/dev/null; then echo "$name"; fi
  done
  return 0
}

# ---- Les questions ----

# Les dépendances : une question chacune (Non par défaut), ou CM_REMOVE.
decide_dependencies() {
  local others tailscale_note="" tmux_note="" other_tmux
  others="$(server_users | grep -vxF -- "$TARGET" | paste -sd ' ' - || true)"

  # L'utilisateur dédié d'abord : le reste part avec son dossier.
  if deletable_user; then
    ask_dependency user "Supprimer l'utilisateur $TARGET ?" admin \
      "L'utilisateur $TARGET ($(origin "user:$TARGET" machine créé))" \
      "! Son dossier $TARGET_HOME est effacé avec tout ce qu'il contient : comptes" \
      "! Claude, conversations, fichiers. Ses processus sont arrêtés."
  elif wanted user; then
    warn "l'utilisateur $TARGET reste : Claude Manager ne l'a pas créé, ou c'est celui qui lance le script."
    APPLICABLE+="user "
  fi

  if command -v tailscale >/dev/null; then
    if over_tailscale; then
      tailscale_note="! Cette session passe par Tailscale : elle sera coupée. C'est fait en dernier."
    fi
    ask_dependency tailscale "Retirer Tailscale ?" admin \
      "Tailscale ($(origin tailscale machine))" \
      "La machine quitte ton Tailnet : plus rien ne la joint par Tailscale." \
      ${tailscale_note:+"$tailscale_note"} \
      ${others:+"! Un autre serveur Claude Manager est ici ($others)."}
  fi

  if [[ -n "$TMUX_IN_HOME" || "$(command -v tmux)" ]]; then
    other_tmux="$(ps -eo user=,comm= 2>/dev/null | awk -v me="$TARGET" '$2 ~ /^tmux/ && $1 != me { print $1 }' | sort -u | paste -sd ' ' - || true)"
    local whose=()
    [[ -z "$SESSIONS" ]] || whose+=("de $TARGET : $SESSIONS")
    [[ -z "$other_tmux" ]] || whose+=("d'autres utilisateurs : $other_tmux")
    if [[ ${#whose[@]} -gt 0 ]]; then
      tmux_note="! Des sessions tmux tournent ($(IFS=';'; echo "${whose[*]}" | sed 's/;/ ; /')) : elles continuent jusqu'à leur fin."
    fi
    if [[ -n "$TMUX_IN_HOME" ]]; then
      ask_dependency tmux "Retirer tmux ?" user \
        "tmux (installé sans sudo par Claude Manager, ~${TMUX_IN_HOME#"$TARGET_HOME"})" \
        ${tmux_note:+"$tmux_note"}
    else
      ask_dependency tmux "Retirer tmux ?" admin \
        "tmux ($(origin tmux machine), $(tmux -V 2>/dev/null || echo tmux))" \
        ${tmux_note:+"$tmux_note"} \
        ${others:+"! Un autre serveur Claude Manager est ici ($others)."}
    fi
  fi

  if ! chosen user; then
    if [[ -n "$CLAUDE" ]]; then
      ask_dependency claude "Retirer Claude Code ?" user \
        "Claude Code ($(origin claude user), $CLAUDE)" \
        "Le programme seulement : ~/.claude et ~/.claude.json (réglages, compte" \
        "« default », ses conversations) restent."
    elif [[ -n "$CLAUDE_OTHER" ]]; then
      say "Claude Code ($CLAUDE_OTHER) n'est pas l'installation native : à retirer à la main"
      say "(npm uninstall -g @anthropic-ai/claude-code s'il vient de npm)."
      APPLICABLE+="claude "
    fi
    if [[ -n "$ACCOUNTS" ]]; then
      ask_dependency accounts "Supprimer les comptes ?" user \
        "Les comptes de Claude Manager ($ACCOUNTS, $ACCOUNTS_N compte(s))" \
        "! Leurs connexions à Claude et tout l'historique de leurs conversations" \
        "! sont effacés, sans retour possible."
    fi
    if [[ "$APP_KEYS" -gt 0 ]]; then
      ask_dependency ssh-keys "Retirer ces clés ?" user \
        "Les clés SSH de Claude Manager ($APP_KEYS dans ~/.ssh/authorized_keys de $TARGET)" \
        "L'app ne pourra plus se connecter à $TARGET avec elles."
    fi
  fi

  local packages
  packages="$(recorded_packages | paste -sd ' ' - || true)"
  if [[ -n "$packages" ]]; then
    ask_dependency packages "Retirer ces paquets ?" admin \
      "Paquets installés par Claude Manager : $packages"
  fi
  return 0
}

# Une dépendance : $1 son nom, $2 la question, $3 admin si elle demande root
# (user sinon), puis le titre et ce qu'on en dit (« ! » : un avertissement).
ask_dependency() {
  local thing="$1" question="$2" scope="$3" answer line
  shift 3
  APPLICABLE+="$thing "
  local asking=""
  if [[ -z "${CM_REMOVE+x}" ]] && has_tty; then asking=1; fi
  if [[ "$scope" == admin && "$ADMIN" != 1 ]]; then
    # Sans root : on ne demande pas, on dit ce qui reste.
    if [[ -n "$asking" ]] || wanted "$thing"; then NEEDS_ROOT+=("$thing"); fi
    return 0
  fi
  if [[ -z "$asking" ]]; then
    if wanted "$thing"; then CHOSEN+="$thing "; fi
    return 0
  fi
  {
    echo
    printf '\033[1m%s\033[0m\n' "$1"
    shift
    for line in "$@"; do
      if [[ "$line" == "! "* ]]; then
        printf '  \033[33m!\033[0m %s\n' "${line#! }"
      else
        printf '  %s\n' "$line"
      fi
    done
  } >/dev/tty
  answer="$(ask "  $question [o/N] ")"
  if [[ "$answer" == [oOyY]* ]]; then CHOSEN+="$thing "; fi
  return 0
}

dependency_name() {
  case "$1" in
    user) echo "l'utilisateur $TARGET et tout son dossier ($TARGET_HOME)" ;;
    tailscale) echo "Tailscale : la machine quitte ton Tailnet" ;;
    tmux) echo "tmux" ;;
    claude) echo "Claude Code ($CLAUDE)" ;;
    accounts) echo "les comptes ($ACCOUNTS) : connexions et conversations" ;;
    ssh-keys) echo "les clés SSH de Claude Manager" ;;
    packages) echo "les paquets : $(recorded_packages | paste -sd ' ' -)" ;;
  esac
}

chosen() {
  [[ " $CHOSEN " == *" $1 "* ]]
}

# Si CM_REMOVE nomme $1.
wanted() {
  local list="${CM_REMOVE:-}"
  list="${list// /,}"
  [[ ",$list," == *",$1,"* ]]
}

check_remove_list() {
  local list="${CM_REMOVE:-}" word
  for word in ${list//,/ }; do
    [[ " $DEPENDENCIES " == *" $word "* ]] ||
      fail "CM_REMOVE : « $word » inconnu (${DEPENDENCIES// /, })."
  done
  return 0
}

# L'utilisateur peut-il être supprimé : pas soi-même, pas root, pas un
# compte système, et créé par Claude Manager (ou on ne sait pas).
deletable_user() {
  [[ "$TARGET" != "$ME" && "$TARGET" != root && "$TARGET" != "${SUDO_USER:-}" ]] || return 1
  local uid
  uid="$(id -u "$TARGET" 2>/dev/null)" || return 1
  [[ "$uid" -ge 1000 && "$uid" -ne 65534 ]] || return 1
  recorded "user:$TARGET" || [[ "$MACHINE_KNOWN" != 1 ]]
}

confirm() {
  dry && return 0
  [[ "${CM_YES:-}" == 1 ]] && return 0
  if ! has_tty; then
    echo "cm:refused"
    fail "pas de terminal pour confirmer : relance avec CM_YES=1 (et CM_REMOVE=… pour les dépendances)."
  fi
  echo
  local answer
  answer="$(ask "  Tout retirer comme dit ci-dessus ? [o/N] ")"
  if [[ "$answer" == [oOyY]* ]]; then return 0; fi
  say "Rien n'a été retiré."
  echo "cm:cancelled"
  exit 0
}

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

# ---- La machine ----

# Root (ou sudo) pour $1 : sinon, c'est dit et c'est gardé.
admin_ok() {
  if [[ "$ADMIN" == 1 ]] && need_admin; then return 0; fi
  echo "cm:needs-root $1"
  NEEDS_ROOT+=("$1")
  return 1
}

need_admin() {
  [[ "$ADMIN" == 1 ]] || return 1
  [[ -z "$SUDO" || -n "$SUDO_OK" ]] && return 0
  say "Ton mot de passe peut être demandé (sudo)."
  if sudo -v; then
    SUDO_OK=1
    return 0
  fi
  ADMIN=0
  warn "sudo a refusé."
  return 1
}

remove_firewall_rules() {
  local key rule removed=""
  for key in ${MACHINE[@]+"${MACHINE[@]}"}; do
    [[ "$key" == ufw:* ]] || continue
    rule="${key#ufw:}"
    if ! [[ "$rule" =~ ^allow\ from\ [0-9A-Fa-f.:/]+\ to\ any\ port\ [0-9]+\ proto\ tcp$ ]]; then
      warn "règle de pare-feu notée illisible, gardée : $rule"
      continue
    fi
    if ! command -v ufw >/dev/null; then
      forget "$key"
      continue
    fi
    admin_ok firewall || return 0
    # shellcheck disable=SC2086 # la règle, en mots, telle que l'installation l'a ajoutée.
    if act -q $SUDO ufw --force delete $rule; then
      ok "pare-feu (ufw) : « $rule » retirée"
      forget "$key"
      removed=1
    else
      warn "ufw delete $rule a échoué."
      echo "cm:failed firewall"
    fi
  done
  if [[ -n "$removed" ]]; then echo "cm:removed firewall"; fi
  return 0
}

remove_linger() {
  command -v loginctl >/dev/null || return 0
  local linger
  linger="$(loginctl show-user "$TARGET" -p Linger --value 2>/dev/null || true)"
  if ! recorded "linger:$TARGET"; then
    if [[ "$linger" == yes ]]; then
      say "Le linger de $TARGET reste (l'installation ne l'a pas noté) : sudo loginctl disable-linger $TARGET pour l'arrêter."
      echo "cm:kept linger"
    fi
    return 0
  fi
  if [[ "$linger" != yes ]]; then
    forget "linger:$TARGET"
    return 0
  fi
  admin_ok linger || return 0
  if act -q $SUDO loginctl disable-linger "$TARGET"; then
    ok "linger de $TARGET arrêté"
    echo "cm:removed linger"
    forget "linger:$TARGET"
  else
    warn "loginctl disable-linger $TARGET a échoué."
    echo "cm:failed linger"
  fi
}

# Ce que l'installation a donné à l'utilisateur dans Tailscale, s'il le garde.
reset_operator() {
  recorded "operator:$TARGET" || return 0
  if ! command -v tailscale >/dev/null || chosen tailscale; then
    chosen tailscale || forget "operator:$TARGET"
    return 0
  fi
  admin_ok tailscale-operator || return 0
  local current
  current="$($SUDO tailscale debug prefs 2>/dev/null | sed -n 's/.*"OperatorUser": *"\([^"]*\)".*/\1/p' || true)"
  if [[ "$current" != "$TARGET" ]] && ! dry; then
    forget "operator:$TARGET"
    return 0
  fi
  if act -q $SUDO tailscale set --operator=; then
    ok "$TARGET n'est plus l'opérateur de Tailscale"
    echo "cm:removed tailscale-operator"
    forget "operator:$TARGET"
  else
    warn "tailscale set --operator= a échoué."
    echo "cm:failed tailscale-operator"
  fi
}

# Retire un paquet : $1 son nom pour l'app, $2 sa clé notée, $3 le paquet
# (et sa commande).
remove_package() {
  local thing="$1" key="$2" pkg="$3" removal
  if ! command -v "$pkg" >/dev/null; then
    forget "$key"
    return 0
  fi
  admin_ok "$thing" || return 0
  removal="$(pkg_remove_command "$pkg")"
  if [[ -z "$removal" ]]; then
    warn "gestionnaire de paquets inconnu : retire $pkg à la main."
    echo "cm:failed $thing"
    return 0
  fi
  if ! pkg_alone "$pkg"; then
    echo "cm:kept $thing"
    return 0
  fi
  if act $SUDO sh -c "$removal </dev/null" && { dry || ! (hash -r && command -v "$pkg" >/dev/null); }; then
    ok "$pkg retiré"
    echo "cm:removed $thing"
    forget "$key"
  else
    warn "$pkg n'a pas pu être retiré (pas installé par le gestionnaire de paquets ?)."
    echo "cm:failed $thing"
  fi
}

remove_user() {
  if ! id "$TARGET" >/dev/null 2>&1; then
    forget "user:$TARGET"
    return 0
  fi
  admin_ok user || return 0
  if ! deletable_user; then
    echo "cm:kept user"
    return 0
  fi
  # Ni linger ni processus : userdel refuserait.
  if command -v loginctl >/dev/null; then
    act -q $SUDO loginctl disable-linger "$TARGET" || true
    act -q $SUDO loginctl terminate-user "$TARGET" || true
  fi
  act -q $SUDO pkill -KILL -u "$TARGET" || true
  dry || sleep 1
  local deleted=""
  if command -v userdel >/dev/null; then
    if act -q $SUDO userdel -r "$TARGET"; then
      deleted=1
    elif ! dry && id "$TARGET" >/dev/null 2>&1; then
      # Un processus revenu entre-temps : encore une fois.
      $SUDO pkill -KILL -u "$TARGET" >/dev/null 2>&1 || true
      sleep 1
      if $SUDO userdel -r "$TARGET" >/dev/null 2>&1; then deleted=1; fi
    fi
  elif command -v deluser >/dev/null; then
    if act -q $SUDO deluser --remove-home "$TARGET"; then deleted=1; fi
  fi
  # userdel signale aussi une boîte mail absente : seul compte qu'il soit parti.
  if dry || ! id "$TARGET" >/dev/null 2>&1; then
    ok "utilisateur $TARGET supprimé, avec $TARGET_HOME"
    echo "cm:removed user"
    forget "user:$TARGET"
    forget "linger:$TARGET"
    forget "operator:$TARGET"
  else
    [[ -n "$deleted" ]] || warn "l'utilisateur $TARGET n'a pas pu être supprimé."
    echo "cm:failed user"
  fi
}

remove_tailscale() {
  if ! command -v tailscale >/dev/null; then
    forget tailscale
    return 0
  fi
  admin_ok tailscale || return 0
  local removal script
  removal="$(pkg_remove_command tailscale)"
  if [[ -z "$removal" ]]; then
    warn "gestionnaire de paquets inconnu : retire Tailscale à la main."
    echo "cm:failed tailscale"
    return 0
  fi
  if ! pkg_alone tailscale; then
    echo "cm:kept tailscale"
    return 0
  fi
  script="$(tailscale_script "$removal")"
  step "Tailscale"
  if over_tailscale; then
    warn "Cette session passe par Tailscale : elle va être coupée dans quelques secondes."
    say "Tailscale se retire à part ; son journal : /var/log/claude-manager-uninstall.log"
    if act detach "$script"; then
      forget tailscale
      forget "operator:$TARGET"
      echo "cm:removing tailscale"
    else
      echo "cm:failed tailscale"
    fi
    return 0
  fi
  if act $SUDO sh -c "$script" && { dry || ! (hash -r && command -v tailscale >/dev/null); }; then
    ok "Tailscale retiré : la machine a quitté ton Tailnet"
    echo "cm:removed tailscale"
    forget tailscale
    forget "operator:$TARGET"
  else
    warn "Tailscale n'a pas pu être retiré."
    echo "cm:failed tailscale"
  fi
}

# Ce qui retire Tailscale, en root : se déconnecter du Tailnet, arrêter le
# service, retirer le paquet ($1) et, s'il vient de l'installation, le dépôt
# que install.sh de Tailscale avait ajouté.
tailscale_script() {
  local text=""
  if command -v timeout >/dev/null; then text="timeout 20 "; fi
  text+="tailscale logout >/dev/null 2>&1; "
  if command -v systemctl >/dev/null && [[ -d /run/systemd/system ]]; then
    text+="systemctl disable --now tailscaled >/dev/null 2>&1; "
  elif command -v rc-service >/dev/null; then
    text+="rc-service tailscale stop >/dev/null 2>&1; rc-update del tailscale >/dev/null 2>&1; "
  fi
  text+="$1 </dev/null"
  if recorded tailscale; then
    text+=" && rm -f /etc/apt/sources.list.d/tailscale.list /usr/share/keyrings/tailscale-archive-keyring.gpg"
    text+=" /etc/yum.repos.d/tailscale.repo /etc/zypp/repos.d/tailscale*.repo"
  fi
  printf '%s\n' "$text"
}

# Lance $1 en root, à part de cette session, qui va être coupée.
detach() {
  local script="sleep 3; exec >/var/log/claude-manager-uninstall.log 2>&1; $1"
  if command -v systemd-run >/dev/null && [[ -d /run/systemd/system ]]; then
    $SUDO systemd-run --quiet --collect --unit="claude-manager-uninstall-$$" sh -c "$script"
  elif command -v setsid >/dev/null; then
    $SUDO nohup setsid sh -c "$script" </dev/null >/dev/null 2>&1 &
  else
    $SUDO nohup sh -c "$script" </dev/null >/dev/null 2>&1 &
  fi
}

# Si cette session (ou une autre connexion SSH) passe par Tailscale.
over_tailscale() {
  local client="${SSH_CONNECTION:-${SSH_CLIENT:-}}" peer
  client="${client%% *}"
  if [[ -z "$client" ]] && has_tty; then
    # Sous sudo, SSH_CONNECTION n'est plus là : le terminal le sait.
    client="$(who -m </dev/tty 2>/dev/null | sed -n 's/.*(\([^)]*\)).*/\1/p' | head -n 1 || true)"
  fi
  tailscale_address "$client" && return 0
  while read -r peer; do
    tailscale_address "${peer%:*}" && return 0
  done < <(ss -Htn state established '( sport = :22 )' 2>/dev/null | awk '{ print $NF }' || true)
  return 1
}

tailscale_address() {
  local address="${1#[}"
  address="${address%]}"
  address="${address,,}"
  [[ "$address" =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\. || "$address" == fd7a:115c:a1e0:* || "$address" == *.ts.net ]]
}

# La commande qui retire les paquets $@, comme l'installation les a mis.
pkg_remove_command() {
  if command -v apt-get >/dev/null; then
    echo "env DEBIAN_FRONTEND=noninteractive apt-get remove -y -qq $*"
  elif command -v dnf >/dev/null; then
    echo "dnf remove -y -q $*"
  elif command -v yum >/dev/null; then
    echo "yum remove -y -q $*"
  elif command -v pacman >/dev/null; then
    echo "pacman -Rs --noconfirm $*"
  elif command -v zypper >/dev/null; then
    echo "zypper --non-interactive remove $*"
  elif command -v apk >/dev/null; then
    echo "apk del $*"
  fi
}

# Si retirer le paquet $1 n'emporte que lui (apt, rpm) ; sinon rien n'est retiré.
pkg_alone() {
  local pkg="$1" others=""
  if command -v apt-get >/dev/null; then
    others="$(LC_ALL=C apt-get -s remove "$pkg" 2>/dev/null | awk -v p="$pkg" '$1 == "Remv" && $2 != p { printf "%s ", $2 }' || true)"
  elif command -v rpm >/dev/null && rpm -q "$pkg" >/dev/null 2>&1; then
    $SUDO rpm -e --test "$pkg" >/dev/null 2>&1 || others="d'autres paquets "
  fi
  [[ -z "$others" ]] && return 0
  warn "retirer $pkg emporterait aussi : ${others% } ; gardé."
  return 1
}

# ---- Outils ----

dry() { [[ "${CM_DRY_RUN:-}" == "1" ]]; }

# Fait la commande, ou la dit seulement (CM_DRY_RUN=1). -q : sans ce qu'elle affiche.
act() {
  local quiet=""
  if [[ "$1" == "-q" ]]; then
    quiet=1
    shift
  fi
  if dry; then
    printf '  \033[2m(essai)\033[0m %s\n' "$*"
    return 0
  fi
  if [[ -n "$quiet" ]]; then
    "$@" >/dev/null 2>&1
  else
    "$@"
  fi
}

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
say() { printf '  %s\n' "$1"; }
item() { printf '    - %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1" >&2; }
fail() {
  printf '\n\033[31mErreur :\033[0m %s\n' "$1" >&2
  exit 1
}

# CM_SOURCE_ONLY=1 : les fonctions seulement, pour les tests.
[[ "${CM_SOURCE_ONLY:-}" == "1" ]] || main "$@"
