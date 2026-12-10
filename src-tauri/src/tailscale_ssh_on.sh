# Turns Tailscale SSH on, with a dead-man switch: it goes off again by
# itself in 10 minutes unless the app got in through it meanwhile (and so
# wrote the mark). Run by the app over ssh, as the host's user, who has to
# be Tailscale's operator (the install script makes them so).
set -u
command -v tailscale >/dev/null 2>&1 || { echo "cm:no-tailscale"; exit 0; }
case "$(tailscale debug prefs 2>/dev/null)" in
  *'"RunSSH": true'*) echo "cm:already"; exit 0 ;;
esac
mark="$HOME/.claude-manager/tailscale-ssh-ok"
mkdir -p "$HOME/.claude-manager" && rm -f "$mark"
revert="sleep 600; [ -e '$mark' ] || tailscale set --ssh=false"
if command -v systemd-run >/dev/null 2>&1 &&
  systemd-run --user --quiet --collect --on-active=600 sh -c "[ -e '$mark' ] || tailscale set --ssh=false" 2>/dev/null; then
  :
else
  nohup sh -c "$revert" >/dev/null 2>&1 </dev/null &
fi
if said=$(tailscale set --ssh 2>&1); then
  echo "cm:on"
else
  echo "cm:denied $said"
fi
