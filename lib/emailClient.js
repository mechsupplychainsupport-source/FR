import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { evaluateJobRelevance } from "./spamFilter.js";

export const TARGET_ROLE_TIERS = {
  tier1: [
    "Mechanical Design Engineer – Semiconductor Equipment",
    "Mechanical Engineer II / III (Semiconductor / Wafer Fab)",
    "Semiconductor Chamber Hardware Design Engineer (ALD / ALE / PECVD / CVD / PVD / Etch)",
    "Process Hardware Mechanical Engineer (Shower Heads, Focus Rings, Cowls, ESC Assemblies)",
    "ICP / RF & Plasma Hardware Mechanical Engineer",
    "Gas Delivery / Pneumatic & Vacuum Systems Mechanical Engineer",
    "Semiconductor Equipment NPI / Sustaining Mechanical Engineer",
  ],
  tier2: [
    "Senior Mechanical Design Engineer (Precision Machined / Electromechanical)",
    "New Product Development (NPD) / NPI Mechanical Engineer",
    "Connector & Electromechanical Design Engineer (Pneumatic Connectors, Ceramic Insulators)",
    "Precision Component / DFM & DFA Engineer (CNC, Anodizing, GD&T)",
    "Mechanical Packaging / Hardware Integration Engineer",
  ],
  tier3: [
    "Mechanical & Structural Design Engineer (SolidWorks / ANSYS FEA)",
    "CAD / Product Design Engineer (SolidWorks, Creo, CATIA V5, AutoCAD, Fusion 360)",
    "Mechatronics / Electromechanical Design Engineer",
    "Defence / Aerospace Mechanical Design Engineer",
  ],
};

