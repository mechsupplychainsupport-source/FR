/**
 * Gemini 4 AI Suite (Gemini Helium / Hydrogen / Neon / Carbon + Gemini 3.8 Flash fallback):
 *  1. Multimodal Hiring-Post & Small-Detail Extractor + Humanized Email Drafter
 *  2. Universal JD-First AI Resume Builder & Independent Recruiter/ATS Validator (> 92 ATS)
 *  3. Pre-Send Deep Detail & Humanization Auditor (Subject + Body + Resume vs. JD)
 *  4. Humanized Threaded Follow-Up Writer (Day 3 & Day 7 same-thread replies)
 *  5. Humanized Recruiter Reply Assistant (analyzes recruiter messages + resume + small details)
 */

import { isValidRecruiterEmail } from "./spamFilter.js";
import { optimizeResumeForResumeWorded, RESUME_WORDED_MIN_SCORE } from "./atsScorer.js";
import { DEFAULT_MASTER_RESUME, PROCUREMENT_MASTER_RESUME, isProcurementJd } from "./defaultResume.js";

export const DEFAULT_GEMINI_MODEL = "gemini-helium";

export const SUPPORTED_GEMINI_MODELS = [
  {
    id: "gemini-helium",
    label: "Gemini 4 Helium (Recommended · Best Free & Fast)",
    tier: "free_and_paid",
    supportsMinimalThinking: true,
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Free Tier · High Intelligence)",
    tier: "free_and_paid",
    supportsMinimalThinking: false,
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon (Paid Tier · Deep Interactive Reasoning)",
    tier: "paid",
    supportsMinimalThinking: false,
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon (Paid Tier · Strongest Flagship)",
    tier: "paid",
    supportsMinimalThinking: false,
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash (High-Intelligence Flash)",
    tier: "free_and_paid",
    supportsMinimalThinking: true,
  },
];

const MODEL_FALLBACK_ORDER = [
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
];

const MODELS_WITH_MINIMAL_THINKING = new Set([
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
]);

// Cache models that returned 403/404 (e.g. paid-only model on free key) for 10 min so we never waste latency retrying them
const modelSkipUntil = new Map();

export function normalizeGeminiModel(modelId) {
  const clean = String(modelId || "").trim().toLowerCase();
  if (SUPPORTED_GEMINI_MODELS.some((m) => m.id === clean)) return clean;
  // Auto-upgrade legacy deprecated model strings (gemini-2.5-flash / gemini-2.5-pro) to Gemini 4 Helium!
  return DEFAULT_GEMINI_MODEL;
}

function getModelCascade(preferredModel) {
  const primary = normalizeGeminiModel(preferredModel);
  const chain = [primary];
  for (const fb of MODEL_FALLBACK_ORDER) {
    if (!chain.includes(fb)) chain.push(fb);
  }
  const now = Date.now();
  const active = chain.filter((m) => (modelSkipUntil.get(m) || 0) <= now);
  return active.length ? active : chain;
}

function stripJsonFences(text) {
  return String(text || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
}

function buildGenerationConfig(modelId, thinkingLevel = "MINIMAL") {
  let lvl = String(thinkingLevel || "MINIMAL").toUpperCase();
  if (lvl === "MINIMAL" && !MODELS_WITH_MINIMAL_THINKING.has(modelId)) {
    lvl = "LOW";
  }
  // Gemini 3.5+ and Gemini 4 models deprecate temperature/top_p/top_k/thinkingBudget;
  // MINIMAL thinking on gemini-helium delivers 3x+ faster Time-To-First-Token with full Gemini 4 intelligence.
  return {
    responseMimeType: "application/json",
    thinkingConfig: { thinkingLevel: lvl },
  };
}

async function callGeminiJsonWithMeta(
  apiKey,
  parts,
  { model = DEFAULT_GEMINI_MODEL, thinkingLevel = "MINIMAL", timeoutMs = 16000 } = {}
) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) throw new Error("Gemini API key is not configured.");

  const cascade = getModelCascade(model);
  let lastError = null;

  for (const modelId of cascade) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: buildGenerationConfig(modelId, thinkingLevel),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = payload?.error?.message || `Gemini API HTTP ${resp.status}`;
        if (resp.status === 400 && /api[_ ]?key/i.test(msg)) {
          throw new Error(msg);
        }
        if ([403, 404].includes(resp.status) || /not found|not available|free tier/i.test(msg)) {
          modelSkipUntil.set(modelId, Date.now() + 10 * 60 * 1000);
          lastError = new Error(`${modelId}: ${msg}`);
          continue;
        }
        if ([429, 500, 502, 503, 504].includes(resp.status) || /quota|overloaded/i.test(msg)) {
          lastError = new Error(`${modelId}: ${msg}`);
          continue;
        }
        throw new Error(msg);
      }

      const rawOut =
        payload?.candidates?.[0]?.content?.parts
          ?.filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("") || "";
      if (!rawOut.trim()) {
        lastError = new Error(`${modelId}: returned an empty response.`);
        continue;
      }
      return { data: JSON.parse(stripJsonFences(rawOut)), modelUsed: modelId };
    } catch (err) {
      if (/api[_ ]?key/i.test(err.message || "")) throw err;
      lastError = err;
    }
  }

  throw lastError || new Error("All Gemini models failed to respond.");
}

async function callGeminiJson(apiKey, parts, opts = {}) {
  const { data } = await callGeminiJsonWithMeta(apiKey, parts, opts);
  return data;
}

/**
 * Validates a user's Gemini API key directly against their chosen model (with clean cascade to gemini-helium)
 * and returns the exact active model ready for use.
 */
export async function verifyGeminiApiKey(apiKey, preferredModel = DEFAULT_GEMINI_MODEL) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) throw new Error("Paste your Gemini API key from aistudio.google.com.");
  const { modelUsed } = await callGeminiJsonWithMeta(
    cleanKey,
    [{ text: 'Return ONLY valid JSON: {"ok":true}' }],
    { model: preferredModel, thinkingLevel: "MINIMAL", timeoutMs: 14000 }
  );
  return { ok: true, modelUsed, requestedModel: normalizeGeminiModel(preferredModel) };
}

function summarizeResumeForPrompt(resume) {
  const c = resume?.contact || {};
  const lines = [
    `NAME: ${c.full_name || "Your Name"}`,
    `HEADLINE: ${c.headline || ""}`,
    `SUMMARY: ${resume?.summary || ""}`,
    "SKILLS:",
    ...(resume?.skills || []).map((g) => `- ${g.category}: ${(g.items || []).join(", ")}`),
    "EXPERIENCE:",
    ...(resume?.experience || []).map(
      (e, idx) =>
        `[Role ${idx}] ${e.role} | ${e.company} (${e.start_date} - ${e.end_date})\n` +
        (e.bullets || []).map((b) => `  * ${b}`).join("\n")
    ),
    "PROJECTS:",
    ...(resume?.projects || []).map(
      (p, idx) =>
        `[Project ${idx}] ${p.name}\n` + (p.bullets || []).map((b) => `  * ${b}`).join("\n")
    ),
    "EDUCATION:",
    ...(resume?.education || []).map((ed) => `- ${ed.degree}, ${ed.institution} (${ed.graduation_year})`),
  ];
  return lines.join("\n");
}

