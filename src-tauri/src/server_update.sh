# Puts the version of Claude Manager's server the app knows on this machine,
# then restarts its service; its tmux sessions keep running. Run by the app
# over ssh as the server's user, or right here: sh -s -- <version>. Says what
# happened on its last line, "cm:…". Linux, or a Mac with Apple Silicon (no
# Intel build is published).
set -u
version="$1"
name=remote-control-conductor-server
repo=https://github.com/Leizar06001/remote-control-cli-servers
os="$(uname -s)"
case "$os $(uname -m)" in
  "Linux x86_64") asset="$name-x86_64-linux" ;;
  "Linux aarch64" | "Linux arm64") asset="$name-aarch64-linux" ;;
  "Darwin arm64") asset="$name-arm64-darwin" ;;
  Linux* | Darwin*) echo "cm:arch $os $(uname -m)"; exit 0 ;;
  *) echo "cm:os $os"; exit 0 ;;
esac
bin="$HOME/.local/bin/$name"
if [ ! -x "$bin" ]; then
  bin="$(command -v "$name")" || { echo "cm:no-server"; exit 0; }
fi
current="$("$bin" --version 2>/dev/null | awk '{print $NF}')"
if [ "v${current#v}" != "$version" ]; then
  url="$repo/releases/download/$version/$asset"
  tmp="$(mktemp -d)" || { echo "cm:tmp"; exit 0; }
  trap 'rm -rf "$tmp"' EXIT
  if ! curl -fsSL "$url" -o "$tmp/$asset" || ! curl -fsSL "$url.sha256" -o "$tmp/$asset.sha256"; then
    echo "cm:download $url"
    exit 0
  fi
  expected="$(awk '{print $1}' "$tmp/$asset.sha256")"
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')"
  fi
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
if [ "$os" = Darwin ]; then
  # The agent is written again with the PATH install-service runs with: the
  # one it has (Homebrew, the user's tools), not ssh's or the app's.
  agent="$HOME/Library/LaunchAgents/com.marcusadolfsson.remote-control-conductor-server.plist"
  if saved="$(plutil -extract EnvironmentVariables.PATH raw -o - "$agent" 2>/dev/null)" && [ -n "$saved" ]; then
    PATH="$saved"
    export PATH
  fi
else
  # `systemctl --user` needs the user's systemd session.
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
fi
if ! said="$("$bin" install-service 2>&1)"; then
  echo "cm:service $(printf '%s' "$said" | tail -n 1)"
  exit 0
fi
echo "cm:done $("$bin" --version | awk '{print $NF}')"
