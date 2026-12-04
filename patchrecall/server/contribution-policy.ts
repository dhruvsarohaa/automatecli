/**
 * What a project asks of contributors, read from the files it has committed.
 *
 * This is text matching, not legal judgment. Every conclusion carries the file, line and sentence it came from so the
 * person approving the pull request can read the rule themselves. A rule against AI-assisted contributions stops the
 * pull request; a contributor agreement must be confirmed as signed; a sign-off requirement is met in the commit.
 */
export type PolicyEvidence = { file: string; line: number; quote: string };
export type ContributionPolicy = {
  contributing?: string;
  /** "conditional": allowed, but only under a stated condition the contributor has to meet. */
  ai: { stance: "banned" | "conditional" | "disclosure" | "permitted" | "unknown" | "none_found"; evidence?: PolicyEvidence };
  readStatus: "complete" | "unreadable";
  readErrors: string[];
  /** Digest of the exact committed policy inputs, supplied by the repository reader. */
  digest?: string;
  sourceSha?: string;
  signOff: { required: boolean; evidence?: PolicyEvidence };
  cla: { required: boolean; evidence?: PolicyEvidence };
  conventionalCommits: boolean;
  template?: { file: string; text: string };
  filesRead: string[];
};

/** Files worth reading, by name, at the root or in .github/ or docs/. */
export function policyFiles(paths: string[]) {
  const wanted = /^(?:\.github\/|docs\/(?:[\w-]+\/)?)?(?:contribut(?:ing|e|ion)|code_of_conduct|ai[_-]?(?:policy|usage|guidelines)|code[_-]provenance|pull_request_template|readme)(?:\.md|\.rst|\.txt|\.adoc)?$/i;
  const config = /^(?:\.github\/dco\.ya?ml|\.clabot|cla\.json|\.github\/workflows\/(?:cla|dco)[\w-]*\.ya?ml|\.github\/pull_request_template\/[\w.-]+\.md)$/i;
  // A README below docs/ documents a feature, not the project's rules.
  return paths.filter(file => (wanted.test(file) && !/^docs\/.*readme/i.test(file)) || config.test(file));
}

const aiTerm = /\b(?:ai|a\.i\.|llms?|large language models?|chatgpt|copilot|generative|machine[- ]generated|ai[- ](?:generated|assisted|written|authored))\b/i;
const banTerm = /\b(?:(?:not|never) (?:be )?(?:accept(?:ed|ing)?|allow(?:ed)?|permit(?:ted)?|welcome|merge[d]?|use[d]?|submit(?:ted)?)|do not|don't|must not|may not|cannot|can't|prohibit(?:ed|s)?|forbid(?:den|s)?|bann?(?:ed|s)?|will be (?:closed|rejected)|reject(?:ed|s)?|declin(?:e[ds]?|ing))\b/i;
// Plain wording the list above misses: "No AI-generated code", "unwelcome", "disallowed". Not when the sentence says something is not required.
const plainBan = /\bno (?:ai\b|a\.i\.|llms?\b|chatgpt|copilot|generative|machine[- ]generated)|\bunwelcome\b|\bdisallow(?:ed|s)?\b/i;
const notNeeded = /\b(?:required|needed|necessary)\b/i;
// A rule with a condition ("without understanding it", "unless you can explain it") allows the work when the condition is met.
const conditionTerm =/\b(?:without|unless|as long as|provided (?:that|you)|except (?:when|where))\b|\bif\b[^,.]*(?:understand|explain|review|verify|test)[^,.]*[,]/i;
// "If you use AI, your pull request will be closed" names a consequence, so it is a ban even though it says "if".
const consequence = /\b(?:will be (?:closed|rejected|banned|declined|removed)|result in (?:a )?ban)\b/i;
// "we do not use this", "no longer required": the document mentions the practice in order to say it does not apply.
const notRequired = /\b(?:(?:do not|don't|does not|doesn't|no longer|not) (?:use|require|need|ask)|not (?:required|needed|necessary)|no (?:cla|dco)\b)/i;
const discloseTerm = /\b(?:disclos\w+|declare[ds]?|label(?:l?ed)?|indicate[ds]?|must (?:state|mention|note))\b/i;
const withoutDisclosure = /\b(?:without (?:disclos\w+|saying|stating|labell?ing)|undisclosed|unless (?:disclosed|you disclose))\b/i;
const signOffTerm = /\b(?:developer certificate of origin|signed-off-by|\bdco\b|sign(?:ed)?[- ]off (?:on )?(?:your|each|every|all|the)? ?commits?|git commit (?:-s|--signoff))/i;
const claTerm = /\b(?:contributor licen[sc]e agreement|\bcla\b|contributor agreement)\b/i;