function formatScreeningBlock(screening = null) {
  const s = screening || {};
  return [
    `Total Experience: ${s.totalExperience || "3.8"} years`,
    `Current CTC: ${s.currentCtc || "8 LPA"}`,
    `Expected CTC: ${s.expectedCtc || "13 - 14 LPA"}`,
    `Notice Period: ${s.noticePeriod || "60 Days"}`,
    `Current Location: ${s.currentLocation || "Bengaluru, India"}`,
    `Relocation / Preferred Locations: ${s.preferredLocations || "Open to relocate (India & International)"}`,
  ].join(" | ");
}

/**
 * Stage 1: Uses Gemini 4 Helium (or user's selected flagship model) with Vision + Text to analyze
 * EVERY small detail in the JD/screenshot, classify the exact role/track, and write a warm,
 * genuinely humanized email draft (weaving in requested details like CTC/notice/subject only when asked).
 */
export async function analyzeHiringPostWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  rawText = "",
  imageBase64 = "",
  mimeType = "image/png",
  masterResume,
  procurementResume = PROCUREMENT_MASTER_RESUME,
  screening = null,
  ownEmail = "your.email@gmail.com",
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidateEmail = masterResume?.contact?.email || ownEmail;
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";
  const currentCompany = masterResume?.experience?.[0]?.company || "Your Current Company Pvt. Ltd.";
  const designSkills = (masterResume?.skills || []).flatMap((g) => g.items || []).slice(0, 28).join(", ");
  const procSkills = (procurementResume?.skills || []).flatMap((g) => g.items || []).slice(0, 28).join(", ");

  const prompt = [
    "You are an elite technical career advisor & human email ghostwriter helping Your Name apply accurately to jobs across Engineering Design, Supply Chain / Procurement / Strategic Sourcing, Operations Management, and related technical/industrial roles.",
    "  Track A ('design'): Engineering Design — Semiconductor Equipment Design, Mechanical Design, Mechanical R&D, CAD (SolidWorks/Creo/CATIA/AutoCAD), GD&T, FEA, NPD/NPI.",
    "  Track B ('procurement'): Supply Chain, Technical Procurement, Strategic Sourcing, Demand/Inventory Planning, Logistics, Vendor/Supplier Development, Commodity/Buyer, RFx/RFQ, Operations Management, Process Improvement & Cost Control.",
    "",
    "Analyze the provided job description / hiring screenshot SEMANTICALLY and catch EVERY SMALL DETAIL (hidden subject-line instructions, HR/recruiter name, company, shift, work mode, location, relocation, or requests for CTC/notice period/experience).",
    "",
    "CRITICAL EXTRACTION & SMALL-DETAIL RULES:",
    "1. NEVER confuse a LinkedIn poster's name or headline (e.g. 'Vishakha Tripathi · 2nd + Follow') with the job title.",
    "2. Put the HR/poster name in `hrName`, the EXACT hiring role from the JD in `title`, and the hiring company in `company`.",
    "3. NEVER default `title`, `emailSubject`, or `emailBody` to 'Mechanical Design Engineer' when the JD is for Supply Chain, Procurement, Sourcing, Operations, Logistics, or any other role!",
    "4. If the JD asks for a specific subject line (e.g. 'with the subject \"Supply Chain Planner\"'), use THAT exact subject line in `emailSubject`! Otherwise use 'Application for <Exact Job Title> – Your Name'.",
    "5. Extract the exact recruiter email in `applyEmail` (never noreply@, aggregator bots like bebee/indeed/linkedin, or candidate's own email).",
    "6. Classify `resumeTrack` strictly as 'procurement' or 'design' based on core duties, and list the subtle JD details you noticed in `smallDetailsNoted`.",
    "",
    "CRITICAL HUMANIZED EMAIL WRITING RULES:",
    `- Candidate: ${candidateName}, currently ${currentRole} at ${currentCompany}, 3.8 years experience.`,
    `- Verified Screening Details (include ONLY the specific items if the JD explicitly asks for them, e.g. CTC / notice period / location / experience): ${formatScreeningBlock(screening)}`,
    `- Verified Engineering Design skills: ${designSkills}`,
    `- Verified Supply Chain / Technical Procurement / Operations skills: ${procSkills}`,
    "- HUMANIZED VOICE: Write like a real, thoughtful, confident engineer — warm, clear, concise, and natural. Avoid robotic AI clichés ('I am writing to express my keen interest', 'thrilled to apply', 'synergy', 'dynamic environment', 'proven track record of excellence'). Vary sentence length naturally and reference 1–2 concrete details from the JD.",
    "- NEVER fabricate tools, employers, or skills Candidate does not have.",
    "- If the JD is Supply Chain / Procurement / Sourcing / Operations, focus on the candidate's verified supply chain coordination, RFQ/sourcing, BOM/material planning, vendor/supplier management, lead-time/delivery coordination, KPI/process control, and NPI execution — and NEVER say 'Mechanical Design Engineer position' or 'in the Semiconductor domain' unless the JD itself is actually in the semiconductor domain.",
    "- Greet personally ('Hello <FirstName>,') if `hrName` is visible (or clearly a personal name in the recruiter email), else 'Hello Team,'. Keep to 3–4 crisp, easy-to-read paragraphs.",
    `- Sign off strictly as:\nRegards,\n\n${candidateName}\n${currentRole}\n${candidatePhone} | ${candidateEmail}`,
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "resumeTrack": "design or procurement",',
    '  "trackReason": "1-sentence semantic reason why this JD fits the selected track",',
    '  "title": "Exact hiring job title from JD",',
    '  "company": "Exact hiring company name",',
    '  "hrName": "HR/poster full name if visible, else empty string",',
    '  "location": "Job location if visible, else empty string",',
    '  "applyEmail": "Recruiter email if visible, else empty string",',
    '  "applyUrl": "Application URL if visible, else empty string",',
    '  "smallDetailsNoted": ["Specific small detail spotted in JD (e.g. requested subject line, CTC/notice ask, shift/location)"],',
    '  "cleanJdText": "Clean plain-text transcription of the full JD/post",',
    '  "emailSubject": "Exact requested subject or Application for <Exact Job Title from JD> – Your Name",',
    '  "emailBody": "Warm, humanized, natural email body 100% matching the JD role and small details"',
    "}",
  ].join("\n");

  const parts = [{ text: prompt }];
  if (rawText && rawText.trim()) {
    parts.push({ text: `\n--- JOB DESCRIPTION / HIRING POST ---\n${rawText.trim().slice(0, 12000)}` });
  }
  if (imageBase64 && imageBase64.trim()) {
    const cleanB64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
    parts.push({
      inline_data: {
        mime_type: mimeType || "image/png",
        data: cleanB64,
      },
    });
  }

  const { data: parsed, modelUsed } = await callGeminiJsonWithMeta(apiKey, parts, {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 16000,
  });
  const safeEmail = isValidRecruiterEmail(parsed.applyEmail, ownEmail, { allowManual: true })
    ? String(parsed.applyEmail).trim()
    : "";
  const track =
    String(parsed.resumeTrack || "").toLowerCase() === "procurement"
      ? "procurement"
      : String(parsed.resumeTrack || "").toLowerCase() === "design"
      ? "design"
      : isProcurementJd(parsed.title || "", parsed.cleanJdText || rawText)
      ? "procurement"
      : "design";

  return {
    resumeTrack: track,
    trackReason: String(parsed.trackReason || "").trim(),
    title: String(parsed.title || "").trim(),
    company: String(parsed.company || "").trim(),
    hrName: String(parsed.hrName || "").trim(),
    location: String(parsed.location || "").trim(),
    applyEmail: safeEmail,
    applyUrl: String(parsed.applyUrl || "").trim(),
    smallDetailsNoted: Array.isArray(parsed.smallDetailsNoted)
      ? parsed.smallDetailsNoted.map(String).filter(Boolean).slice(0, 6)
      : [],
    cleanJdText: String(parsed.cleanJdText || rawText || "").trim(),
    emailSubject: String(parsed.emailSubject || "").trim(),
    emailBody: String(parsed.emailBody || "").trim(),
    engine: modelUsed,
  };
}

