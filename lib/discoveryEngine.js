/** Live Job Discovery Engine: Verified Public ATS Boards (Greenhouse/Lever/Ashby) + LinkedIn #hiring Public Web Search + Curated 24h Hashtag Shortcuts. */

export const VERIFIED_ATS_BOARDS = [
  // Semiconductor, Photonics & Quantum Hardware
  { ats: "greenhouse", slug: "psiquantum", company: "PsiQuantum", sector: "Semiconductor / Photonics" },
  { ats: "greenhouse", slug: "lightmatter", company: "Lightmatter", sector: "Semiconductor / Photonics" },
  { ats: "greenhouse", slug: "ionq", company: "IonQ", sector: "Quantum / Vacuum / RF" },
  { ats: "greenhouse", slug: "tenstorrent", company: "Tenstorrent", sector: "AI Semiconductors" },
  { ats: "ashby", slug: "d-matrix", company: "d-Matrix", sector: "AI Semiconductors" },
  // Precision Manufacturing, Robotics & Electromechanical
  { ats: "ashby", slug: "machina-labs", company: "Machina Labs", sector: "Precision Manufacturing" },
  { ats: "greenhouse", slug: "formlabs", company: "Formlabs", sector: "Precision Hardware" },
  { ats: "greenhouse", slug: "figureai", company: "Figure AI", sector: "Robotics Hardware" },
  { ats: "lever", slug: "zoox", company: "Zoox", sector: "Electromechanical" },
  // Defence & Aerospace Hardware (matches M.Tech Defence Tech + Engineering Research Lab)
  { ats: "greenhouse", slug: "andurilindustries", company: "Anduril Industries", sector: "Defence Hardware" },
  { ats: "greenhouse", slug: "rocketlab", company: "Rocket Lab", sector: "Aerospace Structures" },
  { ats: "greenhouse", slug: "vast", company: "Vast", sector: "Aerospace Hardware" },
];

export const LINKEDIN_HASHTAG_SHORTCUTS = [
  {
    id: "creomodeller-cad",
    label: "#hiring #creomodeller / Creo / CAD",
    desc: "Past week hiring posts for Creo Modeller, PTC Creo, and CAD Design",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=(%23hiring%20OR%20hiring)%20(%23creomodeller%20OR%20Creo%20OR%20%22CAD%20Modeller%22)&sortBy=%22date_posted%22',
  },
  {
    id: "semi-ald",
    label: "#hiring #semiconductor — Mechanical",
    desc: "Past week semiconductor equipment & mechanical hiring posts (ALD, PECVD, ESC, chamber)",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=%23hiring%20semiconductor%20mechanical&sortBy=%22date_posted%22',
  },
  {
    id: "mech-solidworks",
    label: "#hiring #mechanicaldesign #SolidWorks",
    desc: "Past week hiring posts for Mechanical Design Engineers with SolidWorks",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=%23hiring%20%22Mechanical%20Design%20Engineer%22%20SolidWorks&sortBy=%22date_posted%22',
  },
  {
    id: "urgent-india-mech",
    label: "#urgenthiring Mechanical Engineer (Direct Email)",
    desc: "Past week urgent hiring posts mentioning Mechanical Engineer & resume/email",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=(%23urgenthiring%20OR%20%23hiring)%20%22Mechanical%20Engineer%22%20resume&sortBy=%22date_posted%22',
  },
  {
    id: "gdt-fixture-tooling",
    label: "#hiring SolidWorks / GD&T / Fixture Design",
    desc: "Past week posts for GD&T, jigs & fixtures, precision machined parts, and 2D drawings",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=%23hiring%20mechanical%20(GD%26T%20OR%20fixture%20OR%20tooling)&sortBy=%22date_posted%22',
  },
  {
    id: "npi-cnc-dfm",
    label: "#hiring #NPI #DFM #CNC — Mechanical",
    desc: "Past week posts for NPI/NPD, CNC machining, DFM, and product development",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=%23hiring%20mechanical%20(NPI%20OR%20NPD%20OR%20CNC%20OR%20DFM)&sortBy=%22date_posted%22',
  },
  {
    id: "fea-defence",
    label: "#hiring #ANSYS #FEA / Mechatronics",
    desc: "Past week posts for ANSYS structural analysis, FEA, and mechatronics engineering",
    url: 'https://www.linkedin.com/search/results/content/?datePosted=%22past-week%22&keywords=%23hiring%20mechanical%20(ANSYS%20OR%20FEA%20OR%20mechatronics)&sortBy=%22date_posted%22',
  },
];

