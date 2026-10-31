import copy
import json
from pathlib import Path
import tempfile
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import unittest
from unittest.mock import patch
from pipeline import approve, atomic_json, canonical, digest, import_records, no_secret, prepare, validate, verify_release
from train import encode_example, plan
from evaluate import evaluate, promote
from providers import Router, endpoint, native_arguments, native, compatible

def sample(group="repo-a", role="fixer", index=0):
    before = f"export const value{index}=()=>{index};\n"; after = f"export const value{index}=()=>{index+1};\n"
    base, candidate = "a" * 40, "b" * 40
    context = {"task": f"Repair case {index}", "base": base, "sources": [{"file": f"source{index}.mjs", "content": before, "sha256": digest(before)}]}
    target = {"base": base, "edits": [{"file": f"source{index}.mjs", "before_sha256": digest(before), "content": after}]}
    if role == "reviewer":
        context["commit"] = candidate
        target = {"commit": candidate, "coverage": "complete", "summary": "Human-adjudicated test fixture only", "findings": [{"file": f"source{index}.mjs", "line": 1, "severity": "high", "body": "Incorrect value for the specified input"}]}
    return {"version": 1, "id": digest(group + role + str(index))[:40], "runId": "test", "attempt": 1, "role": role, "projectGroup": group, "provenance": {"origin": "import", "fixture": False, "source": "Unit test in a temporary directory, not production data", "license": "unknown", "rightsApproved": False}, "evidence": {"baseSha": base, "candidateSha": candidate, "checksPassed": True, "reviewedSha": candidate, "findings": 0, "protectedFilesChanged": False, "limitations": []}, "messages": [{"role": "system", "content": "Unit-test schema"}, {"role": "user", "content": canonical(context)}, {"role": "assistant", "content": canonical(target)}], "disposition": "quarantine"}