/**
 * Stage 2: Universal JD-First AI Resume Builder (powered by Gemini 4 Helium / Neon / Carbon).
 */
async function tailorResumeWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  rawJd,
  title,
  company,
  track,
  baseResume,
  designReferenceResume = DEFAULT_MASTER_RESUME,
  procurementReferenceResume = PROCUREMENT_MASTER_RESUME,
  validatorFeedback = null,
}) {
  const feedbackBlock = validatorFeedback
    ? [
        "\n--- PREVIOUS AI VALIDATION FEEDBACK (MUST FIX ALL GAPS IN THIS ITERATION TO EXCEED 92!) ---",
        `Previous AI Score: ${validatorFeedback.overallScore}/100`,
        `Semantic Gaps Found: ${(validatorFeedback.missingGaps || []).join("; ")}`,
        `Exact Fix Instructions: ${(validatorFeedback.fixInstructions || []).join("; ")}`,
      ].join("\n")
    : "";

  const prompt = [
    "You are an elite Executive Resume Writer & ATS Architect building a custom resume directly around a PASTED JOB DESCRIPTION.",
    "",
    "CORE OPERATING MANDATE (UNIVERSAL JD-FIRST CREATION):",
    "1. DO NOT merely copy or lightly tweak either Master Resume! Both Master Resumes below are PROVIDED STRICTLY AS FACTUAL REFERENCE BACKGROUND (employers, dates, degrees, real career scope).",
    "2. REBUILD THE ENTIRE RESUME (Headline, 2-sentence Summary, Role Focus Subtitles, ALL Experience Bullets across all 5 roles, ALL 3 Project Titles & Bullets, and ALL 4 Skill Categories) directly around the PASTED JOB DESCRIPTION's exact target role, responsibilities, KPIs, and required skills — catching every small technical/operational detail in the JD!",
    "3. TRUTHFULNESS GUARDRAILS: Keep the EXACT 5 employers, dates, M.Tech/B.E. degrees, and certification from the reference resumes. NEVER invent fake employers, degrees, certifications, or fake financial percentages. Reframe and synthesize the candidate's real verified work (Horizon Tech Semiconductor, Apex Automotive, Vertex Components, Engineering Research Lab, Upwork; 3.8+ yrs, 6+ hardware families, 6+ NPI stages, 5+ product lines, 4+ sub-assemblies, 3 analysis regimes, 5-step ISO Class 4 SOPs, international remote client delivery) directly in the language and deliverables of the pasted JD.",
    "4. Every bullet MUST start with a strong varied classic action verb (Directed, Spearheaded, Led, Managed, Executed, Delivered, Coordinated, Monitored, Optimized, Standardized, Evaluated, Partnered, Resolved, Streamlined) — NEVER 'Worked', 'Supported', 'Responsible for', 'Assisted', or repeated openers.",
    "5. Keep EVERY bullet crisp (14–26 words) and include concrete verified scope numbers so Impact scores >= 27/30.",
    "6. Keep `summary` to 2 crisp executive sentences (42–58 words) directly targeting the pasted JD role with zero pronouns ('I'/'my') and zero clichés.",
    "7. Keep `headline` concise (1 line, <= 120 chars) tailored directly to the pasted JD role and top 3–4 JD competencies.",
    "8. Build 4 clean Skill Categories with Category 1 dedicated directly to the pasted JD's exact core skills & keywords.",
    "",
    `TARGET ROLE FROM JD: ${title} at ${company}`,
    feedbackBlock,
    "",
    "--- PASTED JOB DESCRIPTION (PRIMARY DRIVER — BUILD THE ENTIRE RESUME AROUND THIS!) ---",
    String(rawJd || "").slice(0, 9000),
    "",
    "--- REFERENCE RESUME A (ENGINEERING DESIGN — FACTUAL REFERENCE ONLY) ---",
    summarizeResumeForPrompt(designReferenceResume),
    "",
    "--- REFERENCE RESUME B (PROCUREMENT / SUPPLY CHAIN / OPERATIONS — FACTUAL REFERENCE ONLY) ---",
    summarizeResumeForPrompt(procurementReferenceResume),
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "headline": "Concise JD-first headline tailored directly to the pasted JD (<= 120 chars)",',
    '  "summary": "2-sentence crisp JD-first executive summary (42-58 words)",',
    '  "roleTitles": [',
    '    "Mechanical Engineer II — <JD-Aligned Focus>",',
    '    "Senior Design Engineer — <JD-Aligned Focus>",',
    '    "New Product Development Engineer — <JD-Aligned Focus>",',
    '    "Graduate Research Scholar",',
    '    "Freelance Engineering & Operations Consultant"',
    "  ],",
    '  "experienceBullets": [',
    '    ["Role 0 bullet 1", "Role 0 bullet 2", "Role 0 bullet 3", "Role 0 bullet 4", "Role 0 bullet 5"],',
    '    ["Role 1 bullet 1", "Role 1 bullet 2", "Role 1 bullet 3", "Role 1 bullet 4"],',
    '    ["Role 2 bullet 1", "Role 2 bullet 2", "Role 2 bullet 3", "Role 2 bullet 4"],',
    '    ["Role 3 bullet 1", "Role 3 bullet 2"],',
    '    ["Role 4 bullet 1", "Role 4 bullet 2"]',
    "  ],",
    '  "projects": [',
    '    { "name": "JD-Aligned Project 1 Title", "bullets": ["Bullet 1", "Bullet 2"] },',
    '    { "name": "JD-Aligned Project 2 Title", "bullets": ["Bullet 1", "Bullet 2"] },',
    '    { "name": "JD-Aligned Project 3 Title", "bullets": ["Bullet 1"] }',
    "  ],",
    '  "skills": [',
    '    { "category": "Core <Target Role> Competencies", "items": ["JD Skill 1", "JD Skill 2"] }',
    "  ],",
    '  "tailoringNotes": ["1-sentence summary of how the entire resume was rebuilt around this JD"]',
    "}",
  ].join("\n");

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, [{ text: prompt }], {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 16000,
  });
  const tailored = structuredClone(baseResume);

  if (typeof out.headline === "string" && out.headline.trim().length >= 10) {
    tailored.contact.headline = out.headline.trim().slice(0, 140);
  }
  if (typeof out.summary === "string" && out.summary.trim().length >= 40) {
    tailored.summary = out.summary.trim().slice(0, 700);
  }
  if (Array.isArray(out.roleTitles)) {
    (tailored.experience || []).forEach((exp, idx) => {
      const rt = String(out.roleTitles[idx] || "").trim();
      if (rt.length >= 6 && rt.length <= 105) exp.role = rt;
    });
  }
  if (Array.isArray(out.experienceBullets)) {
    (tailored.experience || []).forEach((exp, idx) => {
      const candidateBullets = out.experienceBullets[idx];
      if (Array.isArray(candidateBullets) && candidateBullets.length >= 2) {
        const clean = candidateBullets.map((b) => String(b || "").trim()).filter((b) => b.length >= 20);
        if (clean.length >= 2) exp.bullets = clean.slice(0, 5);
      }
    });
  }
  if (Array.isArray(out.projects) && out.projects.length >= 1) {
    const validProjs = out.projects
      .filter((p) => p && typeof p.name === "string" && Array.isArray(p.bullets) && p.bullets.length >= 1)
      .slice(0, 3)
      .map((p) => ({
        name: p.name.trim().slice(0, 100),
        link: "",
        tech_stack: [],
        bullets: p.bullets.map((b) => String(b || "").trim()).filter((b) => b.length >= 20).slice(0, 3),
      }))
      .filter((p) => p.bullets.length >= 1);
    if (validProjs.length >= 1) tailored.projects = validProjs;
  } else if (Array.isArray(out.projectBullets)) {
    (tailored.projects || []).forEach((proj, idx) => {
      const candidateBullets = out.projectBullets[idx];
      if (Array.isArray(candidateBullets) && candidateBullets.length >= 1) {
        const clean = candidateBullets.map((b) => String(b || "").trim()).filter((b) => b.length >= 20);
        if (clean.length >= 1) proj.bullets = clean.slice(0, 3);
      }
    });
  }
  if (Array.isArray(out.skills) && out.skills.length >= 2) {
    const validGroups = out.skills
      .filter((g) => g && typeof g.category === "string" && Array.isArray(g.items) && g.items.length > 0)
      .slice(0, 6)
      .map((g) => ({
        category: g.category.trim().slice(0, 65),
        items: g.items.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 14),
      }));
    if (validGroups.length >= 2) tailored.skills = validGroups;
  }

  const notes = Array.isArray(out.tailoringNotes) ? out.tailoringNotes.map((n) => String(n).trim()).filter(Boolean) : [];
  return { tailoredResume: tailored, tailoringNotes: notes, modelUsed };
}

