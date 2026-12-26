/** Company Career Email Finder & DNS MX Verifier.
 *  When a job alert comes from an aggregator (beBee, LinkedIn, Indeed, Google Alerts) without a direct
 *  company recruiter email, looks up the company's PUBLISHED career/HR email on its official domain,
 *  verifies domain match + DNS MX records, and never fabricates unverified or aggregator emails. */

import dns from "node:dns/promises";
import { isValidRecruiterEmail } from "./spamFilter.js";

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// Known official domains & career URLs for major semiconductor, vacuum & precision OEMs
const KNOWN_COMPANY_DOMAINS = [
  { match: /\bnxp\b/i, domain: "nxp.com", careerUrl: "https://nxp.wd3.myworkdayjobs.com/careers" },
  { match: /\bapplied\s+materials\b/i, domain: "appliedmaterials.com", altDomains: ["amat.com"], careerUrl: "https://careers.appliedmaterials.com" },
  { match: /\blam\s+research\b/i, domain: "lamresearch.com", careerUrl: "https://careers.lamresearch.com" },
  { match: /\basm\s+international\b|\basm\b/i, domain: "asm.com", careerUrl: "https://www.asm.com/careers" },
  { match: /\basml\b/i, domain: "asml.com", careerUrl: "https://www.asml.com/en/careers" },
  { match: /\btokyo\s+electron\b|\btel\b/i, domain: "tel.com", careerUrl: "https://www.tel.com/careers/" },
  { match: /\bkla\b/i, domain: "kla.com", careerUrl: "https://kla.wd1.myworkdayjobs.com/Search" },
  { match: /\bmks\s+instruments\b|\bmks\b/i, domain: "mks.com", altDomains: ["mksinst.com"], careerUrl: "https://www.mks.com/careers" },
  { match: /\bedwards\s+vacuum\b/i, domain: "edwardsvacuum.com", careerUrl: "https://www.edwardsvacuum.com/en/careers" },
  { match: /\bvat\s+group\b|\bvat\s+valve\b/i, domain: "vatvalve.com", altDomains: ["vatgroup.com"], careerUrl: "https://www.vatvalve.com/en/careers" },
  { match: /\boxford\s+instruments\b/i, domain: "oxinst.com", careerUrl: "https://www.oxinst.com/careers" },
  { match: /\baixtron\b/i, domain: "aixtron.com", careerUrl: "https://www.aixtron.com/en/careers" },
  { match: /\bbeneq\b/i, domain: "beneq.com", careerUrl: "https://beneq.com/en/careers/" },
  { match: /\bkokusai\s+electric\b/i, domain: "kokusai-electric.com", careerUrl: "https://www.kokusai-electric.com/en/careers/" },
  { match: /\bebara\b/i, domain: "ebara.com", careerUrl: "https://www.ebara.com/en/careers/" },
  { match: /\bsuss\s+microtec\b/i, domain: "suss.com", careerUrl: "https://www.suss.com/en/careers" },
  { match: /\bhitachi\s+high[- ]?tech\b/i, domain: "hitachi-hightech.com", careerUrl: "https://www.hitachi-hightech.com/global/en/about/careers/" },
  { match: /\bpfeiffer\s+vacuum\b/i, domain: "pfeiffer-vacuum.com", careerUrl: "https://group.pfeiffer-vacuum.com/en/career/" },
  { match: /\bhoriba\b/i, domain: "horiba.com", careerUrl: "https://www.horiba.com/int/careers/" },
  { match: /\bentegris\b/i, domain: "entegris.com", careerUrl: "https://www.entegris.com/en/home/about-us/careers.html" },
  { match: /\bmott\s+corp/i, domain: "mottcorp.com", careerUrl: "https://mottcorp.com/careers/" },
  { match: /\binfineon\b/i, domain: "infineon.com", careerUrl: "https://www.infineon.com/cms/en/careers/" },
  { match: /\bzeiss\b/i, domain: "zeiss.com", careerUrl: "https://www.zeiss.com/corporate/en/careers.html" },
  { match: /\bbosch\b/i, domain: "bosch.com", careerUrl: "https://www.bosch.com/careers/" },
  { match: /\bsiemens\b/i, domain: "siemens.com", careerUrl: "https://www.siemens.com/global/en/company/jobs.html" },
  { match: /\bmicron\b/i, domain: "micron.com", careerUrl: "https://careers.micron.com" },
  { match: /\bintel\b/i, domain: "intel.com", careerUrl: "https://jobs.intel.com" },
];

