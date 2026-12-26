/** Strict Anti-Spam & Engineering Relevance Filter — blocks BookMyShow, Home/promo emails, banks, OTPs, social alerts, and unrelated emails. */

const OWN_APPLICANT_EMAILS = new Set([
  "your.email@gmail.com",
  "mechsupplychainsupport@gmail.com",
]);

const BLOCKED_BRANDS_RE =
  /\b(book\s*my\s*show|bookmyshow|bms\.in|ticketnew|district\.in|pvrcinemas|inoxmovies|cinepolis|zomato|swiggy|myntra|meesho|ajio|nykaa|bigbasket|blinkit|zepto|olacabs|rapido|makemytrip|goibibo|irctc|redbus|goindigo|airindia|cleartrip|ixigo|easemytrip|agoda|booking\.com|airbnb|oyo|paytm|phonepe|googlepay|gpay|razorpay|hdfcbank|icicibank|axisbank|kotak|yesbank|bajajfinserv|policybazaar|groww|zerodha|upstox|dream11|netflix|spotify|hotstar|jiocinema|primevideo|instagram|facebookmail|pinterest|quora|reddit|substack|canva|coursera|udemy|byjus|unacademy|airtel|dominos|pizzahut|starbucks|decathlon|ikea|urbancompany|homecentre|home\s*centre|homelane|livspace|pepperfry|nobroker|magicbricks|99acres|housing\.com|justdial|indiamart|shaadi|tinder|bumble|eventbrite)\b/i;

const BLOCKED_CONSUMER_SENDER_RE =
  /@(?:[\w-]+\.)?(?:amazon\.(?:in|com)|flipkart\.com|uber\.com|youtube\.com|google\.com|accounts\.google\.com|apple\.com|microsoft\.com)$/i;