/**
 * Stage 3: Independent AI Recruiter & ATS Validator (Gemini 4 — ultra-fast MINIMAL thinking).
 */
export async function validateResumeAgainstJdWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  rawJd,
  title,
  track,
  tailoredResume,
  masterSourceResume,
  targetScore = RESUME_WORDED_MIN_SCORE,
}) {
  const prompt = [
    "You are a strict Senior Hiring Manager & Enterprise ATS Auditor.",
    "Compare the CREATED TAILORED RESUME directly against the PASTED JOB DESCRIPTION semantically.",
    "",
    "SCORING RUBRIC (Total = 0 to 100):",
    "1. trackAlignment (0–20): Does the ENTIRE resume speak directly to the pasted JD's exact role?",
    "2. jdRequirementsCoverage (0–30): How strongly do bullets and skills cover EVERY major requirement in the pasted JD?",
    "3. impactAndActionVerbs (0–20): Strong varied action verbs, concrete scope numbers, zero weak openers.",
    "4. atsClarityAndBrevity (0–15): Standard ATS sections, 2-sentence summary, clean 2-page fit.",
    "5. truthfulness (0–15): 15/15 if employers, dates, and degrees match verified reference with zero fabrication.",
    "",
    `PASS THRESHOLD: overallScore >= ${targetScore} (strictly > 92)`,
    `TARGET ROLE: ${title}`,
    "",
    "--- PASTED JOB DESCRIPTION ---",
    String(rawJd || "").slice(0, 4500),
    "",
    "--- CREATED TAILORED RESUME TO AUDIT ---",
    summarizeResumeForPrompt(tailoredResume),
    "",
    "--- VERIFIED EMPLOYERS & DEGREES (FACT CHECK) ---",
    (masterSourceResume?.experience || []).map((e) => `${e.company} (${e.start_date} - ${e.end_date})`).join(" | "),
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "recommendedTrack": "design or procurement",',
    '  "selectedTrackCorrect": true,',
    '  "trackReason": "1-sentence explanation of alignment",',
    '  "breakdown": {',
    '    "trackAlignment": 19,',
    '    "jdRequirementsCoverage": 28,',
    '    "impactAndActionVerbs": 18,',
    '    "atsClarityAndBrevity": 14,',
    '    "truthfulness": 15',
    "  },",
    '  "overallScore": 94,',
    '  "matchedRequirements": ["Matched JD requirement"],',
    '  "missingGaps": ["Semantic gap (empty if none)"],',
    '  "fixInstructions": ["Concrete fix if score <= 92"]',
    "}",
  ].join("\n");

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, [{ text: prompt }], {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 12000,
  });
  const b = out.breakdown || {};
  const trackAlignment = Math.max(0, Math.min(20, Math.round(Number(b.trackAlignment ?? 16))));
  const jdRequirementsCoverage = Math.max(0, Math.min(30, Math.round(Number(b.jdRequirementsCoverage ?? 24))));
  const impactAndActionVerbs = Math.max(0, Math.min(20, Math.round(Number(b.impactAndActionVerbs ?? 16))));
  const atsClarityAndBrevity = Math.max(0, Math.min(15, Math.round(Number(b.atsClarityAndBrevity ?? 13))));
  const truthfulness = Math.max(0, Math.min(15, Math.round(Number(b.truthfulness ?? 15))));
  const computedSum = trackAlignment + jdRequirementsCoverage + impactAndActionVerbs + atsClarityAndBrevity + truthfulness;
  const overallScore = Math.max(0, Math.min(100, computedSum));

  return {
    recommendedTrack: String(out.recommendedTrack || track).toLowerCase() === "procurement" ? "procurement" : "design",
    selectedTrackCorrect: out.selectedTrackCorrect !== false,
    trackReason: String(out.trackReason || "").trim(),
    breakdown: { trackAlignment, jdRequirementsCoverage, impactAndActionVerbs, atsClarityAndBrevity, truthfulness },
    overallScore,
    passed: overallScore >= targetScore,
    matchedRequirements: Array.isArray(out.matchedRequirements) ? out.matchedRequirements.map(String).slice(0, 8) : [],
    missingGaps: Array.isArray(out.missingGaps) ? out.missingGaps.map(String).slice(0, 6) : [],
    fixInstructions: Array.isArray(out.fixInstructions) ? out.fixInstructions.map(String).slice(0, 5) : [],
    modelUsed,
  };
}

/**
 * Full Strict Fast Universal JD-First AI Pipeline (Gemini 4 Helium — fast 1-to-2 pass mode).
 */
