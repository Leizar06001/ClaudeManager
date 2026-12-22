# Run on the host over ssh: reads, or changes, the model and effort Claude
# Code starts with, in each account's settings.json: the keys /model and
# /effort write (`model`, and `modelSettings.<model id>.effortLevel`), or
# every model's effort (`effortLevel`). Leaves every other key as it was.
#
#   python3 - get <name>=<config dir> ...
#   python3 - set <model|-> <effort|-> <model ids, comma-separated | *> <name>=<config dir> ...
#
# `*` for the ids: the effort for every model, at the top of the file; each
# model's own is taken out, since it would win.
#   python3 - hooks <on|off> <name>=<config dir> ...
#
# `-` removes the key: Claude Code's own default then.
#
# `hooks` adds (or removes) Claude Manager's hooks: a script that records
# what each session is doing (working, done, asking) as an empty folder in
# ~/.claude-manager/state, which the app reads through the server's folder
# listing. Other hooks are left alone.
import json, os, sys, tempfile

mode = sys.argv[1]
if mode == "get":
    accounts = sys.argv[2:]
elif mode == "hooks":
    hooks_on = sys.argv[2] == "on"
    accounts = sys.argv[3:]
else:
    model, effort = sys.argv[2], sys.argv[3]
    every_model = sys.argv[4] == "*"
    ids = [] if every_model else [i for i in sys.argv[4].split(",") if i]
    accounts = sys.argv[5:]

HOOK_DIR = os.path.expanduser("~/.claude-manager")
HOOK = os.path.join(HOOK_DIR, "hook.sh")
MARK = "/.claude-manager/hook.sh"
# (event, matcher, state)
EVENTS = [
    ("UserPromptSubmit", None, "working"),
    ("PreToolUse", "AskUserQuestion|ExitPlanMode", "question"),
    ("PostToolUse", "*", "working"),
    ("Notification", None, "notify"),
    ("Stop", None, "idle"),
    ("SessionStart", "startup|resume|clear", "idle"),
    ("SessionEnd", None, "ended"),
]
HOOK_SCRIPT = r'''#!/bin/sh
# Claude Manager : dit à l'app ce que fait chaque session (hook de Claude Code).
# Crée ~/.claude-manager/state/<session>.<état>.<heure>/ : un dossier vide, que
# l'app lit par la liste de dossiers du serveur. N'affiche rien, n'échoue jamais.
state="$1"
dir="$HOME/.claude-manager/state"
input=$(cat)
id=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([0-9A-Za-z_-]*\)".*/\1/p' | head -n 1)
[ -n "$id" ] || exit 0
if [ "$state" = notify ]; then
  case "$input" in
    *ermission* | *elicitation* | *"needs your"*) state=question ;;
    *"waiting for your input"* | *idle_prompt*)
      # Claude attend aussi quand il pose une question : elle reste.
      for old in "$dir/$id".question.*; do [ -d "$old" ] && exit 0; done
      state=idle ;;
    *) exit 0 ;;
  esac
fi
mkdir -p "$dir" 2>/dev/null || exit 0
for old in "$dir/$id".*; do
  [ -d "$old" ] && rmdir "$old" 2>/dev/null
done
[ "$state" = ended ] || mkdir "$dir/$id.$state.$(date +%s)" 2>/dev/null
# Le ménage : les sessions sans nouvelles depuis 2 jours.
find "$dir" -mindepth 1 -maxdepth 1 -type d -mmin +2880 -exec rmdir {} + 2>/dev/null
exit 0
'''


def hook_command(state):
    return "sh '%s' %s" % (HOOK, state)


def without_ours(hooks):
    """The hooks setting with Claude Manager's entries taken out."""
    if not isinstance(hooks, dict):
        return {}
    kept = {}
    for event, groups in hooks.items():
        if not isinstance(groups, list):
            kept[event] = groups
            continue
        new_groups = []
        for group in groups:
            if isinstance(group, dict) and isinstance(group.get("hooks"), list):
                entries = [
                    h for h in group["hooks"]
                    if not (isinstance(h, dict) and MARK in str(h.get("command", "")))
                ]
                if entries:
                    new_groups.append(dict(group, hooks=entries))
            else:
                new_groups.append(group)
        if new_groups:
            kept[event] = new_groups
    return kept