const GENERIC_COMPANY_WORDS = new Set([
  "pvt", "ltd", "private", "limited", "inc", "corp", "corporation", "llc", "llp", "gmbh", "ag", "sa", "bv", "nv",
  "india", "global", "international", "group", "holdings", "solutions", "services", "technologies", "technology",
  "systems", "engineering", "industries", "semiconductor", "semiconductors", "company", "co", "the", "and",
]);

const CAREER_PREFIX_PRIORITY = [
  /^careers?@/i,
  /^talent(?:acquisition)?@/i,
  /^recruit(?:ing|ment|er|ers)?@/i,
  /^jobs?@/i,
  /^hiring@/i,
  /^hr(?:india|team)?@/i,
  /^people@/i,
];

// In-memory cache per Cloud Run instance (avoids repeating lookups for the same company)
const lookupCache = new Map();

export function extractCompanyBrandTokens(companyName) {
  const clean = String(companyName || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !GENERIC_COMPANY_WORDS.has(w));
  return [...new Set(clean)];
}

/** Check whether an email's domain genuinely belongs to the target company (and not a third-party aggregator). */
export function emailMatchesCompanyDomain(email, companyName) {
  const clean = String(email || "").trim().toLowerCase();
  const domain = clean.split("@")[1] || "";
  if (!domain) return false;

  const known = KNOWN_COMPANY_DOMAINS.find((k) => k.match.test(companyName || ""));
  if (known) {
    const allowed = [known.domain, ...(known.altDomains || [])];
    if (allowed.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  }

  const tokens = extractCompanyBrandTokens(companyName);
  if (!tokens.length) return false;
  const hostCore = domain.replace(/\.(?:com|in|co\.in|de|nl|ch|sg|tw|org|net|io|ai|tech|eu|uk|co\.uk|jp)$/i, "");
  return tokens.some((tok) => tok.length >= 3 && hostCore.includes(tok));
}

function scoreCareerEmail(email) {
  const clean = String(email || "").toLowerCase();
  for (let i = 0; i < CAREER_PREFIX_PRIORITY.length; i++) {
    if (CAREER_PREFIX_PRIORITY[i].test(clean)) return 100 - i * 10;
  }
  return 10;
}

async function hasValidMxRecord(email) {
  const domain = String(email || "").split("@")[1];
  if (!domain) return false;
  try {
    const records = await dns.resolveMx(domain);
    return Array.isArray(records) && records.length > 0;
  } catch {
    return false;
  }
}

async function fetchEmailsFromUrl(url) {
  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(3500),
    });
    if (!resp.ok) return [];
    const html = (await resp.text()).slice(0, 180000);
    return html.match(EMAIL_RE) || [];
  } catch {
    return [];
  }
}