export const BOOLEAN_JOB_SEARCHES = [
  {
    id: "bool-semi",
    priority: "50% · Priority 1",
    label: "Semiconductor Equipment (ALD / ALE / Vacuum)",
    query: '("Mechanical Design Engineer" OR "Mechanical Engineer") AND (Semiconductor OR ALD OR ALE OR Vacuum)',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&keywords=(%22Mechanical%20Design%20Engineer%22%20OR%20%22Mechanical%20Engineer%22)%20AND%20(Semiconductor%20OR%20ALD%20OR%20ALE%20OR%20Vacuum)',
  },
  {
    id: "bool-rd",
    priority: "25% · Priority 2",
    label: "Equipment R&D & Vacuum / Plasma Development",
    query: '("R&D Engineer" OR "Development Engineer") AND (Semiconductor OR Vacuum OR Plasma)',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&keywords=(%22R%26D%20Engineer%22%20OR%20%22Development%20Engineer%22)%20AND%20(Semiconductor%20OR%20Vacuum%20OR%20Plasma)',
  },
  {
    id: "bool-precision",
    priority: "25% · Priority 2",
    label: "Precision Mechanical Design (GD&T / CNC)",
    query: '("Mechanical Design" OR "Product Design") AND ("GD&T" OR CNC OR "Precision Machining")',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&keywords=(%22Mechanical%20Design%22%20OR%20%22Product%20Design%22)%20AND%20(%22GD%26T%22%20OR%20CNC%20OR%20%22Precision%20Machining%22)',
  },
  {
    id: "bool-npi",
    priority: "15% · Priority 3",
    label: "NPI / NPD & Manufacturing Development",
    query: '("NPI Engineer" OR "NPD Engineer" OR "Manufacturing Engineer") AND Mechanical',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&keywords=(%22NPI%20Engineer%22%20OR%20%22NPD%20Engineer%22%20OR%20%22Manufacturing%20Engineer%22)%20AND%20Mechanical',
  },
  {
    id: "bool-supplier",
    priority: "15% · Priority 3",
    label: "Supplier Development & Technical Supplier Eng",
    query: '("Supplier Development Engineer" OR "Supplier Engineer") AND (Mechanical OR Machining)',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&keywords=(%22Supplier%20Development%20Engineer%22%20OR%20%22Supplier%20Engineer%22)%20AND%20(Mechanical%20OR%20Machining)',
  },
  {
    id: "country-de",
    priority: "🇩🇪 Germany",
    label: "Germany — Entwicklungsingenieur / Konstrukteur / Semiconductor",
    query: '("Entwicklungsingenieur Maschinenbau" OR "Konstrukteur Maschinenbau" OR "Mechanical Design Engineer Semiconductor")',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&location=Germany&keywords=(%22Entwicklungsingenieur%20Maschinenbau%22%20OR%20%22Konstrukteur%20Maschinenbau%22%20OR%20%22Mechanical%20Design%20Engineer%22)%20(Semiconductor%20OR%20Vacuum%20OR%20Maschinenbau)',
  },
  {
    id: "country-nl",
    priority: "🇳🇱 Netherlands",
    label: "Netherlands — Precision Mechanics / Semiconductor Equipment",
    query: '("Mechanical Design Engineer" OR "Mechatronics Design Engineer" OR "Precision Mechanics Engineer") AND (Semiconductor OR Equipment)',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&location=Netherlands&keywords=(%22Mechanical%20Design%20Engineer%22%20OR%20%22Mechatronics%20Design%20Engineer%22%20OR%20%22Precision%20Mechanics%22)',
  },
  {
    id: "country-ch",
    priority: "🇨🇭 Switzerland",
    label: "Switzerland — Vacuum / Mechanical R&D / Precision Eng",
    query: '("Mechanical R&D Engineer" OR "Vacuum Engineer" OR "Product Development Engineer")',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&location=Switzerland&keywords=(%22Mechanical%20R%26D%20Engineer%22%20OR%20%22Vacuum%20Engineer%22%20OR%20%22Product%20Development%20Engineer%22)',
  },
  {
    id: "country-sg",
    priority: "🇸🇬 Singapore",
    label: "Singapore — Semiconductor Equipment / NPI / Mechanical",
    query: '("Semiconductor Equipment Engineer" OR "Mechanical Design Engineer" OR "NPI Engineer")',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&location=Singapore&keywords=(%22Semiconductor%20Equipment%22%20OR%20%22Mechanical%20Design%20Engineer%22%20OR%20%22NPI%20Engineer%22)',
  },
  {
    id: "country-tw",
    priority: "🇹🇼 Taiwan",
    label: "Taiwan — Semiconductor Equipment Mechanical & Vacuum",
    query: '("Semiconductor Equipment Mechanical Engineer" OR "Equipment Design Engineer" OR "Vacuum Systems Engineer")',
    url: 'https://www.linkedin.com/jobs/search/?f_TPR=r604800&location=Taiwan&keywords=(%22Mechanical%20Engineer%22%20OR%20%22Equipment%20Design%20Engineer%22%20OR%20%22Vacuum%22)%20Semiconductor',
  },
];

