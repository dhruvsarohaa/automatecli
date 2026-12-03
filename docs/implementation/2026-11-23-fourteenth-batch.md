# November 23, 2026 — Customer runner diagnosis

`runner doctor` runs before enrollment. It checks the Node permission profile, Git, Docker client presence and the local Ollama service. A policy and alias select the exact Git executable, loopback URL and pinned model. The shared model probe distinguishes a missing tag, a changed digest and an unavailable service. The command sends a GET for model metadata. It reports only status and runtime versions, leaving paths, model names, digests and credentials out of the JSON output. [Runner operator guide](../../patchrecall/server/hosted/runner.md)

The Windows fixture verified all readiness states through the installed launcher, with zero inference requests during diagnosis. All 10 hosted runner integration tests and typecheck passed. The standalone bundle also exercised the command against an owned native Ollama process and verified the installed Qwen2.5-Coder 7B digest, Git 2.55.0.windows.5 and Node 26.13. The owned Ollama process exited after the check. This run used model metadata and incurred ₹0 in service costs.

Ubuntu WSL ran the installed diagnostic on checksum-verified Node 24.22.1. It found Git 2.53.0 and the Docker client, reported the absent Ollama service and exited `1` for the configured repair profile. The launcher removed the temporary installation afterward. [Node.js release checksums](https://nodejs.org/en/blog/release/v24.22.1/#shasums)

Linux Secret Service enrollment, live inference in the installed runner, busy-model handling in the hosted journey and the remaining release gates remain open. [Implementation plan](../../AUTOMATECLI_SAAS_IMPLEMENTATION_PLAN_2026-11-16.md)