const BLOCKED_CONTENT_RE =
  /\b(one[- ]time\s+password|verification\s+code|your\s+otp|otp\s+is|security\s+alert|new\s+sign[- ]in|password\s+reset|critical\s+security|order\s+confirmed|booking\s+confirmed|tickets?\s+confirmed|movie\s+tickets?|show\s+timings?|seat\s+numbers?|book\s+tickets?|now\s+showing|in\s+cinemas|cashback|flat\s+\d+%\s+off|up\s+to\s+\d+%\s+off|mega\s+sale|flash\s+sale|festive\s+sale|credit\s+card\s+statement|bank\s+statement|upi\s+transaction|payment\s+successful|invoice\s+#|receipt\s+for|out\s+for\s+delivery|your\s+package|recharge\s+successful|bill\s+due|home\s+loan|home\s+decor|home\s+services|home\s+delivery|[1-6]\s*bhk\b|flats?\s+(?:in|for|requested|near)\b|apartments?\s+(?:in|for|near)\b|property\s+(?:in|for|alert)\b|real\s+estate|viewed\s+your\s+profile|accepted\s+your\s+invitation|wants\s+to\s+connect|endorsed\s+you|happy\s+birthday|work\s+anniversary|liked\s+your\s+post|commented\s+on\s+your\s+post|started\s+following\s+you|new\s+followers?|people\s+you\s+may\s+know|trending\s+now|top\s+picks\s+for\s+you|weekend\s+offers?|unsubscribe\s+from\s+promotions)\b/i;

const BLOCKED_GENERIC_TITLE_RE =
  /^(?:(?:go\s+to|back\s+to|my)\s+)?(?:home|homepage|home\s+page|welcome|hello|hi|update|updates|newsletter|alert|notification|inbox|receipt|invoice|order|booking|ticket|tickets|confirmation|verify|security|security\s+alert.*|account|digest|summary|offer|offers|promo|sale|deals?|bookmyshow|book\s*my\s*show|linkedin|google|gmail|untitled|\(no subject\)|view\s+job|apply\s+now|learn\s+more|click\s+here|unsubscribe|job\s+opportunity)[\s!?.»›\-–|]*$/i;

// Mojibake / corrupted UTF-8 bytes (e.g. "â¹40,000") or pure salary/number lines
const MOJIBAKE_RE = /(?:â[€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ¹²³]|Ã[\u0080-\u00bf]|[\u0080-\u009f\uFFFD])/;
const SALARY_OR_NUMBER_TITLE_RE =
  /^(?:[₹$€£]|rs\.?|inr|usd)?\s*\d[\d,.\s\-–kKlL+]*(?:\s*(?:a\s+month|per\s+month|\/month|\/mo|a\s+year|per\s+year|\/year|\/yr|p\.?a\.?|lpa|lakhs?|monthly|yearly|an\s+hour|\/hr))?$/i;

// Unrelated non-mechanical job titles + VLSI/Digital/Analog chip roles + Section 8 low-priority titles (blocked unless Mechanical/Hardware/Design/NPI/Supplier Dev is in title)
const UNRELATED_ROLE_TITLE_RE =
  /\b(software\s+(?:engineer|developer)|frontend|front[- ]end|backend|back[- ]end|full[- ]?stack|web\s+developer|mobile\s+(?:app\s+)?developer|android\s+developer|ios\s+developer|data\s+scientist|devops|cloud\s+architect|digital\s+design|analog\s+design|rtl\s+(?:design|engineer)|vlsi|asic|fpga|physical\s+design|dft\s+engineer|verification\s+engineer|silicon\s+validation|soc\s+design|ic\s+design|mixed[- ]signal|embedded\s+(?:software|engineer)|firmware|pcb\s+(?:design|layout)|circuit\s+design|rfic|mmic|electrical\s+design|sales\s+executive|business\s+development|digital\s+marketing|seo\s+specialist|content\s+writer|graphic\s+designer|ui\/ux|hr\s+recruiter|talent\s+acquisition|accountant|chartered\s+accountant|telecaller|bpo|customer\s+support|delivery\s+partner|driver|nurse|doctor|teacher|tutor|chef|waiter|receptionist|real\s+estate|property\s+advisor|bhk|flats?|field\s+service\s+engineer|equipment\s+maintenance\s+engineer|maintenance\s+engineer|production\s+supervisor|process\s+integration\s+engineer|semiconductor\s+process\s+engineer)\b/i;

// Title must resemble an actual Mechanical / Semiconductor / Operations / Technical Procurement / Supply Chain / Sourcing / R&D / NPI / Supplier / European engineering role
const STRICT_ENGINEERING_TITLE_RE =
  /\b(mechanical|semiconductor|design\s+engineer|manufacturing|hardware|equipment\s+(?:design|development|mechanical)|process\s+equipment|product\s+(?:design|development|industrialization)|npi|npd|new\s+product|operations?\s+(?:manager|lead|coordinator|specialist|executive|engineer|supervisor|officer)|assistant\s+operations?\s+manager|process\s+improvement|continuous\s+improvement|procurement|sourcing|commodity|technical\s+buyer|buyer|purchasing|purchase\s+(?:engineer|officer|executive|specialist)|vendor\s+(?:development|quality|engineer|management)|supplier\s+(?:development|engineering|quality|management)|technical\s+supplier|supply\s+chain(?:\s+(?:planner|analyst|coordinator|specialist|manager|engineer))?|demand\s+planner|inventory\s+planner|material\s+planner|logistics(?:\s+(?:planner|coordinator|specialist|manager))?|cost(?:ing)?\s+engineer|rfq|dfm\s+engineer|design\s+for\s+manufacturing|r&d\s+(?:engineer|mechanical)|development\s+engineer|component\s+design|machine\s+design|instrument\s+design|precision\s+(?:engineering|mechanics|components|machin)|thin\s+film|deposition|cad|creo\s*modeller|creomodeller|cad\s*modeller|3d\s*modeller|surface\s*modeller|solidworks|autocad|creo|catia|ansys|fea|gd&t|cnc|tooling|mechatronics|electromechanical|robotics|aerospace|defence|defense|thermal|vacuum|chamber|wafer|fab|ald|ale|pecvd|cvd|pvd|etch|esc|rf|plasma|cleanroom|structural|packaging\s+engineer|validation\s+engineer|reliability\s+engineer|industrial\s+engineer|production\s+development|project\s+engineer|systems?\s+engineer|test\s+engineer|materials?\s+engineer|drafter|draftsman|entwicklungsingenieur|konstrukteur|maschinenbau|anlagenbau|einkauf|einkäufer|engineer)\b/i;

const BLOCKED_RECIPIENT_DOMAIN_RE =
  /@(?:[\w-]+\.)?(?:bebee\.com|jooble\.org|jobrapido\.com|talent\.com|neuvoo\.com|adzuna\.(?:com|co\.uk|in|de)|careerjet\.(?:com|co\.in)|ziprecruiter\.com|simplyhired\.com|lensa\.com|jobleads\.com|snagajob\.com|dice\.com|wellfound\.com|angel\.co|instahyre\.com|hirist\.(?:com|tech)|cutshort\.io|timesjobs\.com|freshersworld\.com|apna\.co|workindia\.in|internshala\.com|weekday\.works|indeedemail\.com|linkedinmail\.com|jobvite\.com|greenhouse\.io|lever\.co|workday\.com|myworkdayjobs\.com|icims\.com|smartrecruiters\.com|breezy\.hr|ashbyhq\.com|bookmyshow\.com|bms\.in|ticketnew\.com|magicbricks\.com|99acres\.com|nobroker\.in|housing\.com|linkedin\.com|indeed\.com|naukri\.com|glassdoor\.(?:com|co\.in)|foundit\.in|shine\.com|monster(?:india)?\.com|facebookmail\.com|instagram\.com|google\.com|accounts\.google\.com|amazon\.(?:in|com)|flipkart\.com|myntra\.com|meesho\.com|ajio\.com|nykaa\.com|zomato\.com|swiggy\.in|paytm\.com|phonepe\.com|hdfcbank\.net|icicibank\.com|sbi\.co\.in|axisbank\.com|kotak\.com|netflix\.com|spotify\.com|youtube\.com|uber\.com|makemytrip\.com|goibibo\.com|irctc\.co\.in|redbus\.in|razorpay\.com|quora\.com|reddit\.com|pinterest\.com|substack\.com|canva\.com|coursera\.org|udemy\.com|indiamart\.com|justdial\.com)$/i;

// Automated relay/aggregator subdomains (e.g. copilot@reply.bebee.com, alerts@notify.site.com)
const BLOCKED_BOT_SUBDOMAIN_RE =
  /@(?:reply|replies|bounce|bounces|notify|notifications|alerts|mailer|noreply|no-reply|auto|sendgrid|mailgun|mandrill)\./i;

const BLOCKED_RECIPIENT_PREFIX_RE =
  /^(?:noreply|no-reply|donotreply|do-not-reply|copilot|jobalerts?|job-alerts?|digest|autoreply|auto-reply|bot|robot|system|notifications?|alerts?|mailer-daemon|mailer|postmaster|support|help|helpdesk|customercare|customer-care|customerservice|care|billing|invoice|orders?|bookings?|tickets?|reservations?|events?|concierge|newsletter|news|marketing|promo|promotions?|offers?|sales|feedback|privacy|security|abuse|admin|webmaster|bounce|messages-noreply|jobs-noreply|jobalerts-noreply|invitations?|updates?|info|store-news|shipment-tracking|order-update)@/i;

// Real job hiring signal (word-boundary matched)
const JOB_INTENT_RE =
  /\b(job\s+alert|new\s+jobs?|hiring|job\s+opening|job\s+description|job\s+opportunity|position|vacancy|recruiter|interview|apply\s+for|careers?|engineer|mechanical|semiconductor|operations\s+manager|procurement|supply\s+chain|sourcing|buyer|commodity|solidworks|creomodeller|creo\s*modeller|npi|npd|supplier\s+development|konstrukteur|entwicklungsingenieur)\b/i;

// Case-insensitive multi-word / unmistakable engineering, operations & technical procurement/supply chain domain phrases
const ENGINEERING_PHRASE_RE =
  /\b(mechanical|semiconductor|operations?\s+management|assistant\s+operations?\s+manager|day[- ]to[- ]day\s+operations?|kpi\s+monitoring|process\s+improvement|lean\s+six\s+sigma|cost\s+control|technical\s+procurement|procurement\s+engineer|technical\s+sourcing|strategic\s+sourcing|commodity\s+(?:engineer|manager|sourcing)|technical\s+buyer|vendor\s+(?:development|capability|management|qualification|quality|performance)|rfq\s+(?:packages?|evaluation|engineering)|first[- ]article\s+inspection|incoming\s+(?:inspection|quality)|supply\s+chain|demand\s+(?:forecasts?|planning)|inventory\s+(?:levels?|planning|management)|purchase\s+orders?|cost[- ]driver|should[- ]cost|special[- ]process\s+outsourcing|wafer\s+(?:fab|processing)|atomic\s+layer|thin[- ]film|deposition\s+equipment|electrostatic\s+chuck|chamber\s+(?:hardware|design)|shower\s*heads?|focus\s+rings?|plasma\s+(?:etch|equipment|technology)|cleanroom|pneumatic|gas\s+(?:delivery|panel)|ceramic\s+insulators?|solidworks|autocad|catia|creo\s*modeller|creomodeller|ptc\s+creo|cad\s*modeller|3d\s*modeller|fusion\s*360|siemens\s+nx|ansys|finite\s+element|tolerance\s+stack|precision[- ]machin(?:ed|ing)|precision\s+(?:engineering|mechanics|components)|cnc\s+machin|anodiz(?:ing|ed|ation)|mechatronics|electromechanical|structural\s+engineer|design\s+engineer|manufacturing\s+(?:engineer|development|operations?)|hardware\s+engineer|product\s+(?:design|development|industrialization)|supplier\s+(?:development|engineering|quality)|technical\s+supplier|vacuum\s+(?:system|chamber|seal|hardware|components|equipment|technology)|thermal\s+(?:design|engineer|analysis|management)|packaging\s+engineer|cad\s+engineer|machine\s+design|instrument\s+design|defence\s+technology|aerospace\s+engineer|robotics\s+hardware|new\s+product\s+(?:development|introduction)|bill\s+of\s+materials|manufacturing\s+drawings?|engineering\s+drawings?|injection[- ]mold(?:ed|ing)|sheet\s+metal|entwicklungsingenieur|konstrukteur|maschinenbau|anlagenbau)\b/i;

// Case-sensitive exact uppercase engineering & procurement acronyms
const ENGINEERING_ACRONYM_RE =
  /\b(?:ALD|ALE|PECVD|CVD|PVD|ESC|ICP|GD&T|GDT|DFM|DFA|NPI|NPD|CNC|FEA|CAD|CREO|RFQ|RFQs|ECN|ECO|FAI|BOM)\b/;

const HARD_NO_REPLY_PREFIX_RE =
  /^(?:noreply|no-reply|donotreply|do-not-reply|copilot|mailer-daemon|postmaster|bounce|messages-noreply|jobs-noreply|jobalerts-noreply|autoreply|auto-reply)@/i;

const RECRUITING_DOMAIN_HINT_RE =
  /@[a-z0-9.-]*(?:talent|recruit|staffing|hiring|career|jobs|hr|consult|placement|workforce|headhunt)[a-z0-9.-]*\.[a-z]{2,}$/i;

export function isValidRecruiterEmail(email, ownEmail = "", { allowManual = false } = {}) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return false;
  if (OWN_APPLICANT_EMAILS.has(clean)) return false;
  if (ownEmail && clean === String(ownEmail).trim().toLowerCase()) return false;
  if (HARD_NO_REPLY_PREFIX_RE.test(clean)) return false;
  if (BLOCKED_BOT_SUBDOMAIN_RE.test(clean)) return false;
  if (BLOCKED_RECIPIENT_DOMAIN_RE.test(clean)) return false;
  if (BLOCKED_BRANDS_RE.test(clean)) return false;
  // When user explicitly pastes/types a recruiter email from a hiring post (e.g. notifications@kultalent.com, info@company.com),
  // OR when the domain itself is a dedicated talent/recruiting agency, allow non-noreply prefixes like notifications@/info@.
  if (!allowManual && !RECRUITING_DOMAIN_HINT_RE.test(clean) && BLOCKED_RECIPIENT_PREFIX_RE.test(clean)) {
    return false;
  }
  return true;
}

