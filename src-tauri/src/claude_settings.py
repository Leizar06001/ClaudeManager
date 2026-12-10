# Run on the host over ssh: reads, or changes, the model and effort Claude
# Code starts with, in each account's settings.json: the keys /model and
# /effort write (`model`, and `modelSettings.<model id>.effortLevel`). Leaves
# every other key as it was.
#
#   python3 - get <name>=<config dir> ...
#   python3 - set <model|-> <effort|-> <model ids, comma-separated> <name>=<config dir> ...
#
# `-` removes the key: Claude Code's own default then.
import json, os, sys, tempfile

mode = sys.argv[1]
if mode == "get":
    accounts = sys.argv[2:]
else:
    model, effort = sys.argv[2], sys.argv[3]
    ids = [i for i in sys.argv[4].split(",") if i]
    accounts = sys.argv[5:]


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
        if mode == "set":
            if model == "-":
                data.pop("model", None)
            else:
                data["model"] = model
            settings = data.get("modelSettings")
            if not isinstance(settings, dict):
                settings = {}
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
        out[name] = {"model": data.get("model"), "efforts": efforts_of(data)}
    except (OSError, ValueError) as err:
        out[name] = {"error": str(err)[:200]}
json.dump(out, sys.stdout, separators=(",", ":"))
