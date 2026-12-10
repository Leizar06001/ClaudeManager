# Turns Tailscale SSH off, a second from now: the session it runs in goes
# through Tailscale SSH, and is cut when it stops.
set -u
command -v tailscale >/dev/null 2>&1 || { echo "cm:no-tailscale"; exit 0; }
rm -f "$HOME/.claude-manager/tailscale-ssh-ok"
nohup sh -c 'sleep 1; tailscale set --ssh=false' >/dev/null 2>&1 </dev/null &
echo "cm:off"
