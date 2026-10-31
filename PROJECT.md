Use this Documents checkout for all future development. The application source is in [patchrecall/](patchrecall/README.md).

The current combined preview is at **http://127.0.0.1:3106**. It runs this checkout's frontend and backend with a separate comparison data directory. Existing credentials and live data were not replaced.

The b042 worktree remains a reference, available at http://127.0.0.1:3107. The original production server at http://127.0.0.1:3105 remains running.

Passes 0–6 and the features from both folders are consolidated here. See [integration-audit/REPORT.md](integration-audit/REPORT.md) for the inventory and validation.

Run project checks from `patchrecall/`:

```powershell
rtk npm run typecheck
rtk npm test
rtk npm run build -- --webpack
```
