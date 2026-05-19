import { normalizePhone, normalizeWebsite } from "./normalization.js";

function clean(value = "") {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function tokens(value = "") {
  return new Set(clean(value).split(/\s+/).filter(Boolean).map(stemToken));
}

function stemToken(token) {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

export function similarity(a = "", b = "") {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return 0;
  const intersection = [...left].filter((token) => right.has(token)).length;
  const union = new Set([...left, ...right]).size;
  return intersection / union;
}

export function scoreDuplicate(a, b) {
  let score = 0;
  const reasons = [];

  if (a.email && b.email && a.email === b.email) {
    score += 0.55;
    reasons.push("same email");
  }

  if (a.mobile_number && b.mobile_number && normalizePhone(a.mobile_number) === normalizePhone(b.mobile_number)) {
    score += 0.35;
    reasons.push("same phone");
  }

  if (a.website && b.website && normalizeWebsite(a.website) === normalizeWebsite(b.website)) {
    score += 0.2;
    reasons.push("same website");
  }

  const companyScore = similarity(a.company_name, b.company_name);
  const nameScore = similarity(a.full_name, b.full_name);
  if (companyScore >= 0.66) {
    score += 0.18;
    reasons.push("similar company");
  }
  if (nameScore >= 0.66) {
    score += 0.18;
    reasons.push("similar name");
  }

  return { score: Math.min(score, 1), reasons };
}

export function detectDuplicates(leads, threshold = 0.55) {
  const matches = new Map(leads.map((lead) => [lead.lead_id, []]));

  for (let i = 0; i < leads.length; i += 1) {
    for (let j = i + 1; j < leads.length; j += 1) {
      const result = scoreDuplicate(leads[i], leads[j]);
      if (result.score >= threshold) {
        const matchA = { lead_id: leads[j].lead_id, score: result.score, reasons: result.reasons };
        const matchB = { lead_id: leads[i].lead_id, score: result.score, reasons: result.reasons };
        matches.get(leads[i].lead_id).push(matchA);
        matches.get(leads[j].lead_id).push(matchB);
      }
    }
  }

  return matches;
}
