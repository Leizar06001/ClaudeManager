# Run on the host over ssh (`python3 - <days> <name>=<config dir> ...`):
# adds up the tokens in Claude Code's transcripts, read only, and prints JSON.
#
# Counted per hour (UTC) and model, so the app can show local days and the
# last 5 hours; and per session. A reply that is written twice (streaming)
# counts once.
import json, os, sys, time
from datetime import datetime, timezone, timedelta

days = int(sys.argv[1])
cutoff = datetime.now(timezone.utc) - timedelta(days=days)
cutoff_iso = cutoff.strftime("%Y-%m-%dT%H:%M:%S")
cutoff_mtime = cutoff.timestamp()

out = {"accounts": {}, "errors": []}
for arg in sys.argv[2:]:
    name, _, config = arg.partition("=")
    hours = {}
    sessions = {}
    seen = set()
    root = os.path.join(config, "projects")
    for folder, _, files in os.walk(root):
        for file in files:
            if not file.endswith(".jsonl"):
                continue
            path = os.path.join(folder, file)
            try:
                if os.path.getmtime(path) < cutoff_mtime:
                    continue
                # A subagent's transcript sits in <session id>/subagents/.
                rel = os.path.relpath(path, root).split(os.sep)
                session = rel[1] if len(rel) > 2 else file[: -len(".jsonl")]
                with open(path, "r", encoding="utf-8", errors="replace") as handle:
                    for line in handle:
                        if '"usage"' not in line or '"assistant"' not in line:
                            continue
                        try:
                            entry = json.loads(line)
                        except ValueError:
                            continue
                        message = entry.get("message") or {}
                        usage = message.get("usage") if isinstance(message, dict) else None
                        stamp = entry.get("timestamp") or ""
                        if entry.get("type") != "assistant" or not isinstance(usage, dict) or stamp[:19] < cutoff_iso:
                            continue
                        key = (message.get("id"), entry.get("requestId"))
                        if key[0] and key in seen:
                            continue
                        seen.add(key)
                        model = message.get("model") or "?"
                        if model == "<synthetic>":
                            continue
                        counts = [
                            int(usage.get("input_tokens") or 0),
                            int(usage.get("output_tokens") or 0),
                            int(usage.get("cache_creation_input_tokens") or 0),
                            int(usage.get("cache_read_input_tokens") or 0),
                            1,
                        ]
                        bucket = hours.setdefault((stamp[:13], model), [0] * 5)
                        for i, n in enumerate(counts):
                            bucket[i] += n
                        total = sessions.setdefault(session, {"cwd": None, "last": "", "counts": [0] * 5})
                        for i, n in enumerate(counts):
                            total["counts"][i] += n
                        if stamp > total["last"]:
                            total["last"] = stamp
                            total["cwd"] = entry.get("cwd") or total["cwd"]
            except OSError as err:
                out["errors"].append(str(err))
    out["accounts"][name] = {
        "hours": [[hour, model] + counts for (hour, model), counts in sorted(hours.items())],
        "sessions": [[sid, s["cwd"], s["last"]] + s["counts"] for sid, s in sessions.items()],
    }
json.dump(out, sys.stdout, separators=(",", ":"))
