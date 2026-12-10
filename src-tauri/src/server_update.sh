# Puts the version of Claude Manager's server the app knows on this machine,
# then restarts its service; its tmux sessions keep running. Run by the app
# over ssh as the server's user: sh -s -- <version>. Says what happened on
# its last line, "cm:…".
set -u
version="$1"
name=remote-control-conductor-server
repo=https://github.com/Leizar06001/remote-control-cli-servers
[ "$(uname -s)" = Linux ] || { echo "cm:os $(uname -s)"; exit 0; }
case "$(uname -m)" in
  x86_64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *) echo "cm:arch $(uname -m)"; exit 0 ;;
esac
bin="$HOME/.local/bin/$name"
if [ ! -x "$bin" ]; then
  bin="$(command -v "$name")" || { echo "cm:no-server"; exit 0; }
fi
current="$("$bin" --version 2>/dev/null | awk '{print $NF}')"
if [ "v${current#v}" != "$version" ]; then
  asset="$name-$arch-linux"
  url="$repo/releases/download/$version/$asset"
  tmp="$(mktemp -d)" || { echo "cm:tmp"; exit 0; }
  trap 'rm -rf "$tmp"' EXIT
  if ! curl -fsSL "$url" -o "$tmp/$asset" || ! curl -fsSL "$url.sha256" -o "$tmp/$asset.sha256"; then
    echo "cm:download $url"
    exit 0
  fi
  expected="$(awk '{print $1}' "$tmp/$asset.sha256")"
  actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')"
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    echo "cm:sha"
    exit 0
  fi
  chmod 0755 "$tmp/$asset"
  "$tmp/$asset" --version >/dev/null 2>&1 || { echo "cm:broken"; exit 0; }
  # Next to it, then renamed over it: the running server keeps its file.
  if ! cp "$tmp/$asset" "$bin.new" || ! mv -f "$bin.new" "$bin"; then
    echo "cm:write $bin"
    exit 0
  fi
fi
# `systemctl --user` needs the user's systemd session.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
if ! said="$("$bin" install-service 2>&1)"; then
  echo "cm:service $(printf '%s' "$said" | tail -n 1)"
  exit 0
fi
echo "cm:done $("$bin" --version | awk '{print $NF}')"
