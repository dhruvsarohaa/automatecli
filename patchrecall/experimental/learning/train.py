"""Plan or explicitly run separate LoRA fine-tuning jobs. Planning never downloads weights."""
import argparse
import importlib.util
import json
import platform
import re
from pathlib import Path
from pipeline import ROLES, atomic_json, canonical, digest, now, read_json, verify_release

def encode_example(tokenizer, messages, max_length):
    prefix = tokenizer.apply_chat_template(messages[:-1], tokenize=True, add_generation_prompt=True)
    full = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=False)
    if full[:len(prefix)] != prefix: raise ValueError("Tokenizer chat prefix is not stable; refuse incorrect assistant-only loss masking")
    if len(full) > max_length: raise ValueError("Example exceeds token budget; curate a shorter complete example rather than truncating its target")
    if len(prefix) >= len(full): raise ValueError("No assistant target tokens")
    return {"input_ids": full, "attention_mask": [1] * len(full), "labels": [-100] * len(prefix) + full[len(prefix):]}

def plan(dataset, config, role, allow_cpu=False):
    blockers = []
    manifest = None
    try: manifest = verify_release(dataset)
    except (ValueError, OSError, KeyError) as error: blockers.append(str(error))
    if role not in ROLES: blockers.append("Select fixer or reviewer")
    if not re.fullmatch(r"[a-f0-9]{40}", config.get("revision", "")): blockers.append("Pin an immutable 40-character base model revision")
    for key in ("base_model", "license", "max_length", "epochs", "learning_rate", "lora_rank", "lora_alpha", "gradient_accumulation_steps"):
        if not config.get(key): blockers.append(f"Missing training config: {key}")
    if not 256 <= config.get("max_length", 0) <= 4096 or not 1 <= config.get("epochs", 0) <= 5 or not 1 <= config.get("lora_rank", 0) <= 64: blockers.append("Training configuration exceeds the bounded recipe")
    dependencies = {name: importlib.util.find_spec(name) is not None for name in ("torch", "transformers", "peft", "accelerate")}
    if not all(dependencies.values()): blockers.append("Install the separate training environment requirements")
    device = "not_checked"
    if dependencies["torch"]:
        import torch
        device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cpu" and not allow_cpu: blockers.append("CUDA GPU unavailable. Provide a GPU worker or explicitly choose slow CPU training")
    elif not allow_cpu: blockers.append("GPU worker not established")
    return {"status": "blocked" if blockers else "ready_to_train", "role": role, "weightsUpdated": False, "baseModel": config.get("base_model"), "revision": config.get("revision"), "datasetId": manifest.get("datasetId") if manifest else None, "dependencies": dependencies, "device": device, "blockers": blockers, "recipe": "Independent LoRA adapter per role; assistant-only loss; complete examples; no online weight updates", "counts": manifest.get("counts") if manifest else None}