export const TARGET_SEMICONDUCTOR_COMPANIES = [
  { name: "Applied Materials", focus: "ALD, CVD, PVD, Etch & Wafer Fab", roles: "Mechanical Design, Hardware, NPI", url: "https://careers.appliedmaterials.com/careers?query=Mechanical+Engineer" },
  { name: "Lam Research", focus: "Deposition, Etch & Process Equipment", roles: "Mechanical Design, Equipment, R&D", url: "https://careers.lamresearch.com/search/?q=Mechanical+Design+Engineer" },
  { name: "ASM International", focus: "ALD Equipment (Direct Overlap)", roles: "ALD Mechanical Engineer, R&D", url: "https://www.asm.com/careers" },
  { name: "Tokyo Electron (TEL)", focus: "Semiconductor Equipment & Hardware", roles: "Mechanical, Equipment Design", url: "https://www.tel.com/careers/" },
  { name: "KLA", focus: "Inspection, Metrology & Process Control", roles: "Mechanical Design, Precision Systems", url: "https://kla.wd1.myworkdayjobs.com/Search?q=Mechanical" },
  { name: "MKS Instruments", focus: "Vacuum, Gas Delivery, RF & Pressure", roles: "Mechanical Design, NPD, NPI, Supplier", url: "https://www.mks.com/careers" },
  { name: "Edwards Vacuum", focus: "Semiconductor Vacuum Technology", roles: "Vacuum Design, Mechanical R&D", url: "https://www.edwardsvacuum.com/en/careers" },
  { name: "VAT Group", focus: "Vacuum Valves & Chamber Components", roles: "Mechanical Development, NPI", url: "https://www.vatvalve.com/en/careers" },
  { name: "Oxford Instruments", focus: "Plasma Tech & Semiconductor Equip", roles: "Mechanical Design, R&D", url: "https://www.oxinst.com/careers" },
  { name: "AIXTRON", focus: "Deposition Equipment (Germany)", roles: "Konstrukteur / Mechanical R&D", url: "https://www.aixtron.com/en/careers" },
  { name: "Beneq", focus: "ALD Equipment Specialist", roles: "ALD Mechanical / Equipment Eng", url: "https://beneq.com/en/careers/" },
  { name: "Kokusai Electric", focus: "Thermal Processing & Deposition", roles: "Mechanical Equipment Design", url: "https://www.kokusai-electric.com/en/careers/" },
  { name: "Ebara", focus: "Vacuum & Semiconductor Equipment", roles: "Mechanical / Vacuum Systems", url: "https://www.ebara.com/en/careers/" },
  { name: "SUSS MicroTec", focus: "Semiconductor Mfg Equipment (DE)", roles: "Mechanical Design / R&D", url: "https://www.suss.com/en/careers" },
  { name: "Hitachi High-Tech", focus: "Semiconductor Mfg & Inspection", roles: "Mechanical Equipment Design", url: "https://www.hitachi-hightech.com/global/en/about/careers/" },
  { name: "Pfeiffer Vacuum", focus: "Vacuum Technology (Germany)", roles: "Vacuum Mechanical / NPD", url: "https://group.pfeiffer-vacuum.com/en/career/" },
  { name: "HORIBA", focus: "Gas Analysis & Flow-Control Systems", roles: "Gas Panel / Mechanical Design", url: "https://www.horiba.com/int/careers/" },
  { name: "Entegris", focus: "Semiconductor Fluid & Cleanroom", roles: "Mechanical, NPI, Supplier Dev", url: "https://www.entegris.com/en/home/about-us/careers.html" },
  { name: "Mott Corporation", focus: "Precision Filtration & Fluid Control", roles: "Precision Mechanical / NPD", url: "https://mottcorp.com/careers/" },
];

export const GOOGLE_ALERT_CONFIG = {
  frequency: "At most once a day",
  sources: "Automatic",
  language: "English",
  region: "Any region",
  results: "All results",
  delivery: "Gmail (your.email@gmail.com)",
};

