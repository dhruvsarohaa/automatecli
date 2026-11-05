"""Score paired saved predictions; gate artifact promotion separately from weight training."""
import argparse
import json
import math
from pathlib import Path
from pipeline import ROLES, atomic_json, canonical, digest, now, read_json, verify_release
from providers import validate_output

def predictions(file):
    rows = [json.loads(line) for line in Path(file).read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    if len({row["id"] for row in rows}) != len(rows): raise ValueError("Duplicate prediction IDs")
    return {row["id"]: row for row in rows}
def evaluate(dataset, role, baseline_file, candidate_file, output, split="eval"):
    manifest = verify_release(dataset)
    expected = {row["id"]: row for row in (json.loads(line) for line in (Path(dataset) / role / (split + ".jsonl")).read_text().splitlines() if line.strip())}
    baseline = predictions(baseline_file); candidate = predictions(candidate_file)
    if not expected or set(expected) != set(baseline) or set(expected) != set(candidate): raise ValueError("Both models must predict exactly the same held-out IDs")
    model_ids = {}
    for label, rows in (("baseline", baseline), ("candidate", candidate)):
        ids = {row.get("modelId") for row in rows.values()}
        if len(ids) != 1 or None in ids: raise ValueError("Each prediction file must identify one model/artifact version")
        model_ids[label] = next(iter(ids))
    if model_ids["baseline"] == model_ids["candidate"]: raise ValueError("Baseline and candidate model IDs must differ")
    def score(rows):
        valid = exact = tp = fp = fn = 0; input_tokens = output_tokens = 0; latency_ms = 0; usage_cases = latency_cases = 0; costs = []; total = len(expected)
        for identifier, example in expected.items():
            row = rows[identifier]; gold = json.loads(example["messages"][-1]["content"])
            try:
                actual = row["output"] if isinstance(row.get("output"), dict) else json.loads(row["output"])
                validate_output(actual, role)
                context = json.loads(example["messages"][1]["content"])
                identity = "base" if role == "fixer" else "commit"
                if actual.get(identity) != gold[identity]: raise ValueError("Candidate identity mismatch")
                if role == "fixer":
                    if not isinstance(actual.get("edits"), list): raise ValueError("Missing edits")
                    valid += 1; exact += canonical(actual) == canonical(gold)
                else:
                    if actual.get("coverage") != "complete" or not isinstance(actual.get("findings"), list): raise ValueError("Incomplete review")
                    for finding in actual["findings"]:
                        source = next((item for item in context.get("sources", []) if item["file"] == finding["file"]), None)
                        if not source or finding.get("line", 1) > len(source["content"].split("\n")): raise ValueError("Finding outside supplied source")
                    def key(item): return (item["file"], item.get("line"), item["severity"])
                    predicted = {key(item) for item in actual["findings"]}; truth = {key(item) for item in gold["findings"]}
                    if len(predicted) != len(actual["findings"]): raise ValueError("Duplicate findings")
                    tp += len(predicted & truth); fp += len(predicted - truth); fn += len(truth - predicted); valid += 1
            except (ValueError, KeyError, TypeError):
                if role == "reviewer": fn += len(gold["findings"])
            usage = row.get("usage", {}); incoming = usage.get("input_tokens", usage.get("prompt_tokens")); outgoing = usage.get("output_tokens", usage.get("completion_tokens"))
            def number(value): return type(value) in (int, float) and math.isfinite(value) and value >= 0
            if number(incoming) and number(outgoing): input_tokens += incoming; output_tokens += outgoing; usage_cases += 1
            if number(row.get("latencyMs")): latency_ms += row["latencyMs"]; latency_cases += 1
            if number(row.get("estimatedUsd")): costs.append(row["estimatedUsd"])
        return {"cases": total, "schemaValid": valid, "schemaValidRate": valid / total, "exactRepairMatchRate": exact / total if role == "fixer" else None, "findingPrecision": tp / (tp + fp) if tp + fp else None, "findingRecall": tp / (tp + fn) if tp + fn else None, "truePositives": tp, "falsePositives": fp, "falseNegatives": fn, "inputTokens": input_tokens if usage_cases == total else None, "outputTokens": output_tokens if usage_cases == total else None, "totalLatencyMs": latency_ms if latency_cases == total else None, "estimatedUsd": sum(costs) if len(costs) == total else None, "costKnownForEveryCase": len(costs) == total}
    left, right = score(baseline), score(candidate)
    report = {"version": 1, "role": role, "datasetId": manifest["datasetId"], "split": split, "createdAt": now(), "modelIds": model_ids, "caseIds": sorted(expected), "baseline": left, "candidate": right, "predictionHashes": {"baseline": digest(Path(baseline_file).read_bytes()), "candidate": digest(Path(candidate_file).read_bytes())}, "functionalRepairSuccessEstablished": False, "qualityPass": False, "automaticPromotion": False}
    if role == "fixer": report["qualityPass"] = right["schemaValidRate"] == 1 and right["exactRepairMatchRate"] >= max(0.5, left["exactRepairMatchRate"])
    else: report["qualityPass"] = right["schemaValidRate"] == 1 and right["findingPrecision"] is not None and right["findingPrecision"] >= max(0.8, left["findingPrecision"] or 0) and right["findingRecall"] is not None and right["findingRecall"] >= (left["findingRecall"] or 0) and right["falseNegatives"] <= left["falseNegatives"]
    report["limitations"] = ["Fixer exact-match scoring is not functional repair success", "Review location/severity scoring does not validate explanation quality", "Unknown subscription/API cost is never counted as zero", "Human-reviewed independent workflow evaluation is required for promotion"]
    atomic_json(output, report); return report

def promote(job_file, evaluation_file, functional_file, registry_file, approved_by):
    job_file = Path(job_file); job = read_json(job_file); evaluation = read_json(evaluation_file); functional = read_json(functional_file)
    if not approved_by.strip() or job.get("status") != "trained_candidate" or not job.get("weightsUpdated"): raise ValueError("An actual completed training job and named approval are required")
    if evaluation.get("datasetId") != job.get("datasetId") or evaluation.get("role") != job.get("role") or evaluation.get("split") != "test" or not evaluation.get("qualityPass") or evaluation.get("candidate", {}).get("cases", 0) < 20: raise ValueError("A passing final-test comparison with at least 20 held-out cases is required")
    for name, expected in job["artifacts"].items():
        file = (job_file.parent / name).resolve()
        if job_file.parent.resolve() not in file.parents or digest(file.read_bytes()) != expected: raise ValueError("Adapter artifact changed after training")
    model_id = digest(canonical(job["artifacts"]))
    if evaluation["modelIds"]["candidate"] != model_id: raise ValueError("Evaluation must name the trained adapter artifact digest")
    if functional.get("datasetId") != job["datasetId"] or functional.get("modelId") != model_id or functional.get("role") != job["role"] or not functional.get("humanReviewed") or not functional.get("passed") or not functional.get("evidencePaths") or set(functional.get("caseIds", [])) != set(evaluation["caseIds"]): raise ValueError("Independent workflow evidence for the same held-out cases and adapter is required")
    if not functional.get("baselineComparisonPassed") or not functional.get("costAndLatencyAccepted"): raise ValueError("Independent baseline and cost/latency checks must be accepted explicitly")
    registry = read_json(registry_file) if Path(registry_file).exists() else {"version": 1, "history": [], "active": {}}
    previous = registry["active"].get(job["role"])
    entry = {"modelId": model_id, "role": job["role"], "job": str(job_file.resolve()), "evaluation": str(Path(evaluation_file).resolve()), "evaluationHash": digest(Path(evaluation_file).read_bytes()), "functionalEvidenceHash": digest(Path(functional_file).read_bytes()), "approvedBy": approved_by, "promotedAt": now()}
    registry["history"].append({"role": job["role"], "previous": previous, "next": entry}); registry["active"][job["role"]] = entry
    atomic_json(registry_file, registry); return entry

def main():
    parser = argparse.ArgumentParser(description=__doc__); sub = parser.add_subparsers(dest="command", required=True)
    compare = sub.add_parser("compare"); compare.add_argument("--dataset", required=True); compare.add_argument("--role", choices=ROLES, required=True); compare.add_argument("--baseline", required=True); compare.add_argument("--candidate", required=True); compare.add_argument("--output", required=True); compare.add_argument("--split", choices=("eval", "test"), default="eval")
    release = sub.add_parser("promote"); release.add_argument("--job", required=True); release.add_argument("--evaluation", required=True); release.add_argument("--functional-evidence", required=True); release.add_argument("--registry", required=True); release.add_argument("--approved-by", required=True)
    args = parser.parse_args()
    result = evaluate(args.dataset, args.role, args.baseline, args.candidate, args.output, args.split) if args.command == "compare" else promote(args.job, args.evaluation, args.functional_evidence, args.registry, args.approved_by)
    print(json.dumps(result, indent=2))
if __name__ == "__main__":
    try: main()
    except (ValueError, OSError, KeyError) as error: raise SystemExit(str(error))