def train(dataset, output, config, role, allow_cpu=False):
    report = plan(dataset, config, role, allow_cpu)
    if report["status"] != "ready_to_train": raise ValueError(canonical(report))
    output = Path(output)
    if output.exists(): raise ValueError("Choose a new adapter job directory; never overwrite a deployed model")
    # Imports and downloads occur only after an explicit --execute and all data/environment gates pass.
    import torch
    import transformers
    import peft
    from transformers import AutoTokenizer, AutoModelForCausalLM, Trainer, TrainingArguments, set_seed
    from peft import LoraConfig, get_peft_model
    set_seed(42)
    manifest = verify_release(dataset)
    tokenizer = AutoTokenizer.from_pretrained(config["base_model"], revision=config["revision"], trust_remote_code=False)
    if tokenizer.pad_token_id is None: tokenizer.pad_token = tokenizer.eos_token
    rows = {}
    for split in ("train", "eval"): # The sealed final test split is never loaded by training.
        rows[split] = [encode_example(tokenizer, json.loads(line)["messages"], config["max_length"]) for line in (Path(dataset) / role / (split + ".jsonl")).read_text().splitlines() if line.strip()]
    cuda = torch.cuda.is_available(); bf16 = cuda and torch.cuda.is_bf16_supported()
    dtype = torch.bfloat16 if bf16 else torch.float16 if cuda else torch.float32
    model = AutoModelForCausalLM.from_pretrained(config["base_model"], revision=config["revision"], trust_remote_code=False, use_safetensors=True, torch_dtype=dtype)
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(task_type="CAUSAL_LM", r=config["lora_rank"], lora_alpha=config["lora_alpha"], lora_dropout=0.05, target_modules=["q_proj", "k_proj", "v_proj", "o_proj"]))
    model.enable_input_require_grads()
    def collate(batch):
        length = max(len(row["input_ids"]) for row in batch)
        return {key: torch.tensor([row[key] + [(-100 if key == "labels" else 0 if key == "attention_mask" else tokenizer.pad_token_id)] * (length - len(row[key])) for row in batch], dtype=torch.long) for key in ("input_ids", "attention_mask", "labels")}
    output.mkdir(parents=True, exist_ok=False)
    atomic_json(output / "job.json", {**report, "status": "preparing", "config": config, "startedAt": now()})
    args = TrainingArguments(output_dir=str(output), num_train_epochs=config["epochs"], learning_rate=config["learning_rate"], per_device_train_batch_size=1, per_device_eval_batch_size=1, gradient_accumulation_steps=config["gradient_accumulation_steps"], gradient_checkpointing=True, bf16=bf16, fp16=cuda and not bf16, use_cpu=not cuda, report_to="none", eval_strategy="epoch", save_strategy="epoch", save_total_limit=2, logging_steps=10, seed=42, data_seed=42, optim="adamw_torch", remove_unused_columns=False)
    trainer = Trainer(model=model, args=args, train_dataset=rows["train"], eval_dataset=rows["eval"], data_collator=collate, processing_class=tokenizer)
    atomic_json(output / "job.json", {**report, "status": "training", "config": config, "startedAt": now()})
    try:
        result = trainer.train(); metrics = trainer.evaluate()
        model.save_pretrained(output / "adapter", safe_serialization=True); tokenizer.save_pretrained(output / "adapter")
        saved = {str(file.relative_to(output)): digest(file.read_bytes()) for file in (output / "adapter").glob("*") if file.is_file()}
        report.update(status="trained_candidate", weightsUpdated=True, finishedAt=now(), trainMetrics=result.metrics, validationLoss=metrics, datasetId=manifest["datasetId"], config=config, python=platform.python_version(), versions={"torch": torch.__version__, "transformers": transformers.__version__, "peft": peft.__version__}, artifacts=saved, promoted=False, qualityImprovementEstablished=False)
        atomic_json(output / "job.json", report)
        del trainer, model
        import gc
        gc.collect()
        if torch.cuda.is_available(): torch.cuda.empty_cache()
        return report
    except Exception as error:
        atomic_json(output / "job.json", {**report, "status": "failed", "weightsUpdated": False, "errorType": type(error).__name__, "promoted": False})
        raise

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True); parser.add_argument("--config", default=str(Path(__file__).with_name("training-config.json"))); parser.add_argument("--role", required=True, choices=ROLES); parser.add_argument("--output", required=True); parser.add_argument("--execute", action="store_true"); parser.add_argument("--allow-cpu", action="store_true")
    args = parser.parse_args(); config = read_json(args.config)
    if args.execute: result = train(args.dataset, args.output, config, args.role, args.allow_cpu)
    else:
        result = plan(args.dataset, config, args.role, args.allow_cpu); atomic_json(Path(args.output).with_name(Path(args.output).name + "-" + args.role + "-plan.json"), result)
    print(json.dumps(result, indent=2))
if __name__ == "__main__":
    try: main()
    except (ValueError, OSError, KeyError) as error: raise SystemExit(str(error))