class PipelineTests(unittest.TestCase):
    def setUp(self): self.temp = tempfile.TemporaryDirectory(); self.root = Path(self.temp.name); self.inbox = self.root / "inbox"; self.inbox.mkdir()
    def tearDown(self): self.temp.cleanup()
    def add(self, record, approved=True):
        atomic_json(self.inbox / (record["id"] + ".json"), record)
        if approved: approve(self.inbox, record["id"], "test-curator", "test-owned", "independent test evidence (synthetic unit fixture)")
    def ready_dataset(self):
        for bucket in (0, 1, 2):
            group = next(f"group-{bucket}-{index}" for index in range(100) if int(digest(f"group-{bucket}-{index}")[:8], 16) % 10 == bucket)
            for role in ("fixer", "reviewer"): self.add(sample(group, role, bucket + 100))
            clean = sample(group, "reviewer", bucket + 1100); target = json.loads(clean["messages"][-1]["content"]); target["findings"] = []; clean["messages"][-1]["content"] = canonical(target); self.add(clean)
        release = self.root / "release"; result = prepare(self.inbox, release, 1, 1, 1); self.assertEqual(result["status"], "ready"); return release, result
    def test_approvals_and_failed_fixes_are_not_automatic(self):
        record = sample(); self.add(record, approved=False)
        with self.assertRaisesRegex(ValueError, "Explicit rights"): validate(record, approved=True)
        record["evidence"]["checksPassed"] = False
        with self.assertRaisesRegex(ValueError, "failed candidate"): validate(record)
        record = sample(); record["evidence"]["reviewedSha"] = ""
        with self.assertRaisesRegex(ValueError, "completed no-findings"): validate(record)
    def test_fixture_secrets_and_protected_targets_are_rejected(self):
        record = sample(); record["provenance"]["fixture"] = True
        with self.assertRaisesRegex(ValueError, "Fixture"): validate(record)
        with self.assertRaisesRegex(ValueError, "secret"): no_secret({"messages": [{"content": json.dumps({"source": 'const password="abcdefghij-private";'})}]})
        record = sample(); target = json.loads(record["messages"][-1]["content"]); target["edits"][0]["file"] = "test/check.mjs"; record["messages"][-1]["content"] = canonical(target)
        with self.assertRaisesRegex(ValueError, "protected"): validate(record)
    def test_import_strips_preexisting_approval_and_never_overwrites(self):
        record = sample(); record["disposition"] = "approved"; record["approval"] = {"approvedBy": "untrusted dataset"}; record["provenance"]["rightsApproved"] = True
        source = self.root / "external.jsonl"; source.write_text(canonical(record) + "\n")
        import_records(source, self.inbox); saved = json.loads((self.inbox / (record["id"] + ".json")).read_text())
        self.assertEqual(saved["disposition"], "quarantine"); self.assertNotIn("approval", saved); self.assertFalse(saved["provenance"]["rightsApproved"])
        with self.assertRaises(FileExistsError): import_records(source, self.inbox)
    def test_group_disjoint_release_is_immutable_and_tampering_is_detected(self):
        release, manifest = self.ready_dataset(); verify_release(release)
        assignments = manifest["groups"]; self.assertEqual({item["split"] for item in assignments.values()}, {"train", "eval", "test"})
        with self.assertRaisesRegex(ValueError, "already exists"): prepare(self.inbox, release, 1, 1, 1)
        (release / "fixer/train.jsonl").write_text("tampered")
        with self.assertRaisesRegex(ValueError, "changed after release"): verify_release(release)
    def test_duplicate_code_unions_fork_groups_before_split(self):
        self.add(sample("fork-a", "fixer", 1)); self.add(sample("fork-b", "reviewer", 1))
        result = prepare(self.inbox, self.root / "release", 1, 1, 1)
        self.assertEqual(result["groups"]["fork-a"]["family"], result["groups"]["fork-b"]["family"])
        self.assertEqual(result["groups"]["fork-a"]["split"], result["groups"]["fork-b"]["split"])
        self.assertEqual(result["status"], "blocked")
    def test_missing_data_produces_blocked_manifest_and_training_plan(self):
        result = prepare(self.inbox, self.root / "empty")
        self.assertEqual(result["status"], "blocked"); self.assertTrue(result["blockers"])
        config = json.loads(Path(__file__).with_name("training-config.json").read_text())
        report = plan(self.root / "empty", config, "fixer"); self.assertFalse(report["weightsUpdated"]); self.assertEqual(report["status"], "blocked")
    def test_assistant_only_loss_mask_and_no_truncation(self):
        class Tokenizer:
            def apply_chat_template(self, messages, tokenize, add_generation_prompt): return [1, 2, 3] if add_generation_prompt else [1, 2, 3, 4, 5]
        row = encode_example(Tokenizer(), [{"role": "user"}, {"role": "assistant"}], 10)
        self.assertEqual(row["labels"], [-100, -100, -100, 4, 5])
        with self.assertRaisesRegex(ValueError, "exceeds token"): encode_example(Tokenizer(), [{}, {}], 4)
    def test_paired_evaluation_and_fake_promotion_are_rejected(self):
        release, manifest = self.ready_dataset(); role = "fixer"
        cases = [json.loads(line) for line in (release / role / "test.jsonl").read_text().splitlines()]
        for label in ("baseline", "candidate"):
            rows = [{"id": case["id"], "modelId": label, "output": json.loads(case["messages"][-1]["content"]), "usage": {}, "estimatedUsd": None} for case in cases]
            (self.root / (label + ".jsonl")).write_text("\n".join(canonical(row) for row in rows))
        result = evaluate(release, role, self.root / "baseline.jsonl", self.root / "candidate.jsonl", self.root / "evaluation.json", "test")
        self.assertTrue(result["qualityPass"]); self.assertFalse(result["functionalRepairSuccessEstablished"]); self.assertIsNone(result["candidate"]["estimatedUsd"])
        atomic_json(self.root / "job.json", {"status": "planned", "weightsUpdated": False}); atomic_json(self.root / "functional.json", {})
        with self.assertRaisesRegex(ValueError, "actual completed training"): promote(self.root / "job.json", self.root / "evaluation.json", self.root / "functional.json", self.root / "registry.json", "test-curator")