/** Whole sentences with the line each starts on. Hard-wrapped paragraphs are joined first, so a rule is never judged from half a sentence. */
function sentences(file: string, text: string) {
  const found: PolicyEvidence[] = [];
  let block: string[] = [], start = 0, fenced = false;
  const plain = (value: string) => value.replace(/[*_`]{1,3}/g, "").replace(/\s+/g, " ").trim();
  const flush = () => {
    if (!block.length) return;
    // Emphasis markers are dropped so "**DECLINE**" reads as the word it is.
    const joined = block.join(" ").replace(/<!--.*?-->/g, " ").replace(/[*_`]{1,3}/g, "").replace(/\s+/g, " ");
    for (const part of joined.split(/(?<=[.!?])\s+(?=[A-Z"'(\[])/)) {
      const quote = part.replace(/^[\s>#-]+/, "").trim();
      // The line the sentence starts on, found by its opening words within the paragraph.
      const opening = quote.slice(0, 16), offset = block.findIndex(line => plain(line).includes(opening));
      if (quote.length >= 8) found.push({ file, line: start + Math.max(0, offset), quote });
    }
    block = [];
  };
  text.split(/\r?\n/).forEach((raw, index) => {
    if (/^\s*(?:```|~~~(?!~))/.test(raw)) { flush(); fenced = !fenced; return; }
    const line = raw.trim();
    // Blank lines, headings, list items, underlines and code lines each end the sentence being built.
    if (!line || /^(?:=+|-+|~+|\^+)$/.test(line)) { flush(); return; }
    if (fenced || /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/.test(line)) flush();
    if (!block.length) start = index + 1;
    block.push(line);
    if (fenced || /^#{1,6}\s/.test(line)) flush();
  });
  flush();
  return found;
}

/** Pure: the same files always give the same answer, so it can be tested without a repository. */
export function assessPolicy(files: Record<string, string>, readErrors: string[] = []): ContributionPolicy {
  const names = Object.keys(files);
  const policy: ContributionPolicy = { ai: { stance: "none_found" }, readStatus: readErrors.length ? "unreadable" : "complete", readErrors, signOff: { required: false }, cla: { required: false }, conventionalCommits: false, filesRead: names };
  policy.contributing = names.find(name => /contributing/i.test(name));
  const templateFile = names.find(name => /pull_request_template/i.test(name) && files[name].trim());
  if (templateFile) policy.template = { file: templateFile, text: files[templateFile].slice(0, 8000) };
  const dcoConfig = names.find(name => /dco/i.test(name) && /\.ya?ml$/i.test(name)), claConfig = names.find(name => /(?:^|\/)(?:\.clabot|cla\.json)$|workflows\/cla/i.test(name));
  if (dcoConfig) policy.signOff = { required: true, evidence: { file: dcoConfig, line: 1, quote: "A DCO check is configured for this repository." } };
  if (claConfig) policy.cla = { required: true, evidence: { file: claConfig, line: 1, quote: "A contributor agreement check is configured for this repository." } };

  for (const name of names) {
    // A pull request template asks questions; it does not state the project's rules, and a README is only read for an explicit AI rule.
    if (/pull_request_template|\.ya?ml$|\.json$|\.clabot$/i.test(name)) continue;
    const readme = /readme/i.test(name);
    for (const sentence of sentences(name, files[name])) {
      const text = sentence.quote;
      if (aiTerm.test(text) && policy.ai.stance !== "banned") {
        const isBan = banTerm.test(text) || plainBan.test(text) && !notNeeded.test(text);
        const ifClause = text.match(/\bif\b(.*?)(?:,|\bthen\b)/i)?.[1];
        if (withoutDisclosure.test(text) || (discloseTerm.test(text) && !isBan)) { if (policy.ai.stance === "none_found") policy.ai = { stance: "disclosure", evidence: sentence }; }
        else if (isBan && conditionTerm.test(text) && !consequence.test(text)) { if (policy.ai.stance !== "conditional") policy.ai = { stance: "conditional", evidence: sentence }; }
        // A condition about another activity (for example learning) is not an unconditional contribution ban.
        else if (isBan && ifClause && !aiTerm.test(ifClause)) { if (!["conditional", "unknown"].includes(policy.ai.stance)) policy.ai = { stance: "unknown", evidence: sentence }; }
        else if (isBan) policy.ai = { stance: "banned", evidence: sentence };
        else if (/\b(?:allow(?:ed)?|permit(?:ted)?|welcome|accept(?:ed)?)\b/i.test(text) && policy.ai.stance === "none_found") policy.ai = { stance: conditionTerm.test(text) || /\bonly if\b|\bif you\b/i.test(text) ? "conditional" : "permitted", evidence: sentence };
        else if (/\b(?:contribut\w*|patch\w*|pull requests?|policy|must|should|approval|case.by.case)\b/i.test(text) && policy.ai.stance === "none_found") policy.ai = { stance: "unknown", evidence: sentence };
      }
      if (readme) continue;
      if (!policy.signOff.required && signOffTerm.test(text) && !notRequired.test(text)) policy.signOff = { required: true, evidence: sentence };
      if (!policy.cla.required && claTerm.test(text) && !notRequired.test(text)) policy.cla = { required: true, evidence: sentence };
      if (/conventional commits?/i.test(text)) policy.conventionalCommits = true;
    }
  }
  return policy;
}