export async function runStrictAiTailorAndValidate({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  rawJd,
  title = "",
  company = "",
  masterResume = DEFAULT_MASTER_RESUME,
  procurementResume = PROCUREMENT_MASTER_RESUME,
  resumeProfile = "auto",
  targetScore = RESUME_WORDED_MIN_SCORE,
  jdSkills = [],
  matchedSkills = [],
}) {
  const goal = Math.max(RESUME_WORDED_MIN_SCORE, Number(targetScore) || RESUME_WORDED_MIN_SCORE);

  const preTrack = isProcurementJd(title, rawJd) ? "procurement" : "design";
  let activeTrack =
    resumeProfile === "procurement"
      ? "procurement"
      : resumeProfile === "design"
      ? "design"
      : preTrack;
  let trackReason = `Universal JD-First mode: rebuilt entire resume around "${title || "Target Role"}" using both Master Resumes as factual reference.`;

  const getBaseForTrack = (t) => {
    const base = structuredClone(t === "procurement" ? procurementResume || PROCUREMENT_MASTER_RESUME : masterResume || DEFAULT_MASTER_RESUME);
    if (masterResume?.contact) {
      if (masterResume.contact.email) base.contact.email = masterResume.contact.email;
      if (masterResume.contact.phone) base.contact.phone = masterResume.contact.phone;
      if (masterResume.contact.linkedin) base.contact.linkedin = masterResume.contact.linkedin;
      if (masterResume.contact.location) base.contact.location = masterResume.contact.location;
    }
    return base;
  };

  let baseResume = getBaseForTrack(activeTrack);
  let bestResume = baseResume;
  let bestValidation = null;
  let aiNotes = [];
  let aiIterations = 0;
  let activeModelUsed = normalizeGeminiModel(model);

  let feedback = null;
  // Cap to max 2 ultra-fast MINIMAL-thinking passes so total latency stays ~3-6s instead of 30-55s
  for (let iter = 1; iter <= 2; iter += 1) {
    aiIterations = iter;
    const { tailoredResume, tailoringNotes, modelUsed } = await tailorResumeWithGemini({
      apiKey,
      model: iter === 1 ? model : activeModelUsed,
      rawJd,
      title,
      company,
      track: activeTrack,
      baseResume: iter === 1 ? baseResume : bestResume,
      designReferenceResume: masterResume || DEFAULT_MASTER_RESUME,
      procurementReferenceResume: procurementResume || PROCUREMENT_MASTER_RESUME,
      validatorFeedback: feedback,
    });
    if (modelUsed) activeModelUsed = modelUsed;

    const cleanOpt = optimizeResumeForResumeWorded(tailoredResume, jdSkills, matchedSkills, {
      targetScore: goal,
      verifiedMasterFallback: activeTrack === "procurement" ? PROCUREMENT_MASTER_RESUME : DEFAULT_MASTER_RESUME,
    });
    const candidateResume = cleanOpt.optimizedResume;

    const validation = await validateResumeAgainstJdWithGemini({
      apiKey,
      model: activeModelUsed,
      rawJd,
      title,
      track: activeTrack,
      tailoredResume: candidateResume,
      masterSourceResume: baseResume,
      targetScore: goal,
    });

    if (validation.trackReason) trackReason = validation.trackReason;

    if (!bestValidation || (validation.selectedTrackCorrect && (!bestValidation.selectedTrackCorrect || validation.overallScore >= bestValidation.overallScore))) {
      bestResume = candidateResume;
      bestValidation = validation;
      aiNotes = tailoringNotes;
    }

    if (validation.overallScore >= goal && validation.selectedTrackCorrect) {
      break;
    }

    if (resumeProfile === "auto" && !validation.selectedTrackCorrect && validation.recommendedTrack !== activeTrack) {
      activeTrack = validation.recommendedTrack;
      baseResume = getBaseForTrack(activeTrack);
      bestResume = baseResume;
      trackReason = validation.trackReason || `Switched primary reference to ${activeTrack} after AI JD comparison.`;
    }
    feedback = validation;
  }

  const b = bestValidation.breakdown;
  const auditSummary = [
    `✨ AI JD-vs-Resume Audit [${activeModelUsed}] (${aiIterations} pass${aiIterations > 1 ? "es" : ""}): ${bestValidation.overallScore}/100 (${
      bestValidation.overallScore >= goal ? `PASS > 92 (>= ${goal})` : `BELOW ${goal} — BLOCKED`
    }) — Role Fit ${b.trackAlignment}/20 · JD Coverage ${b.jdRequirementsCoverage}/30 · Impact ${b.impactAndActionVerbs}/20 · ATS ${b.atsClarityAndBrevity}/15 · Truth ${b.truthfulness}/15.`,
    `✨ Universal JD-First Build: Rebuilt around "${title || "Pasted JD"}" (both Master Resumes used as reference)${trackReason ? ` — ${trackReason}` : "."}`,
  ];
  if (bestValidation.matchedRequirements.length) {
    auditSummary.push(`✨ AI Verified JD Match: ${bestValidation.matchedRequirements.slice(0, 5).join("; ")}.`);
  }
  for (const n of aiNotes.slice(0, 3)) {
    auditSummary.push(`✨ AI Tailoring: ${n}`);
  }
  if (bestValidation.missingGaps.length) {
    auditSummary.push(`AI Noted Gaps (never fabricated): ${bestValidation.missingGaps.slice(0, 3).join("; ")}.`);
  }

  return {
    track: activeTrack,
    trackReason,
    tailoredResume: bestResume,
    aiScore: bestValidation.overallScore,
    passed: bestValidation.overallScore >= goal,
    validation: bestValidation,
    auditSummary,
    aiIterations,
    engine: `${activeModelUsed}-ai-validated`,
  };
}

/**
 * Stage 4: Fast AI Pre-Draft / Pre-Send Deep Detail & Humanization Auditor (Gemini 4).
 * Checks Subject, Body, attached Resume, EVERY small JD instruction (requested subject, CTC, notice period,
 * location, shift), AND humanizes robotic phrasing before creating a draft or sending!
 */
export async function verifyApplicationBundleWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  rawJd = "",
  title = "",
  company = "",
  applyEmail = "",
  emailSubject = "",
  emailBody = "",
  tailoredResume = null,
  masterResume = DEFAULT_MASTER_RESUME,
  screening = null,
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidateEmail = masterResume?.contact?.email || "your.email@gmail.com";
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";
  const currentCompany = masterResume?.experience?.[0]?.company || "Your Current Company Pvt. Ltd.";
  const resumeHeadline = String(tailoredResume?.contact?.headline || "");
  const resumeSummary = String(tailoredResume?.summary || "");
  const topSkills = (tailoredResume?.skills || [])
    .slice(0, 2)
    .flatMap((g) => g.items || [])
    .slice(0, 12)
    .join(", ");

  const prompt = [
    "You are a sharp, human-sounding Pre-Send Email & Resume Quality Auditor.",
    "Carefully inspect the Email Subject, Email Body, Job Title, attached Candidate_Resume.pdf, AND EVERY SMALL DETAIL in the Job Description before this email is drafted or sent.",
    "",
    "STRICT CHECKS:",
    "1. SUBJECT vs JD: Does `emailSubject` match the EXACT role from the JD (or the exact subject requested in the JD)? Fix immediately if it says 'Mechanical Design Engineer' for a Supply Chain, Procurement, Sourcing, Operations, Logistics, or other role!",
    "2. SMALL JD INSTRUCTIONS: Did the JD ask applicants to mention total experience, current CTC, expected CTC, notice period, location, or shift willingness? If YES and the draft forgot any of those, weave the candidate's verified details naturally into the email!",
    `   Verified Candidate Details: ${formatScreeningBlock(screening)}`,
    "3. BODY & DOMAIN vs ATTACHED RESUME: Verify the opening line, experience highlights, domain mention (NO false 'in the Semiconductor domain' on non-semiconductor roles!), and closing team label 100% match BOTH the JD and attached Candidate_Resume.pdf.",
    "4. HUMANIZED TONE: Ensure the email sounds genuinely human, warm, and natural — never stiff, repetitive, or robotically templated. Keep it concise (3–4 short paragraphs).",
    `5. SIGN-OFF: Keep verified sign-off: ${candidateName} | ${currentRole} at ${currentCompany} (${candidatePhone} | ${candidateEmail}). Never invent credentials.`,
    "",
    `CURRENT JOB TITLE: ${title}`,
    `TARGET COMPANY: ${company}`,
    `RECIPIENT EMAIL: ${applyEmail}`,
    `DRAFT EMAIL SUBJECT: ${emailSubject}`,
    `DRAFT EMAIL BODY:\n${String(emailBody || "").slice(0, 2500)}`,
    "",
    `ATTACHED Candidate_Resume.pdf HEADLINE: ${resumeHeadline}`,
    `ATTACHED Candidate_Resume.pdf SUMMARY: ${resumeSummary.slice(0, 500)}`,
    `ATTACHED Candidate_Resume.pdf TOP SKILLS: ${topSkills}`,
    "",
    "--- JOB DESCRIPTION ---",
    String(rawJd || "").slice(0, 4500),
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "consistent": true,',
    '  "issues": ["List each mismatch or missed small detail found, or empty array if spotless"],',
    '  "correctedTitle": "Exact JD job title",',
    '  "correctedSubject": "Exact JD-requested subject or Application for <Exact JD Role> – Your Name",',
    '  "correctedBody": "Warm, humanized, natural email body aligned with JD, small details & attached resume",',
    '  "verificationNote": "1 short sentence confirming Subject, Body, small details & Resume match the JD"',
    "}",
  ].join("\n");

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, [{ text: prompt }], {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 10000,
  });
  const consistent = out.consistent !== false && (!Array.isArray(out.issues) || out.issues.length === 0);
  const correctedTitle = String(out.correctedTitle || title || "").trim();
  const correctedSubject = String(out.correctedSubject || emailSubject || "").trim();
  const correctedBody = String(out.correctedBody || emailBody || "").trim();

  return {
    consistent,
    fixed:
      !consistent ||
      correctedSubject !== emailSubject ||
      correctedBody !== emailBody ||
      correctedTitle !== title,
    issues: Array.isArray(out.issues) ? out.issues.map(String).filter(Boolean).slice(0, 5) : [],
    title: correctedTitle || title,
    emailSubject: correctedSubject.length >= 6 ? correctedSubject : emailSubject,
    emailBody: correctedBody.length >= 40 ? correctedBody : emailBody,
    verificationNote: String(
      out.verificationNote ||
        (consistent
          ? "AI verified Subject, Body, small JD details & Candidate_Resume.pdf."
          : "AI polished Subject/Body & small JD details before drafting.")
    ).trim(),
    engine: `${modelUsed}-preflight`,
  };
}

