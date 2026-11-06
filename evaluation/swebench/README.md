# SWE-bench Verified: setup and run order

Read [PROTOCOL.md](PROTOCOL.md) first. This file is the practical side: how to set up the official harness on a Windows machine with WSL, and the order of commands. Everything below that touches Docker, Python, Hugging Face or a model has not been run on this machine yet. The code was tested with stand-ins only, so expect to fix small things in the pilot.

All `npm run swebench` commands run from `patchrecall/`. `npm run swebench -- --help` lists every option.

## 1. What to install (once)

The harness runs best on Linux. On Windows use WSL Ubuntu with Docker Desktop's WSL integration.

- **Disk:** the official guidance is about 120 GB free for the images. Keep them on a drive with room. Docker Desktop's disk image location is in its settings.
- **Memory and cores:** the official guidance is 16 GB RAM and 8 cores. Docker Desktop uses WSL, so cap it in `%UserProfile%\.wslconfig`:

  ```
  [wsl2]
  memory=12GB
  processors=8
  ```

  Then `wsl --shutdown` and start Docker Desktop again.
- **`--max-workers`:** the harness's own advice is about three quarters of the cores, up to 24. On 8 cores with 16 GB, use 4 (this is the default of `grade`). Use 2 if the machine starts swapping. More workers do not make a single instance faster.
- **Docker Desktop:** Settings, Resources, WSL integration, switch on Ubuntu. In Ubuntu, `docker ps` must work without `sudo`.
- **Python 3.11 venv in Ubuntu:**

  ```bash
  sudo apt install -y python3.11 python3.11-venv   # on Ubuntu 22.04 add the deadsnakes PPA first
  python3.11 -m venv ~/swebench-venv
  ~/swebench-venv/bin/pip install "swebench==<the version you will register>"
  ~/swebench-venv/bin/python -m swebench.harness.run_evaluation --help
  ```

  Pin the version. The harness's flags and report layout changed between releases; this repository was written against the report layout with `schema_version` 2 and the flags `--dataset_name`, `--split`, `--predictions_path`, `--max_workers`, `--run_id`, `--instance_ids`, `--timeout` and `--namespace`. Check them against `--help` for your version.

Then in `patchrecall/`: `npm ci` as usual. Nothing else is needed on the Windows side. Git needs network access the first time each upstream repository is cloned into the repository cache (`evaluation/work/swebench-repos`, ignored by git).

## 2. The dataset file

The harness and this repository both read one local JSONL file. Make it once, in Ubuntu, from a pinned dataset revision:

```bash
~/swebench-venv/bin/python - <<'PY'
from huggingface_hub import HfApi
from datasets import load_dataset
revision = HfApi().dataset_info("princeton-nlp/SWE-bench_Verified").sha
print("dataset revision:", revision)
load_dataset("princeton-nlp/SWE-bench_Verified", split="test", revision=revision).to_json("swebench_verified.jsonl")
PY
sha256sum swebench_verified.jsonl
```

Record the revision and the SHA-256 in the protocol (`Dataset revision`, `Dataset file SHA-256`). The file holds 500 rows. Keep it outside the repository, or in `evaluation/work/` (ignored by git).

## 3. Select the instances

```
npm run swebench -- select --dataset <file> --out ../evaluation/swebench/instances.json
```

This draws the 100 instances (and the 10 pilot instances inside them) with the seed in the protocol and prints how many came from each repository. Commit `instances.json`, and put its SHA-256 in the protocol (`Instance list SHA-256`). A registered run recomputes the selection and refuses if it differs.

## 4. Check the harness with no model: gold-check

```
npm run swebench -- gold-check --dataset <file> --out ../evaluation/runs/gold ^
  --python "wsl -d Ubuntu -- /home/<you>/swebench-venv/bin/python" --run
```

This writes the dataset's own correct patches for the 10 pilot instances as predictions and passes them through the official harness. All 10 must come back resolved. If they do not, the setup is wrong (images, Docker, versions) and no model run is worth starting. It costs no model calls. It also pulls or builds the 10 instance images, which the next steps need.

Without `--run` it only writes the predictions and prints the exact command, so you can run it yourself in Ubuntu from the `gold` folder.

Check the image names the check runner expects against what Docker now has:

```
docker images | grep sweb.eval
```

The expected name is `swebench/sweb.eval.x86_64.<id with __ written _1776_, lower case>:latest`. If your harness version names them differently, pass `--docker-namespace` and `--docker-tag` to `run`, and `--namespace` to `grade`, so that both use the same images.

## 5. Pilot

In the app, set the coding model and engine you intend to register (the harness reads the app's saved settings and never writes them; `--settings <dir>` points elsewhere). Then:

```
npm run swebench -- run --pilot --dry-run --dataset <file>      # the plan, nothing runs
npm run swebench -- run --pilot --dataset <file> --reviewer local --review-model <name>
```

A pilot runs the 10 pilot instances under both conditions, so 20 runs. It checks that the stack works end to end and that the per-repository test commands do what the table in the protocol says. It is capped at 150 model calls unless you pass `--budget-calls` or `--budget-usd`. It refuses to start if an instance image is missing locally. Every pilot record is labelled pilot, and a pilot is never reported as a result.

Then grade it:

```
npm run swebench -- grade --run ../evaluation/runs/<the pilot folder> --dataset <file> ^
  --python "wsl -d Ubuntu -- /home/<you>/swebench-venv/bin/python" --max-workers 4
```

Read `summary.md`, the `By repository` table, the number of runs where no test was selected, and any invalid runs. Use what you learn to fix the check mapping for repositories marked unverified, before registering.

To grade on another machine, use `--print-only` to prepare `grade/<condition>/` folders and print the commands, run them there, copy the folders back and run `grade` again with `--ingest-only`.

## 6. Register, then run

1. Fill every `TBD` line in `PROTOCOL.md`: model, dataset revision, dataset hash, instance list hash, swebench version, verify reviewer (`local:<name>` or `hosted`), the two budget caps.
2. Commit the protocol and `instances.json`.
3. `npm run swebench -- run --dataset <file> --reviewer ...` with no `--pilot`. It refuses while any placeholder remains, while the protocol has uncommitted changes, if the model, dataset, instance list, reviewer or loop attempts differ from the protocol, or if an instance image is missing.
4. `npm run swebench -- grade ... --swebench-version <registered version>`.
5. Copy the run folder to `evaluation/swebench/results/<name>/` and commit it with the protocol hash.

## Where things are

| Path | What it is |
| --- | --- |
| `patchrecall/eval/swebench/agent-view.ts` | The six-field view of an instance. The only thing the agent and the checks are built from |
| `patchrecall/eval/swebench/checks.ts` | `CheckRunner`: Docker and stub implementations, and the `check` command the Workflow runs |
| `patchrecall/eval/swebench/repos.ts` | Per-repository test commands and the diff-to-tests rule (the table in the protocol) |
| `patchrecall/eval/swebench/gold.ts` | The only code that reads the gold patch (`gold-check`) |
| `patchrecall/eval/swebench/grade.ts` | The harness command line and report ingestion |
| `patchrecall/cli/swebench.ts` | `select`, `run`, `grade`, `gold-check` |
