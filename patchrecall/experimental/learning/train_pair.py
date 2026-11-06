"""Prepare or execute two sequential role jobs on a user-provisioned worker. No automatic deployment."""
import argparse
import json
from pathlib import Path
from pipeline import atomic_json, read_json
from train import plan, train

def main():
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument("--dataset", required=True); parser.add_argument("--output", required=True); parser.add_argument("--config", default=str(Path(__file__).with_name("training-config.json"))); parser.add_argument("--execute", action="store_true"); parser.add_argument("--allow-cpu", action="store_true")
    args = parser.parse_args(); config = read_json(args.config)
    plans = {role: plan(args.dataset, config, role, args.allow_cpu) for role in ("fixer", "reviewer")}
    result = {"status": "blocked" if any(item["status"] != "ready_to_train" for item in plans.values()) else "ready_to_train", "roles": plans, "weightsUpdated": False, "automaticPromotion": False}
    output = Path(args.output); output.mkdir(parents=True, exist_ok=True); atomic_json(output / "pair-plan.json", result)
    if args.execute:
        if result["status"] != "ready_to_train": raise ValueError("Both role jobs must pass their data/environment gates; inspect pair-plan.json")
        result["jobs"] = {}
        for role in ("fixer", "reviewer"): result["jobs"][role] = train(args.dataset, output / role, config, role, args.allow_cpu)
        result.update(status="trained_candidates", weightsUpdated=True); atomic_json(output / "pair-result.json", result)
    print(json.dumps(result, indent=2))
if __name__ == "__main__":
    try: main()
    except (ValueError, OSError, KeyError) as error: raise SystemExit(str(error))