export const GOOGLE_ALERT_TEMPLATES = [
  {
    group: "Priority #1",
    title: "1. Semiconductor Mechanical Engineering",
    query: '("Mechanical Design Engineer" OR "Mechanical Engineer" OR "Equipment Design Engineer") semiconductor hiring',
  },
  {
    group: "Priority #2",
    title: "2. ALD / ALE / PECVD / CVD Equipment",
    query: '(ALD OR ALE OR PECVD OR CVD OR PVD) ("Mechanical Engineer" OR "Design Engineer" OR "R&D Engineer") jobs',
  },
  {
    group: "Priority #3",
    title: "3. Vacuum and Plasma Equipment",
    query: '("Vacuum Equipment" OR "Vacuum Chamber" OR "Plasma Equipment" OR ICP) ("Mechanical Design" OR "Mechanical Engineer") jobs',
  },
  {
    group: "Priority #4",
    title: "4. Semiconductor Equipment Companies",
    query: '("Applied Materials" OR "Lam Research" OR "ASM International" OR "Tokyo Electron" OR "MKS Instruments" OR "Edwards Vacuum") (careers OR hiring OR jobs)',
  },
  {
    group: "Core #5",
    title: "5. Mechanical R&D / Product Development",
    query: '("Mechanical R&D Engineer" OR "Product Development Engineer" OR "Mechanical Development Engineer") hiring',
  },
  {
    group: "Core #6",
    title: "6. NPI / NPD Engineering",
    query: '("NPI Engineer" OR "NPD Engineer" OR "New Product Introduction Engineer" OR "New Product Development Engineer") mechanical jobs',
  },
  {
    group: "Core #7",
    title: "7. Supplier Development Engineering",
    query: '("Supplier Development Engineer" OR "Supplier Engineer" OR "Technical Supplier Engineer") mechanical hiring',
  },
  {
    group: "Core #8",
    title: "8. Precision Mechanical Engineering",
    query: '("Precision Mechanical Engineer" OR "Precision Engineering" OR "Mechanical Component Design") CNC GD&T jobs',
  },
  {
    group: "Global #9",
    title: "9. Europe Visa Sponsorship",
    query: '("Mechanical Design Engineer" OR "Mechanical R&D Engineer" OR "Equipment Engineer") semiconductor (Germany OR Netherlands OR Switzerland OR Sweden OR Ireland) (sponsorship OR relocation)',
  },
  {
    group: "Global #10",
    title: "10. Global Semiconductor Jobs",
    query: '("Semiconductor Equipment Engineer" OR "Semiconductor Mechanical Engineer" OR "Equipment Design Engineer") jobs',
  },
  {
    group: "CAD #11",
    title: "11. SolidWorks / Creo / CATIA Jobs",
    query: '("SolidWorks" OR "Creo" OR "CATIA V5") ("Mechanical Design Engineer" OR "Product Design Engineer") hiring',
  },
  {
    group: "Urgent #12",
    title: "12. Urgent Recruiter Hiring",
    query: '("Urgent Hiring" OR "Immediate Hiring" OR "We Are Hiring") ("Mechanical Design Engineer" OR "Semiconductor Engineer" OR "NPI Engineer")',
  },
  {
    group: "LinkedIn #13",
    title: "13. LinkedIn Posts — Semiconductor Recruitment",
    query: 'site:linkedin.com/posts ("hiring" OR "urgent hiring") (semiconductor OR ALD OR PECVD OR vacuum) mechanical',
  },
  {
    group: "LinkedIn #14",
    title: "14. LinkedIn Posts — Mechanical Engineering Recruitment",
    query: 'site:linkedin.com/posts ("we are hiring" OR "urgent hiring") ("Mechanical Design Engineer" OR "Mechanical Engineer")',
  },
  {
    group: "LinkedIn #15",
    title: "15. LinkedIn Posts — NPI / R&D Recruitment",
    query: 'site:linkedin.com/posts ("NPI Engineer" OR "NPD Engineer" OR "Mechanical R&D Engineer") hiring',
  },
  {
    group: "LinkedIn #16",
    title: "16. LinkedIn Posts — #creomodeller / CAD (Direct Emails)",
    query: 'site:linkedin.com/posts ("#hiring" OR "#urgenthiring") ("#creomodeller" OR "Creo Modeller" OR "Creo" OR "SolidWorks") ("@" OR "resume")',
  },
];

