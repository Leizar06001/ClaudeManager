# Run on the host over ssh (`python3 - <name>=<config dir> ...`): for each
# account, asks Anthropic how much of its plan's limits are used, the way
# Claude Code's /usage does, with the account's own sign-in. Prints JSON with
# the percentages and reset times only: the token never leaves the host.
# Never refreshes the token (Claude Code does that), so a stale one reports
# `expired`.
import json, sys, time, urllib.error, urllib.request

URL = "https://api.anthropic.com/api/oauth/usage"
out = {}
for arg in sys.argv[1:]:
    name, _, config = arg.partition("=")
    try:
        with open(config + "/.credentials.json", encoding="utf-8") as handle:
            oauth = json.load(handle).get("claudeAiOauth") or {}
    except (OSError, ValueError):
        out[name] = {"error": "signedOut"}
        continue
    token = oauth.get("accessToken")
    if not token:
        out[name] = {"error": "signedOut"}
        continue
    expires = oauth.get("expiresAt") or 0
    if expires and expires / 1000 < time.time():
        out[name] = {"error": "expired", "plan": oauth.get("subscriptionType")}
        continue
    request = urllib.request.Request(
        URL,
        headers={
            "Authorization": "Bearer " + token,
            "anthropic-beta": "oauth-2025-04-20",
            "Content-Type": "application/json",
            "User-Agent": "claude-manager",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            data = json.load(response)
    except urllib.error.HTTPError as err:
        out[name] = {"error": "http %d" % err.code, "plan": oauth.get("subscriptionType")}
        continue
    except Exception as err:  # network, bad JSON
        out[name] = {"error": str(err)[:200], "plan": oauth.get("subscriptionType")}
        continue
    limits = {}
    extra = None
    for key, value in (data.items() if isinstance(data, dict) else []):
        if not isinstance(value, dict):
            continue
        if "utilization" in value and "resets_at" in value:
            limits[key] = {"utilization": value.get("utilization"), "resetsAt": value.get("resets_at")}
        elif key == "extra_usage":
            extra = {k: value.get(k) for k in ("is_enabled", "monthly_limit", "used_credits", "utilization")}
    out[name] = {"plan": oauth.get("subscriptionType"), "limits": limits, "extra": extra}
json.dump(out, sys.stdout, separators=(",", ":"))
