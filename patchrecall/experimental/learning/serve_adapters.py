"""Serve two promoted LoRA adapters on one cached base model; no inference dependency at app startup."""
import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from pipeline import canonical, digest, read_json
from providers import validate_output
from gateway import handler

def deployment(registry_file):
    registry = read_json(registry_file); entries = registry.get("active", {})
    if set(entries) != {"fixer", "reviewer"}: raise ValueError("Promote both independently evaluated adapters before serving the pair")
    jobs = {}
    for role, entry in entries.items():
        job_file = Path(entry["job"]); job = read_json(job_file)
        if job.get("status") != "trained_candidate" or not job.get("weightsUpdated") or job.get("role") != role: raise ValueError("Registry does not reference a trained role adapter")
        if entry.get("modelId") != digest(canonical(job["artifacts"])): raise ValueError("Registry adapter identity mismatch")
        for name, expected in job["artifacts"].items():
            file = (job_file.parent / name).resolve()
            if job_file.parent.resolve() not in file.parents or digest(file.read_bytes()) != expected: raise ValueError("Adapter artifact changed after promotion")
        jobs[role] = {"job": job, "adapter": str(job_file.parent / "adapter"), "modelId": entry["modelId"]}
    configs = {(item["job"]["config"]["base_model"], item["job"]["config"]["revision"]) for item in jobs.values()}
    if len(configs) != 1: raise ValueError("Shared-base serving requires the same pinned base for both adapters; otherwise run separate servers")
    return jobs

class LocalAdapters:
    def __init__(self, registry_file, allow_cpu=False):
        jobs = deployment(registry_file)
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from peft import PeftModel
        if not torch.cuda.is_available() and not allow_cpu: raise ValueError("No CUDA GPU. Explicitly choose --allow-cpu for slower inference")
        self.torch = torch; self.device = "cuda" if torch.cuda.is_available() else "cpu"; self.jobs = jobs
        config = jobs["fixer"]["job"]["config"]
        self.tokenizer = AutoTokenizer.from_pretrained(config["base_model"], revision=config["revision"], local_files_only=True, trust_remote_code=False)
        base = AutoModelForCausalLM.from_pretrained(config["base_model"], revision=config["revision"], local_files_only=True, trust_remote_code=False, use_safetensors=True, torch_dtype=torch.float16 if self.device == "cuda" else torch.float32)
        self.model = PeftModel.from_pretrained(base, jobs["fixer"]["adapter"], adapter_name="fixer", is_trainable=False)
        self.model.load_adapter(jobs["reviewer"]["adapter"], adapter_name="reviewer", is_trainable=False)
        self.model.to(self.device).eval()
    def query(self, role, messages, scope):
        if role not in self.jobs: raise ValueError("Unknown model role")
        self.model.set_adapter(role)
        inputs = self.tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True, return_dict=True, return_tensors="pt").to(self.device)
        prompt_tokens = inputs["input_ids"].shape[-1]
        if prompt_tokens > 2048: raise ValueError("Input exceeds bounded local inference context")
        with self.torch.inference_mode():
            result = self.model.generate(**inputs, do_sample=False, max_new_tokens=2048, max_time=120, pad_token_id=self.tokenizer.eos_token_id)
        generated = result[0][prompt_tokens:]; eos = self.model.generation_config.eos_token_id
        if not len(generated) or int(generated[-1]) not in (eos if isinstance(eos, list) else [eos]): raise ValueError("Local generation stopped before complete EOS; no complete result")
        output = validate_output(json.loads(self.tokenizer.decode(generated, skip_special_tokens=True)), role)
        return {"output": output, "provider": "promoted-local-adapter", "model": self.jobs[role]["modelId"], "billing": "local", "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": len(generated)}, "estimatedUsd": None, "cached": False, "additionalRequests": 1, "scope": scope}

def main():
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument("--registry", required=True); parser.add_argument("--port", type=int, default=8000); parser.add_argument("--allow-cpu", action="store_true"); parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    if args.check_only: print(json.dumps({"status": "artifacts_verified", "models": {role: item["modelId"] for role, item in deployment(args.registry).items()}})); return
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler(LocalAdapters(args.registry, args.allow_cpu)))
    print(f"Serving promoted fixer/reviewer adapters at http://127.0.0.1:{args.port}/v1", flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close()
if __name__ == "__main__":
    try: main()
    except (ValueError, OSError, KeyError, ImportError) as error: raise SystemExit(str(error))