export const LINKEDIN_HASHTAGS_TO_FOLLOW = [
  "#Semiconductor",
  "#SemiconductorJobs",
  "#SemiconductorEquipment",
  "#MechanicalEngineering",
  "#MechanicalDesign",
  "#MechanicalJobs",
  "#ALD",
  "#ALE",
  "#PECVD",
  "#VacuumTechnology",
  "#PrecisionEngineering",
  "#ProductDevelopment",
  "#NPI",
  "#NPD",
  "#EngineeringJobs",
  "#Hiring",
].map((tag) => ({
  tag,
  url: `https://www.linkedin.com/feed/hashtag/${encodeURIComponent(tag.replace(/^#/, "").toLowerCase())}/`,
}));

const RELEVANT_TITLE_RE =
  /\b(mechanical|semiconductor|chamber|ald|ale|pecvd|cvd|pvd|etch|esc|electrostatic|wafer|cleanroom|vacuum|cryogenic|pneumatic|rf\s+hardware|icp|plasma|thin[- ]film|deposition|solidworks|creo|creomodeller|cad\s+modeller|3d\s+modeller|catia|autocad|gd&t|dfm|dfa|npi|npd|supplier\s+development|technical\s+supplier|product\s+(?:design|development|industrialization)|cnc|structural|ansys|fea|mechatronics|electromechanical|thermal\s+(?:design|mechanical|engineer)|manufacturing\s+(?:engineer|development)|hardware\s+engineer|packaging\s+engineer|entwicklungsingenieur|konstrukteur)\b/i;

const EXCLUDE_TITLE_RE =
  /\b(intern|internship|software|frontend|backend|full[- ]?stack|recruiter|sales|marketing|account|legal|finance|hr\b|technician|operator|janitor|security\s+guard|machinist|assembler|field\s+service|equipment\s+maintenance|production\s+supervisor|process\s+integration)\b/i;

function stripHtmlTags(raw) {
  return String(raw || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 12000);
}

function isTargetEngineeringRole(title) {
  const t = String(title || "");
  return RELEVANT_TITLE_RE.test(t) && !EXCLUDE_TITLE_RE.test(t);
}