export function hasEngineeringDomainMatch(text) {
  const src = String(text || "");
  return ENGINEERING_PHRASE_RE.test(src) || ENGINEERING_ACRONYM_RE.test(src);
}

export function isCorruptedOrNonJobTitle(title) {
  const clean = String(title || "").trim();
  if (!clean || clean.length < 3) return true;
  if (MOJIBAKE_RE.test(clean)) return true;
  if (SALARY_OR_NUMBER_TITLE_RE.test(clean)) return true;
  if (BLOCKED_GENERIC_TITLE_RE.test(clean)) return true;
  if (/\b[1-6]\s*bhk\b|\bflats?\b|\bsecurity\s+alert\b/i.test(clean)) return true;
  return false;
}

/**
 * Evaluate whether an incoming email or saved job record is a genuine relevant job
 * or spam / promo / unrelated noise.
 */
export function evaluateJobRelevance(
  { sender = "", subject = "", title = "", company = "", applyEmail = "", rawJd = "", source = "" },
  ownEmail = ""
) {
  const combined = `${sender}\n${subject}\n${title}\n${company}\n${rawJd}`;
  const headerText = `${sender}\n${subject}\n${title}\n${company}`;
  const cleanTitle = String(title || subject || "").trim();
  const cleanCompany = String(company || "").trim();

  // 1. Hard-block known non-job consumer/promo/real-estate brands in sender/title/company/applyEmail (or BookMyShow/MagicBricks anywhere)
  if (
    BLOCKED_BRANDS_RE.test(`${headerText}\n${applyEmail}`) ||
    /\b(?:book\s*my\s*show|bookmyshow|bms\.in|magicbricks|99acres|nobroker)\b/i.test(combined)
  ) {
    return { allowed: false, reason: "Blocked promotional, real-estate, or consumer brand (non-job email)." };
  }

  // 1b. Hard-block consumer notifications from amazon/flipkart/google/apple/uber unless explicitly recruiting
  if (
    BLOCKED_CONSUMER_SENDER_RE.test(sender) &&
    !/\b(recruiter|recruiting|talent|careers?|hiring\s+team|job\s+opening|interview)\b/i.test(headerText)
  ) {
    return { allowed: false, reason: "Blocked non-recruiting consumer/account notification." };
  }

  // 2. Hard-block corrupted UTF-8 mojibake, salary-only titles ("₹40,000"), generic titles ("Home", "Security alert"), or corrupted company names
  if (
    isCorruptedOrNonJobTitle(cleanTitle) ||
    (cleanCompany && (MOJIBAKE_RE.test(cleanCompany) || SALARY_OR_NUMBER_TITLE_RE.test(cleanCompany) || BLOCKED_GENERIC_TITLE_RE.test(cleanCompany)))
  ) {
    return { allowed: false, reason: `Blocked corrupted, salary-only, or generic non-job title ("${cleanTitle || cleanCompany}").` };
  }

  // 3. Hard-block OTPs, security alerts, real estate, tickets, orders, bank alerts, LinkedIn social/birthday notifications
  if (BLOCKED_CONTENT_RE.test(combined)) {
    return { allowed: false, reason: "Blocked security alert, real-estate, ticket, promo, or social notification." };
  }

  // 4. Hard-block unrelated non-mechanical or avoided low-priority roles (Field Service, Maintenance, Production Supervisor, etc.)
  if (
    UNRELATED_ROLE_TITLE_RE.test(cleanTitle) &&
    !/\b(mechanical\s+design|hardware\s+design|npi|npd|supplier\s+development|cad|solidworks|creo|fixture)\b/i.test(cleanTitle)
  ) {
    return { allowed: false, reason: `Role "${cleanTitle}" is outside your Mechanical / Semiconductor / NPI target tracks.` };
  }

  // 5. Require the title/subject itself to look like an engineering/technical role (blocks random emails whose body mentions a word)
  if (!STRICT_ENGINEERING_TITLE_RE.test(cleanTitle)) {
    return { allowed: false, reason: `Title "${cleanTitle}" does not match a Mechanical / Semiconductor / Hardware engineering role.` };
  }

  // 6. Require engineering domain relevance across the job text
  const hasDomain = hasEngineeringDomainMatch(combined);
  if (!hasDomain) {
    return { allowed: false, reason: "No Mechanical / Semiconductor / CAD / NPI / FEA engineering keywords found." };
  }

  // 7. For inbox emails, also require job-hiring intent
  if (source !== "manual" && source !== "ats_radar" && !JOB_INTENT_RE.test(combined)) {
    return { allowed: false, reason: "Missing job/hiring intent signal." };
  }

  // 8. Never allow blocked or applicant-own email to be treated as recruiter applyEmail
  const safeEmail = isValidRecruiterEmail(applyEmail, ownEmail) ? applyEmail : "";
  return { allowed: true, reason: "Relevant engineering job", safeEmail };
}
