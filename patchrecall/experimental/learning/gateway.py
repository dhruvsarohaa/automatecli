"""Loopback-only, non-streaming compatible gateway for the two structured model roles."""
import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
from pipeline import read_json
from providers import Router

def handler(router):
    mutex = threading.Lock()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass # Never log source/prompts or account output.
        def send(self, status, body):
            payload = json.dumps(body).encode(); self.send_response(status); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(payload))); self.send_header("Cache-Control", "no-store"); self.end_headers(); self.wfile.write(payload)
        def allowed(self): return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}" and not self.headers.get("Origin")
        def do_GET(self):
            if not self.allowed(): return self.send(403, {"error": "Use the local service directly; browser origins are not accepted"})
            if self.path == "/v1/models": return self.send(200, {"object": "list", "data": [{"id": "automatecli-" + role, "object": "model"} for role in ("fixer", "reviewer")]})
            return self.send(404, {"error": "Unknown gateway endpoint"})
        def do_POST(self):
            if not self.allowed(): return self.send(403, {"error": "Local service requests only"})
            if self.path != "/v1/chat/completions": return self.send(404, {"error": "Unknown gateway endpoint"})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= 128000: raise ValueError("Missing or oversized body")
                request = json.loads(self.rfile.read(length))
                if request.get("stream") or request.get("tools"): raise ValueError("Only non-streaming requests without tools are supported")
                if request.get("model") not in ("automatecli-fixer", "automatecli-reviewer"): raise ValueError("Select automatecli-fixer or automatecli-reviewer")
                role = request["model"].removeprefix("automatecli-")
                # Readiness probes intentionally do not consume provider quota. Actual generation establishes access.
                messages = request["messages"]
                if len(messages) == 1 and '"ready"' in messages[0].get("content", ""): raise ValueError("Gateway metadata only: validate access with an actual bounded repair/review")
                scope = self.headers.get("X-AutomateCLI-Scope") or datetime.now(timezone.utc).strftime("daily-%Y-%m-%d")
                if len(scope) > 100: raise ValueError("Budget scope is too long")
                if not mutex.acquire(blocking=False): return self.send(429, {"error": "Another bounded request is active"})
                try: result = router.query(role, messages, scope)
                finally: mutex.release()
                return self.send(200, {"model": request["model"], "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps(result["output"])}}], "usage": result.get("usage", {}), "automatecli_routing": {key: value for key, value in result.items() if key != "output"}})
            except (ValueError, KeyError, OSError, TypeError): return self.send(400, {"error": "Request could not complete under the selected provider/context/budget policy. Inspect local configuration and ledger."})
    return Handler

def main():
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument("--config", required=True); parser.add_argument("--state", required=True); parser.add_argument("--port", type=int, default=11435)
    args = parser.parse_args(); server = ThreadingHTTPServer(("127.0.0.1", args.port), handler(Router(read_json(args.config), args.state)))
    print(f"AutomateCLI model gateway: http://127.0.0.1:{server.server_port}/v1 (no providers are enabled by the example configuration)", flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close()
if __name__ == "__main__": main()