const JOB_URL_PATTERNS = [
  /https?:\/\/(?:www\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/[^\s"'<>)\]]+/gi,
  /https?:\/\/(?:[a-z]{2}\.)?indeed\.com\/(?:rc\/clk|viewjob|pagead\/clk)[^\s"'<>)\]]+/gi,
  /https?:\/\/(?:www\.)?naukri\.com\/job-listings[^\s"'<>)\]]+/gi,
  /https?:\/\/(?:boards\.)?greenhouse\.io\/[^\s"'<>)\]]+/gi,
  /https?:\/\/jobs\.lever\.co\/[^\s"'<>)\]]+/gi,
  /https?:\/\/jobs\.ashbyhq\.com\/[^\s"'<>)\]]+/gi,
  /https?:\/\/[^\s"'<>)\]]*myworkdayjobs\.com[^\s"'<>)\]]+/gi,
  /https?:\/\/(?:www\.)?glassdoor\.[a-z.]+\/job-listing\/[^\s"'<>)\]]+/gi,
  /https?:\/\/(?:www\.)?wellfound\.com\/jobs\/[^\s"'<>)\]]+/gi,
];

function stripHtml(raw) {
  return String(raw || "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function decodeQuotedPrintable(str) {
  const unfolded = String(str || "").replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === "=" && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = unfolded.charCodeAt(i);
      if (code <= 0xff) {
        bytes.push(code);
      } else {
        for (const b of Buffer.from(unfolded[i], "utf8")) bytes.push(b);
      }
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function extractReadableTextFromRawEmail(rawBuf) {
  let raw = rawBuf.toString("utf8");
  const splitIdx = raw.indexOf("\r\n\r\n");
  let body = splitIdx >= 0 ? raw.slice(splitIdx + 4) : raw;
  if (/=[0-9A-Fa-f]{2}/.test(body)) {
    body = decodeQuotedPrintable(body);
  }
  if (/<html|<body|<div|<p>|<a\s/i.test(body)) {
    return stripHtml(body).slice(0, 18000);
  }
  return body.replace(/\r\n/g, "\n").trim().slice(0, 18000);
}

function extractDistinctJobUrls(text) {
  const seen = new Set();
  const urls = [];
  for (const pattern of JOB_URL_PATTERNS) {
    const matches = String(text || "").match(pattern) || [];
    for (const raw of matches) {
      const clean = raw.replace(/[.,;:)>\]]+$/, "");
      const key = clean.split("?")[0].toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        urls.push(clean);
      }
    }
  }
  return urls.slice(0, 8);
}

const SKIP_DIGEST_LINE_RE =
  /^(?:home|view\s+job|apply(?:\s+now)?|unsubscribe|see\s+all\s+jobs|easy\s+apply|actively\s+hiring|promoted|new|saved|\d+\s*(?:days?|hours?|weeks?)\s+ago|[₹$€£].*|rs\.?\s*\d.*|\d[\d,.\s\-–kKlL+]*(?:\s*(?:a\s+month|per\s+month|a\s+year|lpa|lakhs?|reviews?|stars?))?)$/i;

function splitDigestEmailIntoJobs({ baseId, sender, subject, body, ownEmail = "" }) {
  const jobUrls = extractDistinctJobUrls(body);
  if (jobUrls.length >= 2) {
    const lines = body.split(/\r?\n/);
    const items = [];
    jobUrls.forEach((url, idx) => {
      const lineIdx = lines.findIndex((l) => l.includes(url) || l.includes(url.split("?")[0]));
      const contextStart = Math.max(0, lineIdx - 4);
      const contextEnd = lineIdx >= 0 ? Math.min(lines.length, lineIdx + 6) : 12;
      const snippet = lines.slice(contextStart, contextEnd).join("\n").trim();
      const firstMeaningful =
        lines
          .slice(contextStart, lineIdx >= 0 ? lineIdx + 1 : contextEnd)
          .map((l) => l.replace(/\(https?:\/\/[^)]+\)/g, "").trim())
          .find(
            (l) =>
              l.length >= 6 &&
              l.length <= 95 &&
              !/^https?:\/\//i.test(l) &&
              !SKIP_DIGEST_LINE_RE.test(l) &&
              /[A-Za-z]{3,}/.test(l)
          ) || "";

      if (!firstMeaningful) return;

      const candidateBody = `${snippet}\n\nApply URL: ${url}\n\n[From digest: ${subject}]`.trim();
      const check = evaluateJobRelevance(
        {
          sender,
          subject: firstMeaningful,
          title: firstMeaningful,
          rawJd: candidateBody,
          source: "imap_inbox",
        },
        ownEmail
      );
      if (check.allowed) {
        items.push({
          externalId: `${baseId}#job${idx + 1}`,
          sender,
          subject: firstMeaningful,
          applyUrl: url,
          body: candidateBody,
        });
      }
    });
    return items;
  }

  return [
    {
      externalId: baseId,
      sender,
      subject,
      applyUrl: jobUrls[0] || "",
      body,
    },
  ];
}

export async function verifyImapCredentials({ emailAddress, appPassword, imapHost = "imap.gmail.com", imapPort = 993 }) {
  const client = new ImapFlow({
    host: imapHost,
    port: Number(imapPort),
    secure: true,
    auth: { user: emailAddress.trim(), pass: String(appPassword).replace(/\s+/g, "") },
    logger: false,
  });
  await client.connect();
  await client.logout();
}

export async function fetchInboxJobEmails(cred, maxResults = 35) {
  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });

  const results = [];
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const total = client.mailbox?.exists || 0;
    if (total === 0) return [];
    const startSeq = Math.max(1, total - 149);
    for await (const msg of client.fetch(`${startSeq}:${total}`, {
      envelope: true,
      source: true,
      uid: true,
    })) {
      const subject = msg.envelope?.subject || "(No Subject)";
      const fromEntry = msg.envelope?.replyTo?.[0] || msg.envelope?.from?.[0];
      const sender = fromEntry ? `${fromEntry.name || ""} <${fromEntry.address || ""}>`.trim() : "";
      const body = msg.source ? extractReadableTextFromRawEmail(msg.source) : "";

      const baseId = `imap:${msg.envelope?.messageId || msg.uid}`;
      const jobUrls = extractDistinctJobUrls(body);
      if (jobUrls.length >= 2) {
        // Multi-job digest (LinkedIn / Indeed / Naukri): split and strictly filter EVERY individual job item
        const splitItems = splitDigestEmailIntoJobs({
          baseId,
          sender,
          subject,
          body,
          ownEmail: cred.emailAddress,
        });
        results.push(...splitItems);
      } else {
        // Single email: must strictly pass anti-spam + engineering title + domain checks
        const check = evaluateJobRelevance(
          {
            sender,
            subject,
            rawJd: body,
            source: "imap_inbox",
          },
          cred.emailAddress
        );
        if (!check.allowed) continue;
        results.push({
          externalId: baseId,
          sender,
          subject,
          applyUrl: jobUrls[0] || "",
          body,
        });
      }
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return results.reverse().slice(0, maxResults);
}

export async function sendApplicationEmail(cred, { to, subject, body, pdfBuffer, pdfFilename }) {
  const transporter = nodemailer.createTransport({
    host: cred.smtpHost || "smtp.gmail.com",
    port: Number(cred.smtpPort || 465),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
  });

  const info = await transporter.sendMail({
    from: cred.emailAddress,
    to,
    subject,
    text: body,
    attachments: pdfBuffer
      ? [{ filename: pdfFilename, content: pdfBuffer, contentType: "application/pdf" }]
      : [],
  });
  return { messageId: info.messageId || "smtp-sent" };
}

export async function saveApplicationDraft(cred, { to, subject, body, pdfBuffer, pdfFilename }) {
  const streamTransport = nodemailer.createTransport({ streamTransport: true, newline: "windows", buffer: true });
  const compiled = await streamTransport.sendMail({
    from: cred.emailAddress,
    to,
    subject,
    text: body,
    attachments: pdfBuffer
      ? [{ filename: pdfFilename, content: pdfBuffer, contentType: "application/pdf" }]
      : [],
  });

  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });
  await client.connect();
  try {
    try {
      await client.append("[Gmail]/Drafts", compiled.message, ["\\Draft"]);
    } catch {
      await client.append("Drafts", compiled.message, ["\\Draft"]);
    }
  } finally {
    await client.logout();
  }
  return { draftId: `imap-draft-${Date.now()}` };
}

/**
 * Safely deletes ONLY ApplyFlow-created spam/invalid drafts from Gmail Drafts
 * (never touches personal drafts unrelated to ApplyFlow).
 */
export async function deleteSpamGmailDrafts(cred, spamSubjectSet = new Set()) {
  const normalizedSubjects = new Set(
    [...spamSubjectSet].map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)
  );
  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });

  let removed = 0;
  await client.connect();
  try {
    let lock = null;
    try {
      lock = await client.getMailboxLock("[Gmail]/Drafts");
    } catch {
      lock = await client.getMailboxLock("Drafts");
    }
    try {
      const total = client.mailbox?.exists || 0;
      if (total === 0) return { removed: 0 };
      const startSeq = Math.max(1, total - 119);
      const uidsToDelete = [];
      for await (const msg of client.fetch(`${startSeq}:${total}`, { envelope: true, uid: true })) {
        const subj = String(msg.envelope?.subject || "").trim();
        const subjLow = subj.toLowerCase();
        const toAddr = String(msg.envelope?.to?.[0]?.address || "").trim().toLowerCase();

        // Only inspect drafts that match a removed spam subject OR were clearly created by ApplyFlow ("Application for ...")
        const matchesRemoved = normalizedSubjects.has(subjLow);
        let isInvalidApplyFlowDraft = false;
        if (!matchesRemoved && /^application\s+for\s+/i.test(subj)) {
          const titlePart = subj.replace(/^application\s+for\s+/i, "").split(/\s+[–-]\s+/)[0].trim();
          const check = evaluateJobRelevance(
            { title: titlePart, subject: subj, applyEmail: toAddr, rawJd: subj, source: "imap_inbox" },
            cred.emailAddress
          );
          // Delete if spam/irrelevant OR if no valid recruiter email is on the draft!
          if (!check.allowed || !toAddr || !check.safeEmail) {
            isInvalidApplyFlowDraft = true;
          }
        }
        if (matchesRemoved || isInvalidApplyFlowDraft) {
          uidsToDelete.push(msg.uid);
        }
      }
      if (uidsToDelete.length > 0) {
        await client.messageDelete(uidsToDelete, { uid: true });
        removed = uidsToDelete.length;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return { removed };
}

/**
 * Deletes ALL ApplyFlow-created drafts ("Application for ...") from Gmail Drafts
 * during a Fresh Reset, while leaving any personal non-ApplyFlow drafts untouched.
 */
export async function deleteAllApplyFlowGmailDrafts(cred) {
  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });

  let removed = 0;
  await client.connect();
  try {
    let lock = null;
    try {
      lock = await client.getMailboxLock("[Gmail]/Drafts");
    } catch {
      lock = await client.getMailboxLock("Drafts");
    }
    try {
      const total = client.mailbox?.exists || 0;
      if (total === 0) return { removed: 0 };
      const uidsToDelete = [];
      for await (const msg of client.fetch(`1:${total}`, { envelope: true, uid: true })) {
        const subj = String(msg.envelope?.subject || "").trim();
        if (/^application\s+for\s+/i.test(subj)) {
          uidsToDelete.push(msg.uid);
        }
      }
      if (uidsToDelete.length > 0) {
        await client.messageDelete(uidsToDelete, { uid: true });
        removed = uidsToDelete.length;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return { removed };
}

function normalizeMessageId(id) {
  const s = String(id || "").trim();
  if (!s || !s.includes("@")) return "";
  return s.startsWith("<") && s.endsWith(">") ? s : `<${s.replace(/^<|>$/g, "")}>`;
}

function normalizeThreadSubject(subj) {
  return String(subj || "")
    .replace(/^(?:re|fwd|fw)\s*:\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com",
  "live.com", "icloud.com", "protonmail.com", "rediffmail.com",
]);

/**
 * Sends a polite follow-up email LIVE via Gmail SMTP in the EXACT same Gmail conversation thread
 * using In-Reply-To and References headers plus Re: <Original Subject>.
 */
export async function sendFollowUpEmail(cred, { to, subject, body, inReplyTo = "", references = [] }) {
  const transporter = nodemailer.createTransport({
    host: cred.smtpHost || "smtp.gmail.com",
    port: Number(cred.smtpPort || 465),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
  });

  const cleanReplyTo = normalizeMessageId(inReplyTo);
  const cleanRefs = [...new Set((Array.isArray(references) ? references : [references]).map(normalizeMessageId).filter(Boolean))];
  if (cleanReplyTo && !cleanRefs.includes(cleanReplyTo)) cleanRefs.push(cleanReplyTo);

  const mailOptions = {
    from: cred.emailAddress,
    to,
    subject,
    text: body,
  };
  if (cleanReplyTo) mailOptions.inReplyTo = cleanReplyTo;
  if (cleanRefs.length > 0) mailOptions.references = cleanRefs.join(" ");

  const info = await transporter.sendMail(mailOptions);
  return { messageId: normalizeMessageId(info.messageId) || info.messageId || "" };
}

/**
 * Saves a threaded follow-up as a Gmail Draft (when user switches follow-up mode to "draft").
 */
export async function saveFollowUpDraft(cred, { to, subject, body, inReplyTo = "", references = [] }) {
  const streamTransport = nodemailer.createTransport({ streamTransport: true, newline: "windows", buffer: true });
  const cleanReplyTo = normalizeMessageId(inReplyTo);
  const cleanRefs = [...new Set((Array.isArray(references) ? references : [references]).map(normalizeMessageId).filter(Boolean))];
  if (cleanReplyTo && !cleanRefs.includes(cleanReplyTo)) cleanRefs.push(cleanReplyTo);

  const mailOptions = {
    from: cred.emailAddress,
    to,
    subject,
    text: body,
  };
  if (cleanReplyTo) mailOptions.inReplyTo = cleanReplyTo;
  if (cleanRefs.length > 0) mailOptions.references = cleanRefs.join(" ");

  const compiled = await streamTransport.sendMail(mailOptions);
  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });
  await client.connect();
  try {
    try {
      await client.append("[Gmail]/Drafts", compiled.message, ["\\Draft"]);
    } catch {
      await client.append("Drafts", compiled.message, ["\\Draft"]);
    }
  } finally {
    await client.logout();
  }
  return { draftId: `imap-followup-draft-${Date.now()}` };
}

/**
 * Fast envelope-only IMAP scan of INBOX to detect if any recruiter ALREADY replied
 * (or if a delivery bounce occurred) since the original application email was sent.
 * Prevents ever sending an unwanted follow-up after the recruiter responds!
 *
 * @param {object} cred - IMAP credentials
 * @param {Array<{ id: string, recipient: string, originalSubject: string, originalMessageId?: string, lastMessageId?: string, sentAt: string }>} targets
 * @returns {Promise<Map<string, { replied: boolean, isBounce: boolean, repliedAt: string, from: string, subject: string }>>}
 */
export async function checkRecruiterReplies(cred, targets = []) {
  const replyMap = new Map();
  if (!Array.isArray(targets) || targets.length === 0) return replyMap;

  const ownLower = String(cred.emailAddress || "").trim().toLowerCase();
  const normalizedTargets = targets.map((t) => {
    const recLower = String(t.recipient || "").trim().toLowerCase();
    const recDomain = recLower.includes("@") ? recLower.split("@")[1] : "";
    return {
      id: t.id,
      recLower,
      recDomain: recDomain && !FREE_MAIL_DOMAINS.has(recDomain) ? recDomain : "",
      normSubj: normalizeThreadSubject(t.originalSubject),
      msgIds: new Set(
        [t.originalMessageId, t.lastMessageId, ...(t.threadReferences || [])]
          .map(normalizeMessageId)
          .filter(Boolean)
      ),
      sentMs: Date.parse(t.sentAt || "") || 0,
    };
  });

  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const total = client.mailbox?.exists || 0;
    if (total === 0) return replyMap;
    const startSeq = Math.max(1, total - 199);

    for await (const msg of client.fetch(`${startSeq}:${total}`, { envelope: true })) {
      const env = msg.envelope || {};
      const fromAddr = String(env.from?.[0]?.address || "").trim().toLowerCase();
      const replyToAddr = String(env.replyTo?.[0]?.address || "").trim().toLowerCase();
      if (!fromAddr || fromAddr === ownLower) continue;

      const msgDate = env.date ? new Date(env.date) : new Date();
      const msgMs = msgDate.getTime();
      const msgSubj = String(env.subject || "").trim();
      const normMsgSubj = normalizeThreadSubject(msgSubj);
      const inReplyTo = normalizeMessageId(env.inReplyTo || "");
      const fromDomain = fromAddr.includes("@") ? fromAddr.split("@")[1] : "";
      const isBounce = /^(?:mailer-daemon|postmaster)@/i.test(fromAddr) || /\b(?:delivery status notification|undeliverable|mail delivery subsystem)\b/i.test(msgSubj);

      for (const t of normalizedTargets) {
        if (replyMap.has(t.id)) continue;
        // Must have arrived after the original email was sent (allow 2 min clock skew)
        if (t.sentMs > 0 && msgMs + 120000 < t.sentMs) continue;

        const idMatch = Boolean(inReplyTo && t.msgIds.has(inReplyTo));
        const exactSenderMatch = Boolean(t.recLower && (fromAddr === t.recLower || replyToAddr === t.recLower));
        const domainAndSubjMatch = Boolean(
          t.recDomain &&
            fromDomain === t.recDomain &&
            t.normSubj &&
            t.normSubj.length >= 10 &&
            (normMsgSubj.includes(t.normSubj) || t.normSubj.includes(normMsgSubj))
        );
        const bounceMatch = Boolean(
          isBounce &&
            ((t.normSubj && normMsgSubj.includes(t.normSubj)) || (t.recLower && msgSubj.toLowerCase().includes(t.recLower)))
        );

        if (idMatch || exactSenderMatch || domainAndSubjMatch || bounceMatch) {
          replyMap.set(t.id, {
            replied: true,
            isBounce,
            repliedAt: msgDate.toISOString(),
            from: fromAddr,
            subject: msgSubj,
          });
        }
      }
    }
  } finally {
    lock.release();
    await client.logout();
  }

  return replyMap;
}

const NON_HUMAN_REPLY_RE =
  /^(?:noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|jobalerts?|alerts?|notifications?|newsletter|updates?|marketing|promo|billing|support|info|copilot)@/i;
const DIGEST_DOMAIN_RE =
  /@(?:[\w-]+\.)?(?:linkedin\.com|linkedinmail\.com|indeed\.com|indeedemail\.com|naukri\.com|glassdoor\.com|google\.com|accounts\.google\.com|amazon\.|flipkart\.|bookmyshow\.|swiggy\.|zomato\.|paytm\.|bebee\.com|jooble\.org|adzuna\.)/i;
const HUMAN_RECRUITER_SIGNAL_RE =
  /\b(re:|interview|shortlist|application\s+for|thank\s+you\s+for\s+applying|received\s+your\s+(?:resume|cv|application)|schedule\s+(?:a\s+)?(?:call|interview)|availability|current\s+ctc|expected\s+ctc|notice\s+period|hiring\s+team|next\s+round|technical\s+round|hr\s+round)\b/i;

/**
 * Fast 2-pass IMAP reader that surfaces REAL human recruiter replies from INBOX:
 *  - Pass 1: Envelope-only scan of the last 150 inbox emails (super fast) matching sent applications OR genuine HR/interview replies.
 *  - Pass 2: Fetches body ONLY for the matched recruiter replies (up to maxResults).
 */
export async function fetchRecruiterReplies(cred, sentRecords = [], maxResults = 12) {
  const ownLower = String(cred.emailAddress || "").trim().toLowerCase();
  const normalizedSent = (sentRecords || []).map((s) => {
    const recLower = String(s.recipient || s.applyEmail || "").trim().toLowerCase();
    const recDomain = recLower.includes("@") ? recLower.split("@")[1] : "";
    return {
      jobId: s.jobId || s.id || "",
      title: s.title || "",
      company: s.company || "",
      recLower,
      recDomain: recDomain && !FREE_MAIL_DOMAINS.has(recDomain) ? recDomain : "",
      normSubj: normalizeThreadSubject(s.originalSubject || s.emailSubject || ""),
      msgIds: new Set(
        [s.originalMessageId, s.lastMessageId, ...(s.threadReferences || [])]
          .map(normalizeMessageId)
          .filter(Boolean)
      ),
    };
  });

  const client = new ImapFlow({
    host: cred.imapHost || "imap.gmail.com",
    port: Number(cred.imapPort || 993),
    secure: true,
    auth: { user: cred.emailAddress, pass: cred.appPassword },
    logger: false,
  });

  const matchedEnvelopes = [];
  const replies = [];
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const total = client.mailbox?.exists || 0;
    if (total === 0) return [];
    const startSeq = Math.max(1, total - 149);

    for await (const msg of client.fetch(`${startSeq}:${total}`, { envelope: true, uid: true })) {
      const env = msg.envelope || {};
      const fromEntry = env.replyTo?.[0] || env.from?.[0];
      const fromAddr = String(fromEntry?.address || "").trim().toLowerCase();
      const fromName = String(fromEntry?.name || "").trim();
      if (!fromAddr || fromAddr === ownLower) continue;
      if (NON_HUMAN_REPLY_RE.test(fromAddr) || DIGEST_DOMAIN_RE.test(fromAddr)) continue;

      const subj = String(env.subject || "").trim();
      const normSubj = normalizeThreadSubject(subj);
      const inReplyTo = normalizeMessageId(env.inReplyTo || "");
      const fromDomain = fromAddr.includes("@") ? fromAddr.split("@")[1] : "";
      const dateIso = (env.date ? new Date(env.date) : new Date()).toISOString();

      let linked = null;
      for (const s of normalizedSent) {
        if (
          (inReplyTo && s.msgIds.has(inReplyTo)) ||
          (s.recLower && fromAddr === s.recLower) ||
          (s.recDomain && fromDomain === s.recDomain && s.normSubj.length >= 10 && (normSubj.includes(s.normSubj) || s.normSubj.includes(normSubj)))
        ) {
          linked = s;
          break;
        }
      }

      if (linked || HUMAN_RECRUITER_SIGNAL_RE.test(subj)) {
        matchedEnvelopes.push({
          uid: msg.uid,
          id: String(env.messageId || `uid-${msg.uid}`),
          fromName: fromName || fromAddr.split("@")[0],
          fromEmail: fromAddr,
          subject: subj || "(No Subject)",
          date: dateIso,
          matchedJobId: linked?.jobId || "",
          matchedTitle: linked?.title || "",
          matchedCompany: linked?.company || "",
        });
      }
    }

    const recent = matchedEnvelopes.reverse().slice(0, maxResults);
    if (recent.length === 0) return [];

    const byUid = new Map(recent.map((m) => [m.uid, m]));
    const uidList = recent.map((m) => m.uid).join(",");
    for await (const msg of client.fetch(uidList, { source: true, uid: true }, { uid: true })) {
      const meta = byUid.get(msg.uid);
      if (!meta) continue;
      const fullText = msg.source ? extractReadableTextFromRawEmail(msg.source).slice(0, 4500) : "";
      // Trim quoted thread history so the snippet highlights the recruiter's newest message cleanly
      const cleanTop = fullText.split(/\nOn\s+.+wrote:\s*$/im)[0].trim() || fullText;
      replies.push({
        ...meta,
        snippet: cleanTop.replace(/\s+/g, " ").slice(0, 220),
        fullText: cleanTop.slice(0, 3500),
      });
    }
  } finally {
    lock.release();
    await client.logout();
  }

  return replies.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}


