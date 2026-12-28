#!/usr/bin/env python3
"""SecondPhone S20 MCP client for hermes-server.

OAuth tokens live only in ~/.secondphone-muse/token.json (0700 dir, 0600 file)
on the user's own server and are never printed.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("SECONDPHONE_BASE", "https://epilzg7btamz4odqw37knlm2hp.sp.log8.kr")
CLIENT_NAME = os.environ.get("SECONDPHONE_CLIENT_NAME", "Muse (와구리)")
DIR = os.path.expanduser(os.environ.get("SECONDPHONE_HOME", "~/.secondphone-muse"))
TOKEN_FILE = os.path.join(DIR, "token.json")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")


OPENER = urllib.request.build_opener(NoRedirect())


def req(path, data=None, headers=None, method=None):
    request = urllib.request.Request(BASE + path, data=data, headers=headers or {}, method=method)
    try:
        with OPENER.open(request, timeout=30) as resp:
            return resp.status, resp.headers, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def save_tokens(tokens):
    os.makedirs(DIR, mode=0o700, exist_ok=True)
    os.chmod(DIR, 0o700)
    tmp = TOKEN_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(tokens, f)
    os.chmod(tmp, 0o600)
    os.replace(tmp, TOKEN_FILE)
    os.chmod(TOKEN_FILE, 0o600)


def load_tokens():
    if not os.path.exists(TOKEN_FILE):
        return None
    with open(TOKEN_FILE, encoding="utf-8") as f:
        return json.load(f)


def connect():
    body = json.dumps({
        "client_name": CLIENT_NAME,
        "grant_types": ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
        "token_endpoint_auth_method": "none",
        "scope": "phone:read phone:control",
    }).encode()
    status, _, raw = req("/oauth/register", body,
                         {"content-type": "application/json", "accept": "application/json"}, "POST")
    if status not in (200, 201):
        raise RuntimeError(f"register {status}: {raw[:500]!r}")
    client_id = json.loads(raw)["client_id"]
    form = urllib.parse.urlencode({"client_id": client_id, "scope": "phone:read phone:control"}).encode()
    status, _, raw = req("/oauth/device", form,
                         {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"}, "POST")
    if status != 200:
        raise RuntimeError(f"device {status}: {raw[:500]!r}")
    dev = json.loads(raw)
    print(json.dumps({
        "stage": "awaiting_approval",
        "user_code": dev.get("user_code"),
        "verification_uri_complete": dev.get("verification_uri_complete"),
        "expires_in": dev.get("expires_in"),
        "interval": dev.get("interval"),
    }, ensure_ascii=False), flush=True)
    interval = max(1, int(dev.get("interval") or 5))
    deadline = time.time() + int(dev.get("expires_in") or 600)
    while time.time() < deadline:
        time.sleep(interval)
        form = urllib.parse.urlencode({
            "client_id": client_id,
            "device_code": dev["device_code"],
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
        }).encode()
        status, _, raw = req("/oauth/token", form,
                             {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"}, "POST")
        try:
            data = json.loads(raw)
        except Exception:
            data = {}
        if status == 200 and data.get("access_token"):
            tokens = {
                "client_id": client_id,
                "access_token": data["access_token"],
                "refresh_token": data.get("refresh_token"),
                "scope": data.get("scope"),
                "expires_at": time.time() + int(data.get("expires_in") or 3600),
            }
            save_tokens(tokens)
            print(json.dumps({"stage": "connected", "scope": tokens["scope"]}), flush=True)
            return tokens
        err = data.get("error")
        if err == "authorization_pending":
            continue
        if err == "slow_down":
            interval += 5
            continue
        raise RuntimeError(f"token {status}: {err or raw[:500]!r}")
    raise RuntimeError("device flow expired")


def refresh(tokens):
    if not tokens.get("refresh_token"):
        raise RuntimeError("no refresh token; run connect again")
    form = urllib.parse.urlencode({
        "client_id": tokens["client_id"],
        "refresh_token": tokens["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    status, _, raw = req("/oauth/token", form,
                         {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"}, "POST")
    try:
        data = json.loads(raw)
    except Exception:
        data = {}
    if status != 200 or not data.get("access_token"):
        raise RuntimeError(f"refresh {status}: {data.get('error') or raw[:500]!r}")
    tokens = dict(tokens)
    tokens["access_token"] = data["access_token"]
    tokens["refresh_token"] = data.get("refresh_token") or tokens["refresh_token"]
    tokens["scope"] = data.get("scope") or tokens.get("scope")
    tokens["expires_at"] = time.time() + int(data.get("expires_in") or 3600)
    save_tokens(tokens)
    return tokens


def mcp(tokens, payload, session=None):
    headers = {
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "authorization": "Bearer " + tokens["access_token"],
    }
    if session:
        headers["mcp-session-id"] = session
    return req("/mcp", json.dumps(payload).encode(), headers, "POST")


def parse_mcp(raw):
    text = raw.decode("utf-8", "replace")
    try:
        return json.loads(text)
    except Exception:
        pass
    datas = [line[5:].strip() for line in text.splitlines() if line.startswith("data:")]
    for item in reversed(datas):
        try:
            return json.loads(item)
        except Exception:
            continue
    return {"raw": text}


def initialize(tokens):
    payload = {
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": CLIENT_NAME, "version": "1.0"},
        },
    }
    status, headers, raw = mcp(tokens, payload)
    if status == 401:
        tokens = refresh(tokens)
        status, headers, raw = mcp(tokens, payload)
    if status >= 400:
        raise RuntimeError(f"initialize {status}: {raw[:1000]!r}")
    session = headers.get("mcp-session-id") or headers.get("Mcp-Session-Id")
    mcp(tokens, {"jsonrpc": "2.0", "method": "notifications/initialized"}, session)
    return tokens, session


def ready_tokens():
    tokens = load_tokens()
    if not tokens:
        raise RuntimeError("not connected; run connect first")
    if tokens.get("expires_at") and time.time() > tokens["expires_at"] - 60:
        tokens = refresh(tokens)
    return tokens


def call_tool(name, args):
    tokens, session = initialize(ready_tokens())
    started = time.time()
    status, _, raw = mcp(tokens, {
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {"name": name, "arguments": args or {}},
    }, session)
    elapsed_ms = round((time.time() - started) * 1000)
    if status >= 400:
        raise RuntimeError(f"{name} {status}: {raw[:2000]!r}")
    return {"elapsed_ms": elapsed_ms, "result": parse_mcp(raw)}


def list_tools(cursor=None):
    tokens, session = initialize(ready_tokens())
    status, _, raw = mcp(tokens, {
        "jsonrpc": "2.0", "id": 2, "method": "tools/list",
        "params": {"cursor": cursor} if cursor else {},
    }, session)
    if status >= 400:
        raise RuntimeError(f"tools/list {status}: {raw[:2000]!r}")
    return parse_mcp(raw)


def main(argv):
    if not argv:
        print("usage: client.py connect|status|list-tools [cursor]|call <tool> < args.json", file=sys.stderr)
        return 2
    cmd = argv[0]
    if cmd == "connect":
        connect()
        print(json.dumps(call_tool("phone_status", {}), ensure_ascii=False))
    elif cmd == "status":
        print(json.dumps(call_tool("phone_status", {}), ensure_ascii=False))
    elif cmd == "list-tools":
        print(json.dumps(list_tools(argv[1] if len(argv) > 1 else None), ensure_ascii=False))
    elif cmd == "call":
        args = json.loads(sys.stdin.read() or "{}")
        print(json.dumps(call_tool(argv[1], args), ensure_ascii=False))
    else:
        print(f"unknown command {cmd}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