async function fetchGreenhouseBoard(board, maxPerBoard) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.slug)}/jobs?content=true`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!resp.ok) return [];
  const data = await resp.json();
  const matched = (data.jobs || []).filter((j) => isTargetEngineeringRole(j.title));
  return matched.slice(0, maxPerBoard).map((j) => ({
    externalId: `gh:${board.slug}:${j.id}`,
    source: "ats_radar",
    title: String(j.title || "").trim(),
    company: board.company || board.slug,
    location: j.location?.name || "Global",
    applyUrl: j.absolute_url || "",
    applyEmail: "",
    rawJd: stripHtmlTags(j.content) || `${j.title} at ${board.company} (${j.location?.name || ""})`,
  }));
}

async function fetchLeverBoard(board, maxPerBoard) {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(board.slug)}?mode=json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!resp.ok) return [];
  const jobs = await resp.json();
  if (!Array.isArray(jobs)) return [];
  const matched = jobs.filter((j) => isTargetEngineeringRole(j.text));
  return matched.slice(0, maxPerBoard).map((j) => {
    const listsText = (j.lists || [])
      .map((l) => `${l.text || ""}\n${stripHtmlTags(l.content || "")}`)
      .join("\n\n");
    const jd = [j.descriptionPlain || stripHtmlTags(j.description || ""), listsText, j.additionalPlain || ""]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 12000);
    return {
      externalId: `lever:${board.slug}:${j.id}`,
      source: "ats_radar",
      title: String(j.text || "").trim(),
      company: board.company || board.slug,
      location: j.categories?.location || "Global",
      applyUrl: j.hostedUrl || j.applyUrl || "",
      applyEmail: "",
      rawJd: jd || `${j.text} at ${board.company}`,
    };
  });
}

async function fetchAshbyBoard(board, maxPerBoard) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.slug)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!resp.ok) return [];
  const data = await resp.json();
  const matched = (data.jobs || []).filter((j) => isTargetEngineeringRole(j.title));
  return matched.slice(0, maxPerBoard).map((j) => ({
    externalId: `ashby:${board.slug}:${j.id}`,
    source: "ats_radar",
    title: String(j.title || "").trim(),
    company: board.company || board.slug,
    location: j.location || (j.isRemote ? "Remote" : "Global"),
    applyUrl: j.jobUrl || j.applyUrl || "",
    applyEmail: "",
    rawJd: (j.descriptionPlain || stripHtmlTags(j.descriptionHtml || "") || `${j.title} at ${board.company}`).slice(0, 12000),
  }));
}

export async function scanPublicAtsBoards({ maxPerBoard = 2, maxTotal = 18 } = {}) {
  const tasks = VERIFIED_ATS_BOARDS.map((board) => {
    if (board.ats === "greenhouse") return fetchGreenhouseBoard(board, maxPerBoard);
    if (board.ats === "lever") return fetchLeverBoard(board, maxPerBoard);
    if (board.ats === "ashby") return fetchAshbyBoard(board, maxPerBoard);
    return Promise.resolve([]);
  });

  const settled = await Promise.allSettled(tasks);
  const all = [];
  let boardsResponded = 0;
  for (const res of settled) {
    if (res.status === "fulfilled" && res.value.length > 0) {
      boardsResponded += 1;
      all.push(...res.value);
    }
  }
  return {
    boardsScanned: VERIFIED_ATS_BOARDS.length,
    boardsWithMatches: boardsResponded,
    jobs: all.slice(0, maxTotal),
  };
}

/** High-Effectiveness Web Search Plugin (Serper.dev / Tavily / Brave / SerpAPI / JSearch)
 *  with Email-Yield Query Pack + Stage 2 Deep Public Post Metadata Enricher. */
export const WEB_SEARCH_TRACKS = [
  {
    id: "semi",
    label: "Semiconductor / ALD / Vacuum + Email",
    query:
      'site:linkedin.com/posts ("hiring" OR "urgent hiring") (semiconductor OR ALD OR PECVD OR vacuum OR chamber) mechanical ("hr@" OR "careers@" OR "talent@" OR "jobs@" OR "@gmail.com" OR "share your resume")',
  },
  {
    id: "mech",
    label: "Mechanical Design / SolidWorks / GD&T + Email",
    query:
      'site:linkedin.com/posts ("we are hiring" OR "urgent hiring") ("Mechanical Design Engineer" OR "Mechanical Engineer") ("SolidWorks" OR "GD&T" OR "CNC") ("hr@" OR "careers@" OR "talent@" OR "recruitment@" OR "@gmail.com")',
  },
  {
    id: "creo",
    label: "Creo / #creomodeller / Fixture Design + Email",
    query:
      'site:linkedin.com/posts ("#hiring" OR "hiring") ("#creomodeller" OR "Creo" OR "Fixture Design" OR "CAD Modeller") ("hr@" OR "careers@" OR "@gmail.com" OR "send your resume")',
  },
  {
    id: "npi",
    label: "NPI / NPD / Supplier Dev / R&D + Email",
    query:
      'site:linkedin.com/posts ("hiring" OR "we are hiring") ("NPI Engineer" OR "NPD Engineer" OR "Supplier Development Engineer" OR "Mechanical R&D") ("hr@" OR "careers@" OR "talent@" OR "@gmail.com")',
  },
  {
    id: "procurement",
    label: "Technical Procurement / Sourcing / Supply Chain + Email",
    query:
      'site:linkedin.com/posts ("hiring" OR "we are hiring" OR "urgent hiring") ("Technical Procurement" OR "Sourcing Lead" OR "Supply Chain Planner" OR "Procurement Engineer" OR "Buyer") (mechanical OR manufacturing OR vendor OR RFQ OR RFx) ("hr@" OR "careers@" OR "talent@" OR "@gmail.com")',
  },
  {
    id: "operations",
    label: "Operations Manager / Process Improvement (India, UAE & Global) + Email",
    query:
      'site:linkedin.com/posts ("hiring" OR "we are hiring" OR "urgent hiring") ("Assistant Operations Manager" OR "Operations Manager" OR "Manufacturing Operations" OR "Process Improvement") (KPI OR "cost control" OR "Lean Six Sigma" OR "operations management") ("@" OR "apply" OR "careers@")',
  },
  {
    id: "global",
    label: "Europe / UAE / Global Semiconductor & Ops Relocation + Email",
    query:
      'site:linkedin.com/posts ("hiring" OR "looking for") ("Mechanical Design Engineer" OR "Semiconductor" OR "Operations Manager") (Germany OR Netherlands OR Switzerland OR UAE OR Dubai OR "Abu Dhabi" OR Singapore OR relocation) ("@" OR "resume" OR "careers@")',
  },
];

const EMAIL_PRESENT_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&nbsp;/g, " ");
}

/** Stage 2 Deep Enricher: Search snippets truncate at ~160 chars, often cutting off the recruiter's email
 *  at the end of a public LinkedIn post. Politely reads public <meta og:description> & JSON-LD articleBody
 *  when the URL is publicly accessible (gracefully skips if blocked or non-200). */
async function enrichPublicHiringPost(item) {
  if (!item?.applyUrl || EMAIL_PRESENT_RE.test(item.rawJd || "")) {
    return { item, enriched: false };
  }
  if (!/^https?:\/\//i.test(item.applyUrl)) {
    return { item, enriched: false };
  }
  try {
    const resp = await fetch(item.applyUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return { item, enriched: false };
    const html = (await resp.text()).slice(0, 180000);
    const parts = [];

    // 1. OpenGraph & meta descriptions (LinkedIn public /posts/ pages often put the full post text here)
    const metaRegexes = [
      /<meta[^>]+property=["']og:description["'][^>]+content=["']([\s\S]*?)["']/i,
      /<meta[^>]+content=["']([\s\S]*?)["'][^>]+property=["']og:description["']/i,
      /<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["']/i,
      /<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["']/i,
    ];
    for (const re of metaRegexes) {
      const m = html.match(re);
      if (m && m[1] && m[1].length > 40) {
        parts.push(decodeHtmlEntities(m[1]));
      }
    }

    // 2. JSON-LD structured post body (SocialMediaPosting / JobPosting / Article)
    const ldMatches = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const block of ldMatches.slice(0, 4)) {
      const inner = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
      try {
        const obj = JSON.parse(inner);
        const candidates = Array.isArray(obj) ? obj : [obj];
        for (const c of candidates) {
          for (const key of ["articleBody", "text", "description", "headline"]) {
            if (typeof c?.[key] === "string" && c[key].length > 30) {
              parts.push(stripHtmlTags(c[key]));
            }
          }
          if (typeof c?.author?.name === "string" && c.author.name.trim()) {
            parts.push(`Author: ${c.author.name.trim()}`);
          }
        }
      } catch {
        // ignore malformed JSON-LD
      }
    }

    const extra = [...new Set(parts.map((p) => p.trim()).filter(Boolean))].join("\n\n");
    if (!extra || extra.length <= 40) return { item, enriched: false };

    return {
      enriched: true,
      item: {
        ...item,
        rawJd: `${item.rawJd}\n\n${extra}`.slice(0, 12000),
      },
    };
  } catch {
    return { item, enriched: false };
  }
}

export async function searchLinkedInHiringPosts({
  provider = "serper",
  apiKey,
  customQuery = "",
  track = "all",
  deepExtract = true,
}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    throw new Error("Save a free Serper.dev (2,500 free Google searches), Tavily, Brave, SerpAPI, or JSearch key in Discover first.");
  }

  let queries;
  if (customQuery.trim()) {
    queries = [customQuery.trim()];
  } else if (track && track !== "all") {
    const matched = WEB_SEARCH_TRACKS.find((t) => t.id === track);
    queries = matched ? [matched.query] : WEB_SEARCH_TRACKS.map((t) => t.query);
  } else {
    queries = WEB_SEARCH_TRACKS.map((t) => t.query);
  }

  const seenUrls = new Set();
  const discovered = [];
  const pushUnique = (entry) => {
    const key = entry.applyUrl || entry.externalId;
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    discovered.push(entry);
  };

  if (provider === "serper") {
    for (const q of queries) {
      const resp = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: {
          "X-API-KEY": cleanKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ q, num: 10, tbs: "qdr:w" }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) throw new Error(`Serper.dev API error (${resp.status}). Check your Serper API key at serper.dev.`);
      const data = await resp.json();
      for (const item of data.organic || []) {
        pushUnique({
          externalId: `web:${item.link}`,
          source: "linkedin_hiring_search",
          title: item.title || "LinkedIn Hiring Post",
          company: "LinkedIn Hiring Post",
          location: "Anywhere",
          applyUrl: item.link || "",
          applyEmail: "",
          rawJd: `${item.title || ""}\n\n${item.snippet || ""}\n\nPost URL: ${item.link || ""}`.trim(),
        });
      }
    }
  } else if (provider === "tavily") {
    for (const q of queries) {
      const resp = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: cleanKey,
          query: q,
          search_depth: "advanced",
          max_results: 8,
          days: 7,
          include_raw_content: true,
        }),
        signal: AbortSignal.timeout(14000),
      });
      if (!resp.ok) throw new Error(`Tavily Search API error (${resp.status}). Check your Tavily API key at app.tavily.com.`);
      const data = await resp.json();
      for (const item of data.results || []) {
        const body = String(item.raw_content || item.content || "").slice(0, 10000);
        pushUnique({
          externalId: `web:${item.url}`,
          source: "linkedin_hiring_search",
          title: item.title || "LinkedIn Hiring Post",
          company: "LinkedIn Hiring Post",
          location: "Anywhere",
          applyUrl: item.url || "",
          applyEmail: "",
          rawJd: `${item.title || ""}\n\n${body}\n\nPost URL: ${item.url || ""}`.trim(),
        });
      }
    }
  } else if (provider === "brave") {
    for (const q of queries) {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=10&freshness=pw`;
      const resp = await fetch(url, {
        headers: { Accept: "application/json", "X-Subscription-Token": cleanKey },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) throw new Error(`Brave Search API error (${resp.status}). Check your API key.`);
      const data = await resp.json();
      for (const item of data.web?.results || []) {
        pushUnique({
          externalId: `web:${item.url}`,
          source: "linkedin_hiring_search",
          title: item.title || "LinkedIn Hiring Post",
          company: "LinkedIn Hiring Post",
          location: "Anywhere",
          applyUrl: item.url || "",
          applyEmail: "",
          rawJd: `${item.title || ""}\n\n${item.description || ""}\n\nPost URL: ${item.url || ""}`.trim(),
        });
      }
    }
  } else if (provider === "serpapi") {
    for (const q of queries) {
      const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(q)}&tbs=qdr:w&num=10&api_key=${encodeURIComponent(cleanKey)}`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!resp.ok) throw new Error(`SerpAPI error (${resp.status}). Check your API key.`);
      const data = await resp.json();
      for (const item of data.organic_results || []) {
        pushUnique({
          externalId: `web:${item.link}`,
          source: "linkedin_hiring_search",
          title: item.title || "LinkedIn Hiring Post",
          company: "LinkedIn Hiring Post",
          location: "Anywhere",
          applyUrl: item.link || "",
          applyEmail: "",
          rawJd: `${item.title || ""}\n\n${item.snippet || ""}\n\nPost URL: ${item.link || ""}`.trim(),
        });
      }
    }
  } else if (provider === "jsearch") {
    const q = customQuery.trim() || "Mechanical Design Engineer Semiconductor SolidWorks";
    const url = `https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(q)}&page=1&num_pages=1&date_posted=week`;
    const resp = await fetch(url, {
      headers: {
        "X-RapidAPI-Key": cleanKey,
        "X-RapidAPI-Host": "jsearch.p.rapidapi.com",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) throw new Error(`JSearch API error (${resp.status}). Check your RapidAPI key.`);
    const data = await resp.json();
    for (const item of data.data || []) {
      pushUnique({
        externalId: `jsearch:${item.job_id}`,
        source: "jsearch_api",
        title: item.job_title || "Mechanical Engineer",
        company: item.employer_name || "Target Company",
        location: [item.job_city, item.job_country].filter(Boolean).join(", ") || "Anywhere",
        applyUrl: item.job_apply_link || "",
        applyEmail: "",
        rawJd: String(item.job_description || item.job_title || "").slice(0, 12000),
      });
    }
  } else {
    throw new Error("Unsupported search provider. Choose serper, tavily, brave, serpapi, or jsearch.");
  }

  // Stage 2 Deep Public Post Enricher (recovers truncated emails from og:description / JSON-LD)
  let enrichedCount = 0;
  let finalItems = discovered;
  if (deepExtract && provider !== "jsearch") {
    const needsEnrich = [];
    const alreadyHasEmail = [];
    for (const it of discovered) {
      if (EMAIL_PRESENT_RE.test(it.rawJd || "")) {
        alreadyHasEmail.push(it);
      } else {
        needsEnrich.push(it);
      }
    }

    const toEnrich = needsEnrich.slice(0, 12);
    const untouched = needsEnrich.slice(12);
    const enrichedResults = [];
    for (let i = 0; i < toEnrich.length; i += 4) {
      const batch = toEnrich.slice(i, i + 4);
      const resBatch = await Promise.all(batch.map((b) => enrichPublicHiringPost(b)));
      for (const r of resBatch) {
        if (r.enriched) enrichedCount += 1;
        enrichedResults.push(r.item);
      }
    }
    finalItems = [...alreadyHasEmail, ...enrichedResults, ...untouched];
  }

  return {
    items: finalItems,
    enrichedCount,
    queriesRun: queries.length,
    provider,
  };
}