def has_ours(data):
    hooks = data.get("hooks")
    if not isinstance(hooks, dict):
        return False
    for event, _, _ in EVENTS:
        groups = hooks.get(event)
        if not isinstance(groups, list) or not any(
            isinstance(group, dict)
            and any(MARK in str(h.get("command", "")) for h in group.get("hooks") or [] if isinstance(h, dict))
            for group in groups
        ):
            return False
    return True


if mode == "hooks" and hooks_on:
    if "'" in HOOK:
        raise SystemExit("the home folder's path has a quote in it")
    os.makedirs(os.path.join(HOOK_DIR, "state"), exist_ok=True)
    with open(HOOK + ".tmp", "w", encoding="utf-8") as handle:
        handle.write(HOOK_SCRIPT)
    os.chmod(HOOK + ".tmp", 0o755)
    os.replace(HOOK + ".tmp", HOOK)


def efforts_of(data):
    settings = data.get("modelSettings")
    if not isinstance(settings, dict):
        return {}
    return {
        key: value.get("effortLevel")
        for key, value in settings.items()
        if isinstance(value, dict) and value.get("effortLevel")
    }


out = {}
for arg in accounts:
    name, _, config = arg.partition("=")
    # Through a link, to the file it points at.
    path = os.path.realpath(os.path.join(config, "settings.json"))
    try:
        try:
            with open(path, encoding="utf-8") as handle:
                data = json.load(handle)
        except FileNotFoundError:
            data = {}
        if not isinstance(data, dict):
            raise ValueError("settings.json isn't an object")
        changed = mode in ("set", "hooks")
        if mode == "hooks":
            hooks = without_ours(data.get("hooks"))
            if hooks_on:
                for event, matcher, state in EVENTS:
                    group = {"hooks": [{"type": "command", "command": hook_command(state)}]}
                    if matcher:
                        group = {"matcher": matcher, **group}
                    hooks.setdefault(event, []).append(group)
            if hooks:
                data["hooks"] = hooks
            else:
                data.pop("hooks", None)
        if mode == "set":
            if model == "-":
                data.pop("model", None)
            else:
                data["model"] = model
            settings = data.get("modelSettings")
            if not isinstance(settings, dict):
                settings = {}
            if every_model:
                if effort == "-":
                    data.pop("effortLevel", None)
                else:
                    data["effortLevel"] = effort
                for key in list(settings):
                    entry = settings[key]
                    if isinstance(entry, dict) and "effortLevel" in entry:
                        entry = {k: v for k, v in entry.items() if k != "effortLevel"}
                        if entry:
                            settings[key] = entry
                        else:
                            del settings[key]
            for key in ids:
                entry = settings.get(key)
                entry = dict(entry) if isinstance(entry, dict) else {}
                if effort == "-":
                    entry.pop("effortLevel", None)
                else:
                    entry["effortLevel"] = effort
                if entry:
                    settings[key] = entry
                else:
                    settings.pop(key, None)
            if settings:
                data["modelSettings"] = settings
            else:
                data.pop("modelSettings", None)
        if changed:
            folder = os.path.dirname(path)
            bits = os.stat(path).st_mode & 0o777 if os.path.exists(path) else 0o644
            fd, tmp = tempfile.mkstemp(dir=folder, prefix=".settings.", suffix=".tmp")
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
        effort_level = data.get("effortLevel")
        out[name] = {
            "model": data.get("model"),
            "effort": effort_level if isinstance(effort_level, str) and effort_level else None,
            "efforts": efforts_of(data),
            "activity": has_ours(data),
        }
    except (OSError, ValueError) as err:
        out[name] = {"error": str(err)[:200]}
json.dump(out, sys.stdout, separators=(",", ":"))