class ProviderTests(unittest.TestCase):
    def setUp(self): self.temp = tempfile.TemporaryDirectory(); self.root = Path(self.temp.name)
    def tearDown(self): self.temp.cleanup()
    def config(self):
        return {"allow_remote": True, "allow_unknown_subscription_cost": False, "cache_epoch": "test-only", "limits": {"max_input_bytes": 64000, "max_output_tokens": 100, "max_calls": 3, "max_estimated_usd": 0.01, "timeout_seconds": 10}, "roles": {"fixer": ["local", "api"], "reviewer": ["local", "api"]}, "providers": [{"id": "local", "kind": "compatible", "enabled": True, "billing": "local", "base_url": "http://127.0.0.1:1234/v1", "model": "test-local"}, {"id": "api", "kind": "compatible", "enabled": True, "billing": "api", "base_url": "https://example.invalid/v1", "model": "test-api", "usd_per_million": {"input": 1, "output": 1}, "rate_source": "synthetic test rate"}]}
    def messages(self): return [{"role": "user", "content": "synthetic test input"}]
    def output(self): return {"base": "a" * 40, "edits": []}
    def test_cache_consumes_no_additional_call_and_quarantines_trace(self):
        calls = []
        def transport(*args): calls.append(args[0]["id"]); return self.output(), {}
        router = Router(self.config(), self.root, transport)
        first = router.query("fixer", self.messages(), "test"); second = router.query("fixer", self.messages(), "test")
        self.assertFalse(first["cached"]); self.assertTrue(second["cached"]); self.assertEqual(calls, ["local"])
        trace = json.loads(next(self.root.glob("trace-*.json")).read_text()); self.assertFalse(trace["trainingEligible"]); self.assertEqual(trace["disposition"], "quarantine")
    def test_fallback_reserves_cost_and_enforces_call_and_context_limits(self):
        config = self.config(); config["limits"]["max_calls"] = 2
        def transport(provider, *_):
            if provider["id"] == "local": raise ValueError("Synthetic local outage")
            return self.output(), {}
        router = Router(config, self.root, transport); result = router.query("fixer", self.messages(), "test")
        self.assertEqual(result["provider"], "api"); self.assertGreater(result["estimatedUsd"], 0)
        with self.assertRaisesRegex(ValueError, "call budget"): router.query("fixer", [{"role": "user", "content": "different test input"}], "test")
        with self.assertRaisesRegex(ValueError, "context budget"): router.query("fixer", [{"role": "user", "content": "x" * 65000}], "other")
    def test_remote_and_subscription_routes_require_explicit_opt_in(self):
        config = self.config(); config["allow_remote"] = False; config["providers"][0]["enabled"] = False
        with self.assertRaisesRegex(ValueError, "No enabled affordable"): Router(config, self.root).query("fixer", self.messages(), "test")
        config["allow_remote"] = True; config["roles"]["fixer"] = ["account"]; config["providers"].append({"id": "account", "kind": "claude", "enabled": True, "billing": "subscription"})
        with self.assertRaisesRegex(ValueError, "No enabled affordable"): Router(config, self.root).query("fixer", self.messages(), "test")
        config["allow_unknown_subscription_cost"] = True
        result = Router(config, self.root, lambda *_: (self.output(), {})).query("fixer", self.messages(), "test")
        self.assertIsNone(result["estimatedUsd"])
    def test_missing_prices_and_malformed_output_never_fall_through_as_free(self):
        config = self.config(); config["providers"][0]["enabled"] = False; config["providers"][1].pop("usd_per_million")
        with self.assertRaisesRegex(ValueError, "rate estimates"): Router(config, self.root).query("fixer", self.messages(), "test")
        config = self.config(); config["roles"]["fixer"] = ["local"]
        with self.assertRaisesRegex(ValueError, "No enabled affordable"): Router(config, self.root, lambda *_: ({"invalid": True}, {})).query("fixer", self.messages(), "test")
    def test_endpoints_and_native_flags_keep_account_auth_out_of_prompts(self):
        for invalid in ("http://remote.example/v1", "https://key@host/v1", "https://host/v1?key=value"):
            with self.assertRaises(ValueError): endpoint(invalid)
        args = native_arguments({"kind": "claude", "command": ["test-native-executable"], "model": "test-model"}, "reviewer", self.root)
        self.assertIn("--tools=", args); self.assertIn("--no-session-persistence", args); self.assertNotIn("--bare", args); self.assertNotIn("--dangerously-skip-permissions", args)
    def test_lock_requires_explicit_recovery_after_interruption(self):
        (self.root / "request.lock").write_text("test-only")
        with self.assertRaisesRegex(ValueError, "previous process stopped"): Router(self.config(), self.root).query("fixer", self.messages(), "test")
    def test_real_http_transport_and_redirect_rejection_use_only_fixture_server(self):
        requests = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_POST(self):
                request = json.loads(self.rfile.read(int(self.headers["Content-Length"]))); requests.append(request)
                if request["model"] == "redirect": self.send_response(302); self.send_header("Location", "/other"); self.end_headers(); return
                payload = canonical({"choices": [{"finish_reason": "stop", "message": {"content": canonical({"base": "a" * 40, "edits": []})}}], "usage": {"prompt_tokens": 12, "completion_tokens": 9}}).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(payload)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler); worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        try:
            provider = {"base_url": f"http://127.0.0.1:{server.server_port}/v1", "model": "fixture"}
            output, usage = compatible(provider, self.messages(), "fixer", 100, 10)
            self.assertEqual(output["edits"], []); self.assertEqual(usage["prompt_tokens"], 12)
            provider["model"] = "redirect"
            with self.assertRaises(Exception): compatible(provider, self.messages(), "fixer", 100, 10)
            self.assertEqual(len(requests), 2)
        finally: server.shutdown(); server.server_close(); worker.join()
    def test_native_transport_uses_dummy_process_without_inherited_api_key(self):
        program = 'import os,json,sys; assert "ANTHROPIC_API_KEY" not in os.environ; print(json.dumps({"authMethod":"claude.ai"} if "auth" in sys.argv else {"subtype":"success","structured_output":{"base":"a"*40,"edits":[]},"usage":{}}))'
        with patch.dict("os.environ", {"ANTHROPIC_API_KEY": "synthetic-test-value"}):
            output, _ = native({"kind": "claude", "command": [sys.executable, "-c", program]}, self.messages(), "fixer", 100, 10)
        self.assertEqual(output["edits"], [])

if __name__ == "__main__": unittest.main(verbosity=2)
