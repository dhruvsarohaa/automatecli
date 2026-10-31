const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '../patchrecall/src/app/studio-workspace.css');
const marker = '/* Consolidation polish: phase titles have a full row above outcome evidence. */';
const styles = `
${marker}
html .step-card-lead { display: grid; grid-template-columns: 22px minmax(0,1fr); align-items: start; gap: 8px; }
html .step-card-title { min-width: 0; overflow-wrap: anywhere; }
html .step-card-lead > .phase-evidence-meta { grid-column: 2; }
html .step-card-desc { margin-inline-start: 30px; }
html .plan-phase-card-top { display: grid; grid-template-columns: minmax(0,1fr); align-items: start; gap: 8px; }
html .plan-phase-title-wrap { display: grid; grid-template-columns: 24px minmax(0,1fr); align-items: start; gap: 8px; min-width: 0; }
html .plan-phase-title-wrap h4 { min-width: 0; overflow-wrap: anywhere; }
html .plan-phase-card-top > .phase-evidence-meta, html .plan-phase-body { margin-inline-start: 32px; }
html .phase-evidence-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
html .phase-evidence-meta > :is(.step-card-badge,.phase-status-pill,.evidence-commit) { flex: 0 1 auto; min-width: 0; max-width: 100%; }
`;

if (!fs.readFileSync(file, 'utf8').includes(marker)) {
  // Append without normalizing the existing Passes 0–6 source or line endings.
  fs.appendFileSync(file, styles);
}
console.log('Phase layout polish appended; existing stylesheet prefix preserved.');