async function searchPublishedCompanyCareerEmails(companyName, { searchProvider = "serper", searchApiKey = "" } = {}) {
  const cleanKey = String(searchApiKey || "").trim();
  if (!cleanKey) return [];
  const q = `"${companyName}" ("careers@" OR "jobs@" OR "hr@" OR "recruitment@" OR "talent@")`;
  const texts = [];
  try {
    if (searchProvider === "serper") {
      const r = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": cleanKey, "Content-Type": "application/json" },
        body: JSON.stringify({ q, num: 5 }),
        signal: AbortSignal.timeout(6000),
      });
      if (r.ok) {
        const d = await r.json();
        for (const it of d.organic || []) texts.push(`${it.title || ""} ${it.snippet || ""}`);
      }
    } else if (searchProvider === "tavily") {
      const r = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: cleanKey, query: q, max_results: 5 }),
        signal: AbortSignal.timeout(7000),
      });
      if (r.ok) {
        const d = await r.json();
        for (const it of d.results || []) texts.push(`${it.title || ""} ${it.content || ""}`);
      }
    } else if (searchProvider === "brave") {
      const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=5`, {
        headers: { Accept: "application/json", "X-Subscription-Token": cleanKey },
        signal: AbortSignal.timeout(6000),
      });
      if (r.ok) {
        const d = await r.json();
        for (const it of d.web?.results || []) texts.push(`${it.title || ""} ${it.description || ""}`);
      }
    }
  } catch {
    // non-fatal
  }
  return texts.join("\n").match(EMAIL_RE) || [];
}

/**
 * Find a REAL, published, domain-matched & DNS-MX-verified company career/HR email.
 * Never returns aggregator emails (like copilot@reply.bebee.com) and never guesses unverified emails.
 */
export async function findCompanyCareerEmail(
  companyName,
  { ownEmail = "", searchProvider = "serper", searchApiKey = "" } = {}
) {
  const cleanCompany = String(companyName || "").trim();
  if (!cleanCompany || /^(target company|linkedin hiring post|unknown|n\/a)$/i.test(cleanCompany)) {
    return { found: false, email: "", careerUrl: "", reason: "Company name missing." };
  }

  const cacheKey = `${cleanCompany.toLowerCase()}::${Boolean(searchApiKey)}`;
  if (lookupCache.has(cacheKey)) {
    return lookupCache.get(cacheKey);
  }

  const known = KNOWN_COMPANY_DOMAINS.find((k) => k.match.test(cleanCompany));
  const candidateEmails = new Set();

  // 1. Search web for published company careers/HR email (if search key configured)
  if (searchApiKey) {
    const webEmails = await searchPublishedCompanyCareerEmails(cleanCompany, { searchProvider, searchApiKey });
    for (const em of webEmails) candidateEmails.add(em.toLowerCase());
  }

  // 2. Scan official company website's /careers and /contact pages
  const candidateDomains = [];
  if (known) {
    candidateDomains.push(known.domain);
  } else {
    const tokens = extractCompanyBrandTokens(cleanCompany);
    if (tokens.length) {
      const slug = tokens.slice(0, 2).join("");
      if (slug.length >= 3 && slug.length <= 28) {
        candidateDomains.push(`${slug}.com`, `${slug}.in`);
      }
    }
  }

  const urlsToCheck = [];
  if (known?.careerUrl) urlsToCheck.push(known.careerUrl);
  for (const dom of candidateDomains.slice(0, 2)) {
    urlsToCheck.push(`https://www.${dom}/careers`, `https://www.${dom}/contact`);
  }

  const pageResults = await Promise.all([...new Set(urlsToCheck)].slice(0, 4).map((u) => fetchEmailsFromUrl(u)));
  for (const list of pageResults) {
    for (const em of list) candidateEmails.add(em.toLowerCase());
  }

  // 3. Strictly filter: must pass anti-spam, must match company domain, prioritize careers@/hr@/talent@, verify DNS MX
  const matching = [...candidateEmails]
    .filter((em) => isValidRecruiterEmail(em, ownEmail) && emailMatchesCompanyDomain(em, cleanCompany))
    .filter((em) => CAREER_PREFIX_PRIORITY.some((re) => re.test(em)) || !/^(press|media|investor|ir|legal|gdpr|dpo|sales|contact)@/i.test(em))
    .sort((a, b) => scoreCareerEmail(b) - scoreCareerEmail(a));

  for (const em of matching.slice(0, 3)) {
    if (await hasValidMxRecord(em)) {
      const result = {
        found: true,
        email: em,
        careerUrl: known?.careerUrl || (candidateDomains[0] ? `https://www.${candidateDomains[0]}/careers` : ""),
        reason: `Verified published ${cleanCompany} career email (${em})`,
      };
      lookupCache.set(cacheKey, result);
      return result;
    }
  }

  const fallback = {
    found: false,
    email: "",
    careerUrl: known?.careerUrl || "",
    reason: `${cleanCompany} does not publish a public careers email (uses online career portal).`,
  };
  lookupCache.set(cacheKey, fallback);
  return fallback;
}