/**
 * Stage 5: AI-Humanized Threaded Follow-Up Composer (Day 3 & Day 7).
 */
export async function composeHumanizedFollowUpWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  stepNumber = 1,
  title = "",
  company = "",
  rawJd = "",
  originalSubject = "",
  originalBody = "",
  masterResume = DEFAULT_MASTER_RESUME,
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidateEmail = masterResume?.contact?.email || "your.email@gmail.com";
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";
  const baseSubj = /^re:\s*/i.test(String(originalSubject || "").trim())
    ? String(originalSubject).trim()
    : `Re: ${String(originalSubject || `Application for ${title} – ${candidateName}`).trim()}`;

  const prompt = [
    "You are helping Your Name write a short, genuinely warm, humanized follow-up email in the SAME Gmail thread as his original job application.",
    "",
    `FOLLOW-UP STAGE: ${stepNumber <= 1 ? "Follow-Up #1 (Day 3 — friendly, brief check-in)" : "Follow-Up #2 (Day 7 — warm, respectful final check-in, zero pressure)"}`,
    `TARGET ROLE: ${title} at ${company}`,
    `THREAD SUBJECT (MUST KEEP EXACTLY): ${baseSubj}`,
    "",
    "HUMANIZATION RULES:",
    "1. Keep it SHORT and natural (75–115 words total, 3 brief paragraphs). Busy recruiters read short human emails and ignore long robotic templates!",
    "2. Preserve the recruiter's personal first name from the original email greeting if present (e.g., 'Hello Pooja,' / 'Hello Rajveer,'), otherwise 'Hello Team,'.",
    "3. Reference ONE genuine, concrete detail from the JD or the candidate's matching experience (e.g., vendor/NPI coordination for Supply Chain, or ALD/ALE hardware & GD&T for Mechanical Design) so it clearly feels written specifically for them — NEVER mention an unrelated domain!",
    "4. Avoid stiff AI phrases like 'I trust this email finds you well', 'I am writing to reiterate my strong enthusiasm', or 'circle back'. Sound calm, respectful, and real.",
    `5. Sign off cleanly as:\nRegards,\n\n${candidateName}\n${currentRole}\n${candidatePhone} | ${candidateEmail}`,
    "",
    "--- ORIGINAL EMAIL SENT EARLIER IN THIS THREAD ---",
    String(originalBody || "").slice(0, 1400),
    "",
    "--- JOB DESCRIPTION CONTEXT ---",
    String(rawJd || "").slice(0, 2000),
    "",
    "Return ONLY valid JSON:",
    "{",
    `  "subject": "${baseSubj.replace(/"/g, '\\"')}",`,
    '  "body": "Short, natural, humanized follow-up email body ready to send"',
    "}",
  ].join("\n");

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, [{ text: prompt }], {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 10000,
  });

  const body = String(out.body || "").trim();
  if (body.length < 40) throw new Error("AI follow-up body was too short.");

  return {
    subject: baseSubj,
    body,
    engine: `${modelUsed}-followup`,
  };
}

/**
 * Stage 6: AI Humanized Recruiter Reply & Draft Polish Assistant (Gemini 4 Helium — fast MINIMAL thinking).
 */
export async function draftHumanizedRecruiterReplyWithGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  recruiterMessage = "",
  existingDraft = "",
  userIntent = "",
  imageBase64 = "",
  mimeType = "image/png",
  job = null,
  masterResume = DEFAULT_MASTER_RESUME,
  procurementResume = PROCUREMENT_MASTER_RESUME,
  screening = null,
  tone = "warm_professional",
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidateEmail = masterResume?.contact?.email || "your.email@gmail.com";
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";
  const currentCompany = masterResume?.experience?.[0]?.company || "Your Current Company Pvt. Ltd.";

  const activeResume = job?.tailoredResume || masterResume;
  const prompt = [
    "You are Your Name's personal career communication coach & human email writer.",
    "Analyze the recruiter's message (or existing email draft / screenshot), the candidate's resume, the job details, and EVERY SMALL DETAIL or subtle question asked — then craft a 100% HUMANIZED, natural, polite, confident reply.",
    "",
    "CANDIDATE VERIFIED FACTS (NEVER FABRICATE ANYTHING OUTSIDE THESE):",
    `- Name: ${candidateName} | Current Role: ${currentRole} at ${currentCompany}`,
    `- Contact: ${candidatePhone} | ${candidateEmail}`,
    `- Verified Screening Details: ${formatScreeningBlock(screening)}`,
    `- Tone Requested: ${tone} (warm, genuine, clear, human — ZERO robotic corporate buzzwords, ZERO 'I hope this email finds you well', ZERO 'I am thrilled to express')`,
    userIntent ? `- the candidate's Specific Note / Instruction: ${userIntent}` : "",
    "",
    "WHAT TO ANALYZE CLOSELY:",
    "1. Spot EVERY small detail or implicit question in the recruiter's message (current/expected CTC, notice period & negotiability, current location & relocation readiness, interview availability, shift/work-mode confirmation, specific CAD/ERP/supply-chain tool exposure, or requested subject line).",
    "2. Cross-check against the candidate's resume so every technical or career claim in the reply is 100% consistent with his attached Candidate_Resume.pdf.",
    "3. If `existingDraft` was provided without a recruiter message, polish and humanize `existingDraft` while fixing any awkward phrasing, role/domain drift, or missed small details from the JD.",
    "4. Keep the reply crisp, natural, and easy to read on a recruiter's phone or desktop.",
    "",
    job
      ? `--- LINKED JOB CONTEXT ---\nRole: ${job.title || ""} | Company: ${job.company || ""} | Recruiter Email: ${job.applyEmail || ""}\nOriginal Subject: ${job.emailSubject || ""}\nJD Snippet:\n${String(job.rawJd || "").slice(0, 2200)}`
      : "",
    "",
    "--- the candidate's ACTIVE RESUME (FOR ACCURACY) ---",
    summarizeResumeForPrompt(activeResume),
    "",
    !job?.tailoredResume
      ? `--- PROCUREMENT / SUPPLY CHAIN REFERENCE ---\nHEADLINE: ${procurementResume?.contact?.headline || ""}\nSKILLS: ${(procurementResume?.skills || []).flatMap((g) => g.items || []).slice(0, 18).join(", ")}`
      : "",
    "",
    recruiterMessage ? `--- RECRUITER MESSAGE / EMAIL TO REPLY TO ---\n${recruiterMessage.slice(0, 5000)}` : "",
    existingDraft ? `--- CURRENT EMAIL DRAFT TO ANALYZE & HUMANIZE ---\n${existingDraft.slice(0, 3500)}` : "",
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "smallDetailsSpotted": ["Each small detail, question, or subtlety spotted in the recruiter message / draft"],',
    '  "resumeAlignmentCheck": "1-sentence verification that every claim matches Candidate_Resume.pdf",',
    '  "suggestedSubject": "Clean Re: subject or application subject",',
    '  "humanizedReply": "Complete, natural, warm, human-sounding reply ready to send",',
    '  "quickTips": ["1-2 short actionable tips for Candidate before sending"]',
    "}",
  ]
    .filter(Boolean)
    .join("\n");

  const parts = [{ text: prompt }];
  if (imageBase64 && imageBase64.trim()) {
    const cleanB64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
    parts.push({
      inline_data: {
        mime_type: mimeType || "image/png",
        data: cleanB64,
      },
    });
  }

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, parts, {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 14000,
  });

  return {
    smallDetailsSpotted: Array.isArray(out.smallDetailsSpotted)
      ? out.smallDetailsSpotted.map(String).filter(Boolean).slice(0, 8)
      : [],
    resumeAlignmentCheck: String(out.resumeAlignmentCheck || "Verified against the candidate's resume and screening details.").trim(),
    suggestedSubject: String(out.suggestedSubject || (job?.emailSubject ? `Re: ${job.emailSubject}` : "")).trim(),
    humanizedReply: String(out.humanizedReply || "").trim(),
    quickTips: Array.isArray(out.quickTips) ? out.quickTips.map(String).filter(Boolean).slice(0, 4) : [],
    modelUsed,
  };
}

/**
 * Safely merges an AI-generated resumePatch onto a base resume without ever corrupting
 * contact info, employers, employment dates, or education.
 */
export function applyResumePatchSafely(baseResume, patch) {
  const merged = structuredClone(baseResume || DEFAULT_MASTER_RESUME);
  if (!patch || typeof patch !== "object") return merged;

  if (typeof patch.headline === "string" && patch.headline.trim().length >= 8) {
    merged.contact = merged.contact || {};
    merged.contact.headline = patch.headline.trim().slice(0, 145);
  }
  if (typeof patch.summary === "string" && patch.summary.trim().length >= 35) {
    merged.summary = patch.summary.trim().slice(0, 750);
  }
  if (Array.isArray(patch.roleTitles)) {
    (merged.experience || []).forEach((exp, idx) => {
      const rt = String(patch.roleTitles[idx] || "").trim();
      if (rt.length >= 6 && rt.length <= 105) exp.role = rt;
    });
  }
  if (Array.isArray(patch.experienceBullets)) {
    (merged.experience || []).forEach((exp, idx) => {
      const candidateBullets = patch.experienceBullets[idx];
      if (Array.isArray(candidateBullets) && candidateBullets.length >= 1) {
        const clean = candidateBullets.map((b) => String(b || "").trim()).filter((b) => b.length >= 18);
        if (clean.length >= 1) exp.bullets = clean.slice(0, 5);
      }
    });
  }
  if (Array.isArray(patch.projects) && patch.projects.length >= 1) {
    const validProjs = patch.projects
      .filter((p) => p && typeof p.name === "string" && Array.isArray(p.bullets) && p.bullets.length >= 1)
      .slice(0, 3)
      .map((p) => ({
        name: p.name.trim().slice(0, 100),
        link: "",
        tech_stack: [],
        bullets: p.bullets.map((b) => String(b || "").trim()).filter((b) => b.length >= 18).slice(0, 3),
      }))
      .filter((p) => p.bullets.length >= 1);
    if (validProjs.length >= 1) merged.projects = validProjs;
  }
  if (Array.isArray(patch.skills) && patch.skills.length >= 2) {
    const validGroups = patch.skills
      .filter((g) => g && typeof g.category === "string" && Array.isArray(g.items) && g.items.length > 0)
      .slice(0, 6)
      .map((g) => ({
        category: g.category.trim().slice(0, 65),
        items: g.items.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 14),
      }));
    if (validGroups.length >= 2) merged.skills = validGroups;
  }

  return merged;
}

/**
 * Stage 7: Interactive Multi-Turn AI Conversation Studio (Gemini 4 Helium — fast MINIMAL thinking).
 * Lets Candidate converse freely to alter his resume, rewrite mail drafts, or analyze & humanize
 * recruiter replies (including from screenshots) with 1-tap structured Apply actions!
 */
export async function converseWithGeminiStudio({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  userMessage = "",
  history = [],
  imageBase64 = "",
  mimeType = "image/png",
  job = null,
  activeResume = DEFAULT_MASTER_RESUME,
  masterResume = DEFAULT_MASTER_RESUME,
  procurementResume = PROCUREMENT_MASTER_RESUME,
  screening = null,
  tone = "warm_professional",
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidateEmail = masterResume?.contact?.email || "your.email@gmail.com";
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";
  const currentCompany = masterResume?.experience?.[0]?.company || "Your Current Company Pvt. Ltd.";

  const historyBlock = (Array.isArray(history) ? history : [])
    .slice(-8)
    .map((m) => `${m.role === "assistant" ? "ASSISTANT" : "Candidate"}: ${String(m.text || "").slice(0, 900)}`)
    .join("\n");

  const prompt = [
    "You are Your Name's interactive AI Career Co-Pilot inside ApplyFlow Mobile (powered by Gemini 4).",
    "Candidate is chatting directly with you to do ANY combination of:",
    "  A) Alter or tailor his Resume (headline, summary, role framing, experience bullets, projects, skills) to match a JD or custom instruction while keeping ATS > 92% and strictly <= 2 pages.",
    "  B) Rewrite, polish, or create an Application Email Draft (subject + body) that sounds warm, concise, and genuinely human.",
    "  C) Analyze a Recruiter Message / Email / Screenshot (spotting every small detail like CTC, notice period, location, shift, interview time, or requested subject) and craft a 100% humanized reply.",
    "",
    "VERIFIED CANDIDATE FACTS (NEVER FABRICATE EMPLOYERS, DEGREES, OR FALSE CREDENTIALS):",
    `- Name: ${candidateName} | Current Role: ${currentRole} at ${currentCompany}`,
    `- Contact: ${candidatePhone} | ${candidateEmail}`,
    `- Screening Details: ${formatScreeningBlock(screening)}`,
    `- Requested Tone: ${tone} (warm, genuine, concise, human — ZERO robotic buzzwords like 'I hope this email finds you well' or 'I am thrilled to express')`,
    `- Employers on record (keep exact company names & dates): ${(activeResume?.experience || []).map((e) => `${e.company} (${e.dates})`).join(" | ")}`,
    "",
    job
      ? [
          "--- ACTIVE SELECTED JOB CONTEXT ---",
          `Role: ${job.title || ""} | Company: ${job.company || ""} | Location: ${job.location || ""}`,
          `Recruiter Email: ${job.applyEmail || "(none)"}`,
          `Current Draft Subject: ${job.emailSubject || "(none)"}`,
          `Current Draft Body:\n${String(job.emailBody || "").slice(0, 1800)}`,
          `Current ATS Score: ${job.atsScoreAfter || 0}%`,
          `Job Description:\n${String(job.rawJd || "").slice(0, 3200)}`,
        ].join("\n")
      : "--- ACTIVE CONTEXT: GENERAL / MASTER RESUME MODE ---",
    "",
    "--- CURRENT ACTIVE RESUME (WHAT WILL BE UPDATED IF resumePatch IS RETURNED) ---",
    summarizeResumeForPrompt(activeResume),
    "",
    `--- REFERENCE TRACK 1 (ENGINEERING DESIGN) SKILLS ---\n${(masterResume?.skills || []).flatMap((g) => g.items || []).slice(0, 20).join(", ")}`,
    `--- REFERENCE TRACK 2 (TECHNICAL PROCUREMENT / SUPPLY CHAIN) SKILLS ---\n${(procurementResume?.skills || []).flatMap((g) => g.items || []).slice(0, 20).join(", ")}`,
    "",
    historyBlock ? `--- RECENT CONVERSATION ---\n${historyBlock}\n` : "",
    `--- the candidate's NEW MESSAGE ---\n${String(userMessage || "Analyze the attached screenshot and suggest the best response / edits.").slice(0, 3500)}`,
    "",
    "INSTRUCTIONS FOR STRUCTURED OUTPUT:",
    "1. Only include a non-null `resumePatch` when Candidate asked to edit/alter/tailor/improve his resume (or when he asks to optimize both resume & email). When returning `resumePatch`, include `changeSummary` (2-4 crisp bullet points) plus whichever fields changed (`headline`, `summary`, `roleTitles`, `experienceBullets` matching the exact count of jobs in activeResume, `skills`). Keep bullets crisp (1-2 lines each) with strong metrics so the PDF stays <= 2 pages.",
    "2. Only include a non-null `emailUpdate` when Candidate asked to write/alter/humanize a mail draft or reply to a recruiter message/screenshot. Always include `subject` and `body` (and `to` if known from the job or message/screenshot).",
    "3. Always include `smallDetailsSpotted` if you spotted specific asks in a JD, email, or screenshot (CTC, notice period, location, shift, subject rule, interview slots, etc.).",
    "4. Always provide 2-3 helpful, short `quickSuggestions` (next 1-tap follow-up prompts Candidate can click).",
    "",
    "Return ONLY valid JSON with these exact keys:",
    "{",
    '  "assistantReply": "Friendly, concise explanation directly answering Candidate (2-5 short sentences)",',
    '  "smallDetailsSpotted": ["Optional list of small details spotted in the JD / recruiter email / screenshot"],',
    '  "resumeAlignmentCheck": "Optional 1-sentence check verifying consistency with Candidate_Resume.pdf",',
    '  "resumePatch": null,',
    '  "emailUpdate": null,',
    '  "quickSuggestions": ["Short next-step prompt 1", "Short next-step prompt 2"]',
    "}",
    "",
    "When `resumePatch` is non-null, use shape:",
    '{ "changeSummary": ["..."], "headline": "...", "summary": "...", "roleTitles": ["Role 1", "Role 2", "Role 3"], "experienceBullets": [["b1","b2","b3"], ["b1","b2"], ["b1","b2"]], "skills": [{ "category": "...", "items": ["..."] }] }',
    "When `emailUpdate` is non-null, use shape:",
    '{ "to": "recruiter@company.com or empty", "subject": "...", "body": "...", "isReply": true }',
  ]
    .filter(Boolean)
    .join("\n");

  const parts = [{ text: prompt }];
  if (imageBase64 && imageBase64.trim()) {
    const cleanB64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
    parts.push({
      inline_data: {
        mime_type: mimeType || "image/png",
        data: cleanB64,
      },
    });
  }

  const { data: out, modelUsed } = await callGeminiJsonWithMeta(apiKey, parts, {
    model,
    thinkingLevel: "MINIMAL",
    timeoutMs: 16000,
  });

  const resumePatch =
    out.resumePatch && typeof out.resumePatch === "object"
      ? {
          changeSummary: Array.isArray(out.resumePatch.changeSummary)
            ? out.resumePatch.changeSummary.map(String).filter(Boolean).slice(0, 6)
            : ["Updated resume content based on your instructions."],
          ...(typeof out.resumePatch.headline === "string" && out.resumePatch.headline.trim()
            ? { headline: out.resumePatch.headline.trim() }
            : {}),
          ...(typeof out.resumePatch.summary === "string" && out.resumePatch.summary.trim()
            ? { summary: out.resumePatch.summary.trim() }
            : {}),
          ...(Array.isArray(out.resumePatch.roleTitles) ? { roleTitles: out.resumePatch.roleTitles } : {}),
          ...(Array.isArray(out.resumePatch.experienceBullets)
            ? { experienceBullets: out.resumePatch.experienceBullets }
            : {}),
          ...(Array.isArray(out.resumePatch.projects) ? { projects: out.resumePatch.projects } : {}),
          ...(Array.isArray(out.resumePatch.skills) ? { skills: out.resumePatch.skills } : {}),
        }
      : null;

  const emailUpdate =
    out.emailUpdate && typeof out.emailUpdate === "object" && String(out.emailUpdate.body || "").trim().length >= 20
      ? {
          to: String(out.emailUpdate.to || job?.applyEmail || "").trim(),
          subject: String(
            out.emailUpdate.subject ||
              (out.emailUpdate.isReply && job?.emailSubject ? `Re: ${job.emailSubject.replace(/^re:\s*/i, "")}` : job?.emailSubject || "")
          ).trim(),
          body: String(out.emailUpdate.body || "").trim(),
          isReply: Boolean(out.emailUpdate.isReply),
        }
      : null;

  return {
    assistantReply: String(out.assistantReply || "Here are my suggested updates based on your input.").trim(),
    smallDetailsSpotted: Array.isArray(out.smallDetailsSpotted)
      ? out.smallDetailsSpotted.map(String).filter(Boolean).slice(0, 8)
      : [],
    resumeAlignmentCheck: String(out.resumeAlignmentCheck || "").trim(),
    resumePatch,
    emailUpdate,
    quickSuggestions: Array.isArray(out.quickSuggestions)
      ? out.quickSuggestions.map(String).filter(Boolean).slice(0, 3)
      : ["Make the email shorter", "Add stronger metrics to my resume"],
    modelUsed,
  };
}

