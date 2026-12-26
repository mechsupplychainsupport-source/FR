/** ApplyFlow Mobile Express Backend (Firebase Admin ID token verification + Named Firestore Enterprise DB). */

import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

import {
  DEFAULT_MASTER_RESUME,
  DEFAULT_TARGET_EMAIL,
  PROCUREMENT_MASTER_RESUME,
  SAMPLE_JOB_ALERTS,
  classifyJdTrack,
  isProcurementJd,
} from "./lib/defaultResume.js";
import { enforceEmailResumeConsistency, inferTitleAndCompany, parseAndTailorJob } from "./lib/jdEngine.js";
import {
  DEFAULT_GEMINI_MODEL,
  SUPPORTED_GEMINI_MODELS,
  analyzeHiringPostWithGemini,
  applyResumePatchSafely,
  composeHumanizedFollowUpWithGemini,
  converseWithGeminiStudio,
  draftHumanizedRecruiterReplyWithGemini,
  normalizeGeminiModel,
  runStrictAiTailorAndValidate,
  verifyApplicationBundleWithGemini,
  verifyGeminiApiKey,
} from "./lib/geminiService.js";
import { renderResumePdfBuffer } from "./lib/pdfGenerator.js";
import {
  checkRecruiterReplies,
  deleteAllApplyFlowGmailDrafts,
  deleteSpamGmailDrafts,
  fetchInboxJobEmails,
  fetchRecruiterReplies,
  saveApplicationDraft,
  saveFollowUpDraft,
  sendApplicationEmail,
  sendFollowUpEmail,
  verifyImapCredentials,
} from "./lib/emailClient.js";
import {
  DEFAULT_FOLLOWUP_SETTINGS,
  addDaysIso,
  composeFollowUpMessage,
  normalizeFollowUpSettings,
} from "./lib/followUpEngine.js";
import { evaluateJobRelevance, isValidRecruiterEmail } from "./lib/spamFilter.js";
import { findCompanyCareerEmail } from "./lib/companyEmailFinder.js";
import { optimizeResumeForResumeWorded, RESUME_WORDED_MIN_SCORE } from "./lib/atsScorer.js";
import {
  BOOLEAN_JOB_SEARCHES,
  GOOGLE_ALERT_CONFIG,
  GOOGLE_ALERT_TEMPLATES,
  LINKEDIN_HASHTAGS_TO_FOLLOW,
  LINKEDIN_HASHTAG_SHORTCUTS,
  TARGET_SEMICONDUCTOR_COMPANIES,
  VERIFIED_ATS_BOARDS,
  WEB_SEARCH_TRACKS,
  scanPublicAtsBoards,
  searchLinkedInHiringPosts,
} from "./lib/discoveryEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const firebaseConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8"));

const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: "10mb" }));

function utcNow() {
  return new Date().toISOString();
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

function safeSlug(str) {
  return String(str || "resume").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 36) || "resume";
}

/** Verify Firebase Auth ID token on every protected route. */
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return res.status(401).json({ error: "Sign in with Google to access this action." });
    }
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ error: `Authentication failed: ${err.message}` });
  }
}

async function getUserResume(uid) {
  const ref = db.collection("resumes").doc(uid);
  const snap = await ref.get();
  if (snap.exists) {
    return snap.data();
  }
  const seeded = { ...structuredClone(DEFAULT_MASTER_RESUME), ownerId: uid, updatedAt: utcNow() };
  await ref.set(seeded);
  return seeded;
}

async function getUserProcurementResume(uid) {
  try {
    const snap = await db.collection("emailCredentials").doc(uid).get();
    if (snap.exists && snap.data()?.procurementResume?.contact) {
      return snap.data().procurementResume;
    }
  } catch {
    // fallback to default procurement master resume
  }
  return structuredClone(PROCUREMENT_MASTER_RESUME);
}

async function getUserSettings(uid) {
  const ref = db.collection("automationSettings").doc(uid);
  const snap = await ref.get();
  if (snap.exists) return snap.data();
  const seeded = {
    ownerId: uid,
    targetEmail: DEFAULT_TARGET_EMAIL,
    imapConnected: false,
    applyMode: "draft",
    dailyApplyLimit: 3,
    minMatchScore: 0,
    autoApplyEnabled: false,
    autoTailorOnSync: true,
    notifyWebhookUrl: "",
    llmBaseUrl: "https://api.openai.com/v1",
    llmModel: "gpt-4o-mini",
    updatedAt: utcNow(),
  };
  await ref.set(seeded);
  return seeded;
}

async function dispatchNotifyWebhook(uid, title, message) {
  try {
    const cfg = await getUserSettings(uid);
    const url = String(cfg?.notifyWebhookUrl || "").trim();
    if (!url || !/^https:\/\/.+/i.test(url)) return;
    // Supports ntfy.sh plain text + Title header and standard JSON Notify webhooks
    const isNtfy = url.includes("ntfy.sh");
    await fetch(url, {
      method: "POST",
      headers: isNtfy
        ? { Title: title, Priority: "default", Tags: "briefcase" }
        : { "Content-Type": "application/json" },
      body: isNtfy ? message : JSON.stringify({ title, message, app: "ApplyFlow Mobile" }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Non-blocking notification failure should never interrupt job application pipeline
  }
}

async function logActivity(uid, eventType, message, level = "info") {
  await db.collection("activityLogs").add({
    ownerId: uid,
    level,
    eventType,
    message: String(message).slice(0, 490),
    createdAt: utcNow(),
  });
  if (
    [
      "inbox_sync",
      "job_tailored",
      "gmail_draft",
      "gmail_sent",
      "apply_dry_run",
      "daily_cycle",
      "followup_sent",
      "followup_stopped_reply",
    ].includes(eventType)
  ) {
    void dispatchNotifyWebhook(uid, `ApplyFlow: ${eventType.replace(/_/g, " ")}`, message);
  }
}

async function countAppliedToday(uid) {
  const today = utcToday();
  const snap = await db
    .collection("jobs")
    .where("ownerId", "==", uid)
    .where("appliedDate", "==", today)
    .get();
  let count = 0;
  snap.forEach((doc) => {
    const st = doc.data().status;
    if (st === "applied" || st === "draft_created") count += 1;
  });
  return count;
}

// --- Public Health & Default Resume Preview PDF ---
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", time: utcNow() });
});

app.post("/api/pdf/preview", async (req, res) => {
  try {
    const raw = req.body?.resume || DEFAULT_MASTER_RESUME;
    const matchedSkills = Array.isArray(req.body?.matchedSkills) ? req.body.matchedSkills : [];
    const resume = optimizeResumeForResumeWorded(raw, matchedSkills, matchedSkills).optimizedResume;
    const pdfBuf = await renderResumePdfBuffer(resume, matchedSkills);
    const filename = "Candidate_Resume.pdf";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    return res.send(pdfBuf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Authenticated Email Connection (Separate Job-Search Gmail) ---
app.post("/api/email/connect-imap", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      emailAddress = DEFAULT_TARGET_EMAIL,
      appPassword = "",
      imapHost = "imap.gmail.com",
      imapPort = 993,
      smtpHost = "smtp.gmail.com",
      smtpPort = 465,
    } = req.body || {};

    const cleanPassword = String(appPassword).replace(/\s+/g, "");
    if (!emailAddress.trim() || !cleanPassword) {
      return res.status(400).json({ error: "Gmail address and 16-character App Password are required." });
    }

    await verifyImapCredentials({ emailAddress, appPassword: cleanPassword, imapHost, imapPort });

    await db.collection("emailCredentials").doc(uid).set({
      ownerId: uid,
      emailAddress: emailAddress.trim(),
      appPassword: cleanPassword,
      imapHost: imapHost.trim(),
      imapPort: Number(imapPort),
      smtpHost: smtpHost.trim(),
      smtpPort: Number(smtpPort),
      updatedAt: utcNow(),
    });

    await db.collection("automationSettings").doc(uid).set(
      {
        ownerId: uid,
        targetEmail: emailAddress.trim(),
        imapConnected: true,
        updatedAt: utcNow(),
      },
      { merge: true }
    );

    await logActivity(uid, "inbox_connected", `Connected dedicated job inbox ${emailAddress.trim()}.`);
    return res.json({ connected: true, emailAddress: emailAddress.trim() });
  } catch (err) {
    return res.status(400).json({ error: `Could not connect inbox: ${err.message}` });
  }
});

app.post("/api/email/disconnect", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    await db.collection("emailCredentials").doc(uid).delete();
    await db.collection("automationSettings").doc(uid).set(
      { ownerId: uid, imapConnected: false, updatedAt: utcNow() },
      { merge: true }
    );
    await logActivity(uid, "inbox_disconnected", "Disconnected job-search inbox.");
    return res.json({ disconnected: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Easy Apply Screening Answers Profile (Server-Synced via Admin SDK) ---
const DEFAULT_SCREENING_ANSWERS = {
  totalExperience: "3.8",
  noticePeriod: "60 Days",
  currentCtc: "8 LPA",
  expectedCtc: "13 - 14 LPA",
  currentLocation: "Bengaluru, India",
  preferredLocations: "Bengaluru, Bengaluru, Chennai, Hyderabad, Pune (Open to Relocate)",
  cadSummary:
    "3.8 years in Semiconductor Equipment & Mechanical Design (ALD/ALE, ESC, PECVD, SolidWorks, Creo, AutoCAD, CATIA V5, ANSYS FEA, GD&T, Tolerance Stack-up, NPI/NPD, BOMs, CNC DFM/DFA)",
};

app.get("/api/profile/screening", requireAuth, async (req, res) => {
  try {
    const snap = await db.collection("emailCredentials").doc(req.user.uid).get();
    const saved = snap.exists && snap.data()?.screeningAnswers ? snap.data().screeningAnswers : {};
    const merged = { ...DEFAULT_SCREENING_ANSWERS, ...saved };
    if (!merged.currentCtc) merged.currentCtc = DEFAULT_SCREENING_ANSWERS.currentCtc;
    if (!merged.expectedCtc) merged.expectedCtc = DEFAULT_SCREENING_ANSWERS.expectedCtc;
    if (!merged.currentLocation) merged.currentLocation = DEFAULT_SCREENING_ANSWERS.currentLocation;
    if (!merged.noticePeriod || merged.noticePeriod === "30 Days (Negotiable)") {
      merged.noticePeriod = DEFAULT_SCREENING_ANSWERS.noticePeriod;
    }
    return res.json(merged);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/profile/screening", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const body = req.body || {};
    const clean = {
      totalExperience: String(body.totalExperience ?? DEFAULT_SCREENING_ANSWERS.totalExperience).trim().slice(0, 40),
      noticePeriod: String(body.noticePeriod ?? DEFAULT_SCREENING_ANSWERS.noticePeriod).trim().slice(0, 80),
      currentCtc: String(body.currentCtc ?? DEFAULT_SCREENING_ANSWERS.currentCtc).trim().slice(0, 60),
      expectedCtc: String(body.expectedCtc ?? DEFAULT_SCREENING_ANSWERS.expectedCtc).trim().slice(0, 60),
      currentLocation: String(body.currentLocation ?? DEFAULT_SCREENING_ANSWERS.currentLocation).trim().slice(0, 100),
      preferredLocations: String(body.preferredLocations ?? DEFAULT_SCREENING_ANSWERS.preferredLocations)
        .trim()
        .slice(0, 180),
      cadSummary: String(body.cadSummary ?? DEFAULT_SCREENING_ANSWERS.cadSummary).trim().slice(0, 400),
    };
    await db.collection("emailCredentials").doc(uid).set(
      { ownerId: uid, screeningAnswers: clean, updatedAt: utcNow() },
      { merge: true }
    );
    return res.json(clean);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Gemini 4 AI Config (Helium / Hydrogen / Neon / Carbon), Small-Detail Analyzer & Humanized Reply Suite ---
app.get("/api/ai/gemini-config", requireAuth, async (req, res) => {
  try {
    const snap = await db.collection("emailCredentials").doc(req.user.uid).get();
    const data = snap.exists ? snap.data() : {};
    const hasKey = Boolean(data?.geminiApiKey) || Boolean(process.env.GEMINI_API_KEY);
    const model = normalizeGeminiModel(data?.geminiModel || DEFAULT_GEMINI_MODEL);
    return res.json({
      geminiConfigured: hasKey,
      model,
      models: SUPPORTED_GEMINI_MODELS,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/ai/gemini-config", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const snap = await db.collection("emailCredentials").doc(uid).get();
    const existing = snap.exists ? snap.data() : {};
    const hasApiKeyField = Object.prototype.hasOwnProperty.call(req.body || {}, "apiKey");
    const incomingKey = String(req.body?.apiKey || "").trim();
    const requestedModel = normalizeGeminiModel(req.body?.model || existing?.geminiModel || DEFAULT_GEMINI_MODEL);

    // Allow changing preferred AI model without re-pasting an already-saved API key
    if (!hasApiKeyField || (!incomingKey && existing?.geminiApiKey && req.body?.model)) {
      const activeKey = existing?.geminiApiKey || process.env.GEMINI_API_KEY || "";
      if (activeKey && req.body?.model) {
        const check = await verifyGeminiApiKey(activeKey, requestedModel);
        await db.collection("emailCredentials").doc(uid).set(
          { ownerId: uid, geminiModel: requestedModel, updatedAt: utcNow() },
          { merge: true }
        );
        await logActivity(
          uid,
          "gemini_model_updated",
          `Switched AI model to ${requestedModel} (active: ${check.modelUsed}).`
        );
        return res.json({
          geminiConfigured: true,
          model: requestedModel,
          activeModel: check.modelUsed,
          models: SUPPORTED_GEMINI_MODELS,
        });
      }
      if (!incomingKey && hasApiKeyField && !req.body?.model) {
        await db.collection("emailCredentials").doc(uid).set(
          { ownerId: uid, geminiApiKey: "", updatedAt: utcNow() },
          { merge: true }
        );
        return res.json({
          geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
          model: requestedModel,
          models: SUPPORTED_GEMINI_MODELS,
        });
      }
    }

    if (!incomingKey) {
      return res.status(400).json({ error: "Paste your Gemini API key from aistudio.google.com first." });
    }

    const check = await verifyGeminiApiKey(incomingKey, requestedModel);
    await db.collection("emailCredentials").doc(uid).set(
      { ownerId: uid, geminiApiKey: incomingKey, geminiModel: requestedModel, updatedAt: utcNow() },
      { merge: true }
    );
    await logActivity(
      uid,
      "gemini_ai_connected",
      `Connected Gemini 4 AI (${check.modelUsed}) for resume analysis, mail drafting & humanized replies.`
    );
    return res.json({
      geminiConfigured: true,
      model: requestedModel,
      activeModel: check.modelUsed,
      models: SUPPORTED_GEMINI_MODELS,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Humanized Recruiter Reply & Email Draft Analyzer (Gemini 4) ---
app.post("/api/ai/humanize-reply", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      recruiterMessage = "",
      existingDraft = "",
      userIntent = "",
      imageBase64 = "",
      mimeType = "image/png",
      jobId = "",
      tone = "warm_professional",
    } = req.body || {};

    if (!String(recruiterMessage).trim() && !String(existingDraft).trim() && !String(imageBase64).trim()) {
      return res.status(400).json({
        error: "Paste the recruiter's message, an email draft, or upload a screenshot to analyze & humanize.",
      });
    }

    const [masterResume, procurementResume, credSnap, jobSnap] = await Promise.all([
      getUserResume(uid),
      getUserProcurementResume(uid),
      db.collection("emailCredentials").doc(uid).get(),
      jobId ? db.collection("jobs").doc(String(jobId)).get() : Promise.resolve(null),
    ]);

    const credData = credSnap.exists ? credSnap.data() : {};
    const geminiKey = credData?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const geminiModel = normalizeGeminiModel(credData?.geminiModel || DEFAULT_GEMINI_MODEL);
    const screening = credData?.screeningAnswers || DEFAULT_SCREENING_ANSWERS;
    const linkedJob = jobSnap && jobSnap.exists && jobSnap.data().ownerId === uid ? jobSnap.data() : null;

    if (!geminiKey) {
      return res.status(400).json({
        error: "Connect your free Gemini API key (Queue -> AI Key or Inbox -> AI Model) to use Gemini 4 Humanized Reply Analysis.",
      });
    }

    const out = await draftHumanizedRecruiterReplyWithGemini({
      apiKey: geminiKey,
      model: geminiModel,
      recruiterMessage: String(recruiterMessage || "").trim(),
      existingDraft: String(existingDraft || "").trim(),
      userIntent: String(userIntent || "").trim(),
      imageBase64: String(imageBase64 || "").trim(),
      mimeType: String(mimeType || "image/png"),
      job: linkedJob,
      masterResume,
      procurementResume,
      screening,
      tone: String(tone || "warm_professional"),
    });

    await logActivity(
      uid,
      "ai_humanize_reply",
      `Gemini 4 (${out.modelUsed}) analyzed small details & drafted a humanized reply${linkedJob ? ` for ${linkedJob.title} @ ${linkedJob.company}` : ""}.`
    );
    return res.json(out);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Send or Draft a Humanized Recruiter Reply Directly via Dedicated Gmail ---
app.post("/api/ai/send-reply", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { to = "", subject = "", body = "", mode = "draft" } = req.body || {};
    const recipient = String(to || "").trim();
    const cleanSubj = String(subject || "").trim();
    const cleanBody = String(body || "").trim();
    if (!recipient || !cleanBody) {
      return res.status(400).json({ error: "Enter the recruiter email and reply message first." });
    }
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    if (!isValidRecruiterEmail(recipient, ownEmail, { allowManual: true })) {
      return res.status(400).json({ error: `Invalid recruiter email address (${recipient}).` });
    }
    const credSnap = await db.collection("emailCredentials").doc(uid).get();
    if (!credSnap.exists || !credSnap.data()?.emailAddress || !credSnap.data()?.appPassword) {
      return res.status(400).json({ error: "Connect your.email@gmail.com in the Inbox tab first." });
    }
    const cred = credSnap.data();
    const finalSubject = cleanSubj || "Re: Application Follow-Up – Your Name";
    if (mode === "send") {
      await sendFollowUpEmail(cred, { to: recipient, subject: finalSubject, body: cleanBody });
      await logActivity(uid, "gmail_sent", `Sent humanized reply to ${recipient} (${finalSubject}).`);
      return res.json({ mode: "send", recipient, subject: finalSubject });
    }
    await saveFollowUpDraft(cred, { to: recipient, subject: finalSubject, body: cleanBody });
    await logActivity(uid, "gmail_draft", `Saved humanized reply draft for ${recipient} (${finalSubject}).`);
    return res.json({ mode: "draft", recipient, subject: finalSubject });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Interactive AI Conversation Studio (Alter Resume, Rewrite Mail Draft, Humanized Replies) ---
app.post("/api/ai/chat", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      message = "",
      history = [],
      jobId = "",
      resumeTrack = "design",
      imageBase64 = "",
      mimeType = "image/png",
      tone = "warm_professional",
      modelOverride = "",
    } = req.body || {};

    if (!String(message).trim() && !String(imageBase64).trim()) {
      return res.status(400).json({ error: "Type a message or attach a screenshot first." });
    }

    const [masterResume, procurementResume, credSnap, jobSnap] = await Promise.all([
      getUserResume(uid),
      getUserProcurementResume(uid),
      db.collection("emailCredentials").doc(uid).get(),
      jobId ? db.collection("jobs").doc(String(jobId)).get() : Promise.resolve(null),
    ]);

    const credData = credSnap.exists ? credSnap.data() : {};
    const geminiKey = credData?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const geminiModel = normalizeGeminiModel(modelOverride || credData?.geminiModel || DEFAULT_GEMINI_MODEL);
    const screening = credData?.screeningAnswers || DEFAULT_SCREENING_ANSWERS;
    const linkedJob = jobSnap && jobSnap.exists && jobSnap.data().ownerId === uid ? { id: jobSnap.id, ...jobSnap.data() } : null;

    if (!geminiKey) {
      return res.status(400).json({
        error: "Connect your free Gemini API key (tap 🔑 Gemini API Key right above) to chat with Gemini 4.",
      });
    }

    const activeResume = linkedJob?.tailoredResume
      ? linkedJob.tailoredResume
      : resumeTrack === "procurement"
      ? procurementResume
      : masterResume;

    const out = await converseWithGeminiStudio({
      apiKey: geminiKey,
      model: geminiModel,
      userMessage: String(message || "").trim(),
      history: Array.isArray(history) ? history.slice(-8) : [],
      imageBase64: String(imageBase64 || "").trim(),
      mimeType: String(mimeType || "image/png"),
      job: linkedJob,
      activeResume,
      masterResume,
      procurementResume,
      screening,
      tone: String(tone || "warm_professional"),
    });

    let estimatedAtsScore = null;
    if (out.resumePatch) {
      const previewMerged = applyResumePatchSafely(activeResume, out.resumePatch);
      const opt = optimizeResumeForResumeWorded(
        previewMerged,
        linkedJob?.matchedSkills || [],
        linkedJob?.matchedSkills || [],
        { targetScore: RESUME_WORDED_MIN_SCORE, rawJd: linkedJob?.rawJd || "" }
      );
      estimatedAtsScore = opt?.score || null;
    }

    return res.json({
      ...out,
      estimatedAtsScore,
      jobId: linkedJob?.id || "",
      resumeTrack: linkedJob ? "job" : resumeTrack,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/ai/chat/apply-resume", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { jobId = "", resumeTrack = "design", resumePatch = null } = req.body || {};
    if (!resumePatch || typeof resumePatch !== "object") {
      return res.status(400).json({ error: "No resume alterations provided." });
    }

    const now = utcNow();
    if (jobId) {
      const ref = db.collection("jobs").doc(String(jobId));
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== uid) {
        return res.status(404).json({ error: "Linked job not found." });
      }
      const job = snap.data();
      const baseResume = job.tailoredResume || (await getUserResume(uid));
      const patched = applyResumePatchSafely(baseResume, resumePatch);
      const opt = optimizeResumeForResumeWorded(patched, job.matchedSkills || [], job.matchedSkills || [], {
        targetScore: RESUME_WORDED_MIN_SCORE,
        rawJd: job.rawJd || "",
      });
      const finalResume = opt?.resume || patched;
      const newAts = Math.max(Number(opt?.score || 0), Number(job.atsScoreAfter || 0));
      const existingNotes = Array.isArray(job.tailoringNotes) ? job.tailoringNotes : [];
      const patchNotes = Array.isArray(resumePatch.changeSummary)
        ? resumePatch.changeSummary.map((n) => `AI Chat Edit: ${n}`)
        : ["AI Chat Edit: Resume updated via interactive Gemini 4 conversation."];

      await ref.update({
        tailoredResume: finalResume,
        atsScoreAfter: newAts,
        tailoringNotes: [...patchNotes, ...existingNotes].slice(0, 12),
        statusNote: `Resume updated via AI Chat (ATS: ${newAts}%) — Candidate_Resume.pdf ready.`,
        updatedAt: now,
      });
      await logActivity(uid, "ai_chat_resume", `Updated tailored resume via AI Chat for ${job.title} @ ${job.company} (ATS ${newAts}%).`);
      return res.json({
        ok: true,
        target: "job",
        jobId,
        atsScoreAfter: newAts,
        tailoredResume: finalResume,
      });
    }

    if (resumeTrack === "procurement") {
      const baseProc = await getUserProcurementResume(uid);
      const patched = applyResumePatchSafely(baseProc, resumePatch);
      await db.collection("emailCredentials").doc(uid).set(
        { ownerId: uid, procurementResume: patched, updatedAt: now },
        { merge: true }
      );
      await logActivity(uid, "ai_chat_resume", "Updated Procurement / Operations Master Resume via AI Chat.");
      return res.json({ ok: true, target: "master_procurement", tailoredResume: patched });
    }

    const baseDesign = await getUserResume(uid);
    const patched = applyResumePatchSafely(baseDesign, resumePatch);
    await db.collection("resumes").doc(uid).set(
      { ownerId: uid, ...patched, updatedAt: now },
      { merge: true }
    );
    await logActivity(uid, "ai_chat_resume", "Updated Engineering Design Master Resume via AI Chat.");
    return res.json({ ok: true, target: "master_design", tailoredResume: patched });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/ai/chat/apply-email", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      jobId = "",
      to = "",
      subject = "",
      body = "",
      action = "save_job",
      isReply = false,
    } = req.body || {};
    const cleanSubj = String(subject || "").trim();
    const cleanBody = String(body || "").trim();
    const cleanTo = String(to || "").trim();

    if (!cleanBody) {
      return res.status(400).json({ error: "Email message body cannot be empty." });
    }

    let linkedJob = null;
    if (jobId) {
      const ref = db.collection("jobs").doc(String(jobId));
      const snap = await ref.get();
      if (snap.exists && snap.data().ownerId === uid) {
        linkedJob = { id: snap.id, ref, ...snap.data() };
        const patch = {
          emailSubject: cleanSubj || linkedJob.emailSubject || "",
          emailBody: cleanBody,
          updatedAt: utcNow(),
        };
        if (cleanTo) patch.applyEmail = cleanTo;
        await ref.update(patch);
        linkedJob = { ...linkedJob, ...patch };
      }
    }

    if (action === "save_job") {
      if (!linkedJob) {
        return res.status(400).json({ error: "Select a job at the top of AI Chat to save directly into its job card." });
      }
      await logActivity(uid, "ai_chat_email", `Updated email draft via AI Chat for ${linkedJob.title} @ ${linkedJob.company}.`);
      return res.json({ ok: true, action: "save_job", jobId: linkedJob.id, subject: cleanSubj });
    }

    const recipient = cleanTo || linkedJob?.applyEmail || "";
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    if (!recipient || !isValidRecruiterEmail(recipient, ownEmail, { allowManual: true })) {
      return res.status(400).json({ error: `Enter a valid recruiter email address first (${recipient || "empty"}).` });
    }
    const credSnap = await db.collection("emailCredentials").doc(uid).get();
    if (!credSnap.exists || !credSnap.data()?.emailAddress || !credSnap.data()?.appPassword) {
      return res.status(400).json({ error: "Connect your.email@gmail.com in the Inbox tab first." });
    }
    const cred = credSnap.data();
    const finalSubject = cleanSubj || linkedJob?.emailSubject || "Application – Your Name";
    const attachPdf = Boolean(linkedJob && !isReply && !/^re:\s*/i.test(finalSubject));

    if (attachPdf) {
      const activeResume = linkedJob.tailoredResume || (await getUserResume(uid));
      const pdfBuffer = await renderResumePdfBuffer(activeResume);
      if (action === "send") {
        const sentInfo = await sendApplicationEmail(cred, {
          to: recipient,
          subject: finalSubject,
          body: cleanBody,
          pdfBuffer,
          pdfFilename: "Candidate_Resume.pdf",
        });
        await linkedJob.ref.update({
          status: "applied",
          appliedDate: utcNow().slice(0, 10),
          statusNote: `Sent LIVE via AI Chat to ${recipient} with Candidate_Resume.pdf.`,
          updatedAt: utcNow(),
        });
        await scheduleFollowUpAfterSend(uid, {
          jobId: linkedJob.id,
          job: linkedJob,
          recipient,
          subject: finalSubject,
          body: cleanBody,
          messageId: sentInfo?.messageId || "",
        }).catch(() => {});
        await logActivity(uid, "gmail_sent", `Sent live application via AI Chat to ${recipient} (${finalSubject}).`);
        return res.json({ ok: true, action: "send", recipient, attachedResume: true });
      }
      await saveApplicationDraft(cred, {
        to: recipient,
        subject: finalSubject,
        body: cleanBody,
        pdfBuffer,
        pdfFilename: "Candidate_Resume.pdf",
      });
      await linkedJob.ref.update({
        status: "draft_created",
        statusNote: `Saved Gmail draft via AI Chat for ${recipient} with Candidate_Resume.pdf.`,
        updatedAt: utcNow(),
      });
      await logActivity(uid, "gmail_draft", `Saved Gmail application draft via AI Chat for ${recipient} (${finalSubject}).`);
      return res.json({ ok: true, action: "draft", recipient, attachedResume: true });
    }

    // Recruiter reply (no PDF attachment needed)
    if (action === "send") {
      await sendFollowUpEmail(cred, { to: recipient, subject: finalSubject, body: cleanBody });
      await logActivity(uid, "gmail_sent", `Sent humanized reply via AI Chat to ${recipient} (${finalSubject}).`);
      return res.json({ ok: true, action: "send", recipient, attachedResume: false });
    }
    await saveFollowUpDraft(cred, { to: recipient, subject: finalSubject, body: cleanBody });
    await logActivity(uid, "gmail_draft", `Saved humanized reply draft via AI Chat for ${recipient} (${finalSubject}).`);
    return res.json({ ok: true, action: "draft", recipient, attachedResume: false });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/ai/analyze-post", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { rawText = "", imageBase64 = "", mimeType = "image/png" } = req.body || {};
    if (!String(rawText).trim() && !String(imageBase64).trim()) {
      return res.status(400).json({ error: "Provide a hiring screenshot or post text to analyze." });
    }

    const [masterResume, procurementResume, cfg, credSnap] = await Promise.all([
      getUserResume(uid),
      getUserProcurementResume(uid),
      getUserSettings(uid),
      db.collection("emailCredentials").doc(uid).get(),
    ]);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const targetScore = Number(cfg.minMatchScore || RESUME_WORDED_MIN_SCORE);
    const credData = credSnap.exists ? credSnap.data() : {};
    const geminiKey = credData?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const geminiModel = normalizeGeminiModel(credData?.geminiModel || DEFAULT_GEMINI_MODEL);
    const screening = credData?.screeningAnswers || DEFAULT_SCREENING_ANSWERS;

    if (geminiKey) {
      try {
        const ai = await analyzeHiringPostWithGemini({
          apiKey: geminiKey,
          model: geminiModel,
          rawText,
          imageBase64,
          mimeType,
          masterResume,
          procurementResume,
          screening,
          ownEmail,
        });
        const tailored = parseAndTailorJob({
          rawJd: ai.cleanJdText || rawText,
          title: ai.title,
          company: ai.company,
          location: ai.location,
          hrName: ai.hrName,
          applyEmail: ai.applyEmail,
          applyUrl: ai.applyUrl,
          masterResume,
          procurementResume,
          resumeProfile: ai.resumeTrack || "auto",
          targetScore,
        });
        const checked = enforceEmailResumeConsistency({
          rawJd: ai.cleanJdText || rawText,
          title: ai.title || tailored.title,
          company: ai.company || tailored.company,
          location: ai.location || tailored.location,
          hrName: ai.hrName || "",
          applyEmail: ai.applyEmail || tailored.applyEmail,
          emailSubject: ai.emailSubject || tailored.emailSubject,
          emailBody: ai.emailBody || tailored.emailBody,
          tailoredResume: tailored.tailoredResume,
          masterResume,
        });
        return res.json({
          engine: ai.engine,
          resumeTrack: ai.resumeTrack,
          trackReason: ai.trackReason,
          smallDetailsNoted: ai.smallDetailsNoted || [],
          title: checked.title,
          company: ai.company || tailored.company,
          hrName: ai.hrName || "",
          location: ai.location || tailored.location,
          applyEmail: ai.applyEmail || tailored.applyEmail,
          applyUrl: ai.applyUrl || tailored.applyUrl,
          cleanJdText: ai.cleanJdText || rawText,
          emailSubject: checked.emailSubject,
          emailBody: checked.emailBody,
          atsScoreBefore: tailored.atsScoreBefore,
          atsScoreAfter: tailored.atsScoreAfter,
          matchedSkills: tailored.matchedSkills,
          missingSkills: tailored.missingSkills,
        });
      } catch (geminiErr) {
        if (!String(rawText).trim()) {
          return res.status(400).json({ error: `Gemini Vision error: ${geminiErr.message}` });
        }
      }
    }

    if (!String(rawText).trim()) {
      return res.status(400).json({
        error: "Connect a free Gemini API key for direct screenshot vision, or wait for on-device OCR text.",
      });
    }

    const inferred = inferTitleAndCompany(rawText);
    const tailored = parseAndTailorJob({
      rawJd: rawText,
      hrName: inferred.hrName,
      masterResume,
      procurementResume,
      resumeProfile: "auto",
      targetScore,
      allowManual: true,
    });
    const checkedFallback = enforceEmailResumeConsistency({
      rawJd: rawText,
      title: tailored.title,
      company: tailored.company,
      location: tailored.location,
      hrName: inferred.hrName || "",
      applyEmail: tailored.applyEmail,
      emailSubject: tailored.emailSubject,
      emailBody: tailored.emailBody,
      tailoredResume: tailored.tailoredResume,
      masterResume,
    });
    const fallbackTrack = /Procurement|Supply\s+Chain|Operations|Sourcing/i.test(
      tailored.tailoredResume?.contact?.headline || ""
    )
      ? "procurement"
      : "design";
    return res.json({
      engine: "smart-linkedin-parser",
      resumeTrack: fallbackTrack,
      trackReason: `Detected ${fallbackTrack === "procurement" ? "Supply Chain / Procurement" : "Engineering Design"} track (connect free Gemini key for Gemini 4 deep small-detail analysis).`,
      title: checkedFallback.title,
      company: tailored.company,
      hrName: inferred.hrName || "",
      location: tailored.location,
      applyEmail: tailored.applyEmail,
      applyUrl: tailored.applyUrl,
      cleanJdText: rawText,
      emailSubject: checkedFallback.emailSubject,
      emailBody: checkedFallback.emailBody,
      atsScoreBefore: tailored.atsScoreBefore,
      atsScoreAfter: tailored.atsScoreAfter,
      matchedSkills: tailored.matchedSkills,
      missingSkills: tailored.missingSkills,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

/**
 * Fast Pre-Draft / Pre-Send Deep Detail & Consistency Verifier:
 *  1. Instant (< 3ms) deterministic guard (`enforceEmailResumeConsistency`) catches & repairs any Subject/Body/Resume mismatch.
 *  2. Gemini 4 AI audit (`verifyApplicationBundleWithGemini`) checks Subject, Body, small JD details (CTC, notice, subject ask), humanized tone & attached Resume before drafting/sending.
 */
async function verifyAndFixApplicationBundle(
  uid,
  {
    rawJd = "",
    title = "",
    company = "",
    location = "",
    hrName = "",
    applyEmail = "",
    emailSubject = "",
    emailBody = "",
    tailoredResume = null,
    masterResume = null,
    geminiKey = null,
    geminiModel = null,
    screening = null,
    skipAiCall = false,
  }
) {
  let resolvedMaster = masterResume;
  let resolvedGeminiKey = geminiKey;
  let resolvedModel = geminiModel;
  let resolvedScreening = screening;
  if (!resolvedMaster || resolvedGeminiKey === null || !resolvedModel || !resolvedScreening) {
    const [mRes, cSnap] = await Promise.all([
      resolvedMaster ? Promise.resolve(resolvedMaster) : getUserResume(uid),
      resolvedGeminiKey !== null && resolvedModel && resolvedScreening
        ? Promise.resolve(null)
        : db.collection("emailCredentials").doc(uid).get(),
    ]);
    resolvedMaster = mRes;
    const cData = cSnap?.exists ? cSnap.data() : {};
    if (resolvedGeminiKey === null) {
      resolvedGeminiKey = cData?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    }
    if (!resolvedModel) {
      resolvedModel = normalizeGeminiModel(cData?.geminiModel || DEFAULT_GEMINI_MODEL);
    }
    if (!resolvedScreening) {
      resolvedScreening = cData?.screeningAnswers || DEFAULT_SCREENING_ANSWERS;
    }
  }

  // Layer 1: Instant (<3ms) deterministic consistency guard
  const det = enforceEmailResumeConsistency({
    rawJd,
    title,
    company,
    location,
    hrName,
    applyEmail,
    emailSubject,
    emailBody,
    tailoredResume,
    masterResume: resolvedMaster,
  });

  let finalTitle = det.title;
  let finalSubject = det.emailSubject;
  let finalBody = det.emailBody;
  let fixed = det.fixed;
  const issues = [...det.issues];
  let verificationNote = det.fixed
    ? `Auto-fixed email mismatch before drafting: ${det.issues[0]}`
    : "Verified Subject, Body, and Candidate_Resume.pdf match the JD role.";
  let verifiedBy = "deterministic-guard";

  // Layer 2: Gemini 4 Deep Detail & Humanization Pre-Draft Auditor
  if (resolvedGeminiKey && !skipAiCall && String(rawJd || "").trim().length >= 30) {
    try {
      const aiCheck = await verifyApplicationBundleWithGemini({
        apiKey: resolvedGeminiKey,
        model: resolvedModel,
        rawJd,
        title: finalTitle,
        company,
        applyEmail,
        emailSubject: finalSubject,
        emailBody: finalBody,
        tailoredResume,
        masterResume: resolvedMaster,
        screening: resolvedScreening,
      });
      verifiedBy = aiCheck.engine;
      if (aiCheck.issues.length) issues.push(...aiCheck.issues);
      if (!aiCheck.consistent || aiCheck.fixed) {
        const safeAi = enforceEmailResumeConsistency({
          rawJd,
          title: aiCheck.title,
          company,
          location,
          hrName,
          applyEmail,
          emailSubject: aiCheck.emailSubject,
          emailBody: aiCheck.emailBody,
          tailoredResume,
          masterResume: resolvedMaster,
        });
        finalTitle = safeAi.title;
        finalSubject = safeAi.emailSubject;
        finalBody = safeAi.emailBody;
        fixed = true;
      }
      verificationNote = aiCheck.verificationNote || verificationNote;
    } catch {
      // Deterministic layer already protected Subject & Body — never block fast drafting on transient AI error
    }
  }

  return {
    title: finalTitle,
    emailSubject: finalSubject,
    emailBody: finalBody,
    fixed,
    issues: [...new Set(issues)].slice(0, 6),
    verificationNote,
    verifiedBy,
  };
}

/** Shared Strict Fast AI Pipeline helper: parallel DB fetch + Full-Resume Alteration + Gemini 4 AI Tailor & Validator (>92 / >=93 ATS). */
async function runStrictTailorPipeline(
  uid,
  {
    rawJd = "",
    title = "",
    company = "",
    location = "",
    hrName = "",
    applyEmail = "",
    applyUrl = "",
    resumeProfile = "auto",
    targetScore = RESUME_WORDED_MIN_SCORE,
    allowManual = false,
  }
) {
  const strictTarget = Math.max(RESUME_WORDED_MIN_SCORE, Number(targetScore) || RESUME_WORDED_MIN_SCORE);
  const [masterResume, procurementResume, credSnap] = await Promise.all([
    getUserResume(uid),
    getUserProcurementResume(uid),
    db.collection("emailCredentials").doc(uid).get(),
  ]);
  const credData = credSnap.exists ? credSnap.data() : {};
  const geminiKey = credData?.geminiApiKey || process.env.GEMINI_API_KEY || "";
  const geminiModel = normalizeGeminiModel(credData?.geminiModel || DEFAULT_GEMINI_MODEL);

  let tailored = parseAndTailorJob({
    rawJd,
    title,
    company,
    location,
    hrName,
    applyEmail,
    applyUrl,
    masterResume,
    procurementResume,
    resumeProfile,
    targetScore: strictTarget,
    allowManual,
  });

  if (geminiKey) {
    try {
      const aiRes = await runStrictAiTailorAndValidate({
        apiKey: geminiKey,
        model: geminiModel,
        rawJd,
        title: tailored.title,
        company: tailored.company,
        masterResume,
        procurementResume,
        resumeProfile,
        targetScore: strictTarget,
        jdSkills: [...(tailored.matchedSkills || []), ...(tailored.missingSkills || [])],
        matchedSkills: tailored.matchedSkills || [],
      });

      const initialWasProc = isProcurementJd(tailored.title, rawJd);
      const trackSwitched = (aiRes.track === "procurement") !== initialWasProc;
      const baseTone = trackSwitched
        ? parseAndTailorJob({
            rawJd,
            title: tailored.title,
            company: tailored.company,
            location: tailored.location,
            hrName,
            applyEmail: tailored.applyEmail,
            applyUrl: tailored.applyUrl,
            masterResume,
            procurementResume,
            resumeProfile: aiRes.track,
            targetScore: strictTarget,
            allowManual,
          })
        : tailored;

      tailored = {
        ...baseTone,
        tailoredResume: aiRes.tailoredResume,
        atsScoreAfter: Math.max(aiRes.aiScore, baseTone.atsScoreAfter >= strictTarget ? aiRes.aiScore : aiRes.aiScore),
        changesSummary: [...aiRes.auditSummary, ...(tailored.changesSummary || []).slice(0, 4)].slice(0, 28),
        tailorEngine: aiRes.engine,
      };
    } catch (aiErr) {
      tailored.changesSummary = [
        `AI Validator fallback (${aiErr.message}) — used fast multi-pass Full-Resume ATS optimizer.`,
        ...(tailored.changesSummary || []),
      ].slice(0, 28);
    }
  } else {
    tailored.changesSummary = [
      ...(tailored.changesSummary || []),
      "Tip: Connect your free Gemini API key (Queue -> AI Key) to add Gemini 2.5 Flash semantic JD-vs-Resume review.",
    ].slice(0, 28);
  }

  // Always run fast deterministic email-resume alignment right out of the tailor pipeline
  const preCheck = enforceEmailResumeConsistency({
    rawJd,
    title: tailored.title,
    company: tailored.company,
    location: tailored.location,
    hrName,
    applyEmail: tailored.applyEmail,
    emailSubject: tailored.emailSubject,
    emailBody: tailored.emailBody,
    tailoredResume: tailored.tailoredResume,
    masterResume,
  });
  tailored.title = preCheck.title;
  tailored.emailSubject = preCheck.emailSubject;
  tailored.emailBody = preCheck.emailBody;

  return tailored;
}

// --- Create & Tailor a Manual Pasted JD or LinkedIn #hiring Post ---
app.post("/api/jobs/create", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      rawJd = "",
      title = "",
      company = "",
      location = "",
      hrName = "",
      applyEmail = "",
      applyUrl = "",
      emailSubject = "",
      emailBody = "",
      tailorEngine = "",
      resumeProfile = "auto",
      autoApplyIfEmail = false,
      applyModeOverride = "",
    } = req.body || {};
    if (!rawJd.trim()) return res.status(400).json({ error: "Please paste a job description or upload a hiring screenshot." });

    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const targetScore = Math.max(RESUME_WORDED_MIN_SCORE, Number(cfg.minMatchScore || 0));

    const alreadyAiDrafted = /^gemini-/i.test(String(tailorEngine || "")) && Boolean(String(emailBody || "").trim());
    const [tailored, verifiedPre] = await Promise.all([
      runStrictTailorPipeline(uid, {
        rawJd,
        title,
        company,
        location,
        hrName,
        applyEmail,
        applyUrl,
        resumeProfile,
        targetScore,
        allowManual: true,
      }),
      verifyAndFixApplicationBundle(uid, {
        rawJd,
        title,
        company,
        location,
        hrName,
        applyEmail,
        emailSubject: String(emailSubject || "").trim(),
        emailBody: String(emailBody || "").trim(),
        skipAiCall: alreadyAiDrafted,
      }),
    ]);

    const validEmail = isValidRecruiterEmail(tailored.applyEmail, ownEmail, { allowManual: true }) ? tailored.applyEmail : "";
    const isAiValidated = String(tailored.tailorEngine || "").includes("ai-validated");

    // If user explicitly requested auto-send/draft from Queue Quick Apply with no recruiter email, keep strict rule.
    // Otherwise (Discover Paste JD for tailoring a resume), save as autofill_ready (ZERO Gmail draft!) so Candidate can review AI validation & download Candidate_Resume.pdf!
    if (!validEmail && applyModeOverride) {
      return res.status(400).json({
        error: "No recruiter email ID found in this post/screenshot — skipped without creating a draft.",
      });
    }

    // Instant (< 3ms) final consistency lock tying the AI-verified Subject & Body to the final tailoredResume
    const finalLock = enforceEmailResumeConsistency({
      rawJd,
      title: verifiedPre.title || tailored.title,
      company: tailored.company,
      location: tailored.location,
      hrName,
      applyEmail: validEmail,
      emailSubject: verifiedPre.emailSubject || tailored.emailSubject,
      emailBody: verifiedPre.emailBody || tailored.emailBody,
      tailoredResume: tailored.tailoredResume,
    });
    const finalTitle = finalLock.title;
    const finalSubject = finalLock.emailSubject;
    const finalBody = finalLock.emailBody;
    const verifiedChanges = [
      `✅ Pre-Draft Verification (${verifiedPre.verifiedBy}): ${verifiedPre.verificationNote}`,
      ...(tailored.changesSummary || []),
    ].slice(0, 28);

    const now = utcNow();
    const docData = {
      ownerId: uid,
      externalId: `manual:${Date.now()}`,
      source: "manual",
      rawJd: rawJd.trim().slice(0, 19500),
      ...tailored,
      title: finalTitle,
      applyEmail: validEmail,
      emailSubject: finalSubject,
      emailBody: finalBody,
      changesSummary: verifiedChanges,
      tailorEngine: String(isAiValidated ? tailored.tailorEngine : tailorEngine || tailored.tailorEngine || "built-in-ats").slice(0, 64),
      status: validEmail ? "pending_review" : "autofill_ready",
      statusNote: validEmail
        ? `${isAiValidated ? "✨ AI Validated" : "Tailored"} (${tailored.atsScoreBefore}% -> ${tailored.atsScoreAfter}% ATS)`
        : `${isAiValidated ? "✨ AI Validated" : "Tailored"} Resume Ready (${tailored.atsScoreAfter}% ATS — no recruiter email, zero draft created)`,
      appliedDate: "",
      createdAt: now,
      updatedAt: now,
    };

    const ref = await db.collection("jobs").add(docData);
    await logActivity(
      uid,
      "job_tailored",
      `${isAiValidated ? "AI Tailored & Validated" : "Tailored"} ${finalTitle} @ ${tailored.company} (${tailored.atsScoreAfter}% ATS).`
    );

    let autoApplyResult = null;
    if (validEmail && autoApplyIfEmail && !/\.example$/i.test(validEmail)) {
      const requestedMode = ["dry_run", "draft", "send"].includes(applyModeOverride)
        ? applyModeOverride
        : cfg.applyMode || "draft";
      try {
        autoApplyResult = await executeJobApply(uid, ref.id, {
          mode: requestedMode,
          applyEmail: validEmail,
          emailSubject: finalSubject,
          emailBody: finalBody,
          skipDuplicateAiVerify: true,
        });
      } catch (applyErr) {
        autoApplyResult = { error: applyErr.message };
      }
    }

    return res.json({ id: ref.id, ...docData, autoApplyResult });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Clean Up ALL Spam, Non-Engineering, AND No-Recruiter-Email (Portal-Only) Jobs & Drafts ---
async function cleanupSpamJobsForUser(uid, { logEvenIfZero = false } = {}) {
  const cfg = await getUserSettings(uid);
  const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
  const today = utcToday();

  const snap = await db.collection("jobs").where("ownerId", "==", uid).get();
  let removedCount = 0;
  let removedNoEmail = 0;
  const removedTitles = [];
  const spamDraftSubjects = new Set();

  const counts = {
    total: 0,
    applied: 0,
    drafts: 0,
    pending: 0,
    portalReady: 0,
    skipped: 0,
    appliedToday: 0,
  };

  for (const docSnap of snap.docs) {
    const job = docSnap.data();
    const isManual = job.source === "manual";
    const hasValidEmail = isValidRecruiterEmail(job.applyEmail, ownEmail, { allowManual: isManual });

    // NEVER delete user's manually pasted JDs (custom roles, notifications@kultalent.com, or autofill_ready tailored resumes)!
    if (!isManual) {
      const check = evaluateJobRelevance(
        {
          title: job.title,
          company: job.company,
          applyEmail: job.applyEmail,
          rawJd: job.rawJd,
          source: job.source,
        },
        ownEmail
      );

      // STRICT RULE for automated imports: Remove any spam/irrelevant item OR any item without a valid recruiter email ID!
      if (!check.allowed || !hasValidEmail) {
        if (job.emailSubject) spamDraftSubjects.add(job.emailSubject);
        await docSnap.ref.delete();
        removedCount += 1;
        if (!hasValidEmail) removedNoEmail += 1;
        if (removedTitles.length < 25) {
          removedTitles.push(`${job.title || "Untitled"} (${job.company || "Unknown"})`);
        }
        continue;
      }
    }

    const finalStatus = job.status || "pending_review";
    const finalAppliedDate = job.appliedDate || "";

    counts.total += 1;
    if (finalStatus === "applied") counts.applied += 1;
    else if (finalStatus === "draft_created") counts.drafts += 1;
    else if (finalStatus === "autofill_ready") counts.portalReady += 1;
    else if (finalStatus === "skipped") counts.skipped += 1;
    else counts.pending += 1;

    if (finalAppliedDate === today && (finalStatus === "applied" || finalStatus === "draft_created")) {
      counts.appliedToday += 1;
    }
  }

  let gmailDraftsRemoved = 0;
  try {
    const credSnap = await db.collection("emailCredentials").doc(uid).get();
    if (credSnap.exists) {
      const res = await deleteSpamGmailDrafts(credSnap.data(), spamDraftSubjects);
      gmailDraftsRemoved = res.removed || 0;
    }
  } catch {
    // Non-blocking if Gmail IMAP is temporarily unreachable
  }

  if (removedCount > 0 || gmailDraftsRemoved > 0 || logEvenIfZero) {
    await logActivity(
      uid,
      "spam_cleanup",
      `Cleaned queue: removed ${removedCount} spam/no-email item(s) (${removedNoEmail} had no recruiter email) & ${gmailDraftsRemoved} invalid Gmail draft(s). Remaining recruiter-email jobs: ${counts.applied} applied, ${counts.drafts} drafts, ${counts.pending} pending.`
    );
  }

  return { removedCount, removedNoEmail, fixedRecipients: 0, gmailDraftsRemoved, removedTitles, counts };
}

app.post("/api/jobs/cleanup-spam", requireAuth, async (req, res) => {
  try {
    const result = await cleanupSpamJobsForUser(req.user.uid, { logEvenIfZero: true });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Fresh Reset: Wipe ALL Old Jobs, Old Logs, Old Follow-Ups & ALL ApplyFlow Gmail Drafts, Set Limit=3, Seed 3 Clean Examples ---
app.post("/api/jobs/fresh-reset", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const seedExamples = req.body?.seedExamples !== false;

    // 1. Delete ALL existing job documents for this user
    const jobsSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    let jobsDeleted = 0;
    for (let i = 0; i < jobsSnap.docs.length; i += 400) {
      const batch = db.batch();
      const slice = jobsSnap.docs.slice(i, i + 400);
      slice.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      jobsDeleted += slice.length;
    }

    // 2. Delete ALL old noisy activity logs for a clean timeline
    const logsSnap = await db.collection("activityLogs").where("ownerId", "==", uid).get();
    for (let i = 0; i < logsSnap.docs.length; i += 400) {
      const batch = db.batch();
      logsSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // 2b. Delete ALL orphaned followUps schedules so old threads never fire after a reset
    const fuSnap = await db.collection("followUps").where("ownerId", "==", uid).get();
    for (let i = 0; i < fuSnap.docs.length; i += 400) {
      const batch = db.batch();
      fuSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // 3. Delete ALL ApplyFlow-created Gmail drafts ("Application for ...") if Gmail is connected
    let gmailDraftsDeleted = 0;
    try {
      const credSnap = await db.collection("emailCredentials").doc(uid).get();
      if (credSnap.exists) {
        const resGmail = await deleteAllApplyFlowGmailDrafts(credSnap.data());
        gmailDraftsDeleted = resGmail.removed || 0;
      }
    } catch {
      // Non-blocking if Gmail IMAP is temporarily unreachable
    }

    // 4. Lower dailyApplyLimit to 3 and keep safe draft mode
    await db.collection("automationSettings").doc(uid).set(
      {
        ownerId: uid,
        dailyApplyLimit: 3,
        applyMode: "draft",
        autoApplyEnabled: false,
        updatedAt: utcNow(),
      },
      { merge: true }
    );

    // 5. Seed 3 clean Semiconductor/Mechanical examples (Pending only — 0 Gmail drafts created)
    let examplesSeeded = 0;
    if (seedExamples) {
      const masterResume = await getUserResume(uid);
      for (const sample of SAMPLE_JOB_ALERTS.slice(0, 3)) {
        const tailored = parseAndTailorJob({
          rawJd: sample.body,
          emailSender: sample.sender,
          emailSubject: sample.subject,
          masterResume,
        });
        const now = utcNow();
        await db.collection("jobs").add({
          ownerId: uid,
          externalId: sample.externalId,
          source: "sample_example",
          rawJd: sample.body.slice(0, 19500),
          ...tailored,
          status: "pending_review",
          statusNote: `Clean example (${tailored.atsScoreBefore}% -> ${tailored.atsScoreAfter}% ATS) — inspect Tailored PDF & outreach message (no Gmail draft created).`,
          appliedDate: "",
          createdAt: now,
          updatedAt: now,
        });
        examplesSeeded += 1;
      }
    }

    await logActivity(
      uid,
      "fresh_reset",
      `Fresh reset complete: wiped ${jobsDeleted} old job(s) & ${gmailDraftsDeleted} ApplyFlow Gmail draft(s). Daily limit set to 3 with ${examplesSeeded} clean example(s) ready to review.`
    );

    return res.json({
      jobsDeleted,
      gmailDraftsDeleted,
      examplesSeeded,
      dailyApplyLimit: 3,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Sync Dedicated Inbox or Sample Semiconductor/Mechanical Job Alerts ---
app.post("/api/email/sync", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const useSample = req.query.sample === "true" || req.body?.sample === true;
    const masterResume = await getUserResume(uid);
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const maxImport = Math.max(1, Math.min(Number(cfg.dailyApplyLimit || 3), 25));

    let messages = [];
    let sourceLabel = "sample_example";
    let cred = null;

    if (useSample) {
      messages = SAMPLE_JOB_ALERTS.slice(0, 3);
    } else {
      const credSnap = await db.collection("emailCredentials").doc(uid).get();
      if (!credSnap.exists) {
        return res.status(400).json({
          error: "Connect your.email@gmail.com with a Gmail App Password in the Inbox tab first (or tap Fresh Reset).",
        });
      }
      cred = credSnap.data();
      messages = await fetchInboxJobEmails(cred, 20);
      sourceLabel = "imap_inbox";
    }

    const existingSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    const existingIds = new Set();
    existingSnap.forEach((doc) => {
      if (doc.data().externalId) existingIds.add(doc.data().externalId);
    });

    let skippedDuplicates = 0;
    let skippedNoEmail = 0;
    let blockedSpam = 0;
    let companyEmailsResolved = 0;
    let companyLookupsTried = 0;
    const candidates = [];

    for (const msg of messages) {
      if (existingIds.has(msg.externalId)) {
        skippedDuplicates += 1;
        continue;
      }
      const tailored = parseAndTailorJob({
        rawJd: msg.body,
        applyUrl: msg.applyUrl || "",
        emailSender: msg.sender,
        emailSubject: msg.subject,
        masterResume,
      });
      const check = evaluateJobRelevance(
        {
          sender: msg.sender,
          subject: msg.subject,
          title: tailored.title,
          company: tailored.company,
          applyEmail: tailored.applyEmail,
          rawJd: msg.body,
          source: sourceLabel,
        },
        ownEmail
      );
      if (!check.allowed || tailored.matchedSkills.length === 0) {
        blockedSpam += 1;
        continue;
      }
      let resolvedEmail = check.safeEmail;
      let emailOriginNote = "";
      // If email is missing or came from an aggregator bot (e.g. beBee/Indeed/LinkedIn), check the real company career email!
      if (!resolvedEmail && tailored.company && companyLookupsTried < 5) {
        companyLookupsTried += 1;
        const lookup = await findCompanyCareerEmail(tailored.company, {
          ownEmail,
          searchProvider: cred?.searchProvider || "serper",
          searchApiKey: cred?.searchApiKey || "",
        });
        if (lookup.found && lookup.email) {
          resolvedEmail = lookup.email;
          emailOriginNote = lookup.reason;
          companyEmailsResolved += 1;
        }
      }
      // STRICT RULE: Skip if neither a direct recruiter email nor a verified published company career email exists!
      if (!resolvedEmail) {
        skippedNoEmail += 1;
        continue;
      }
      candidates.push({ msg, tailored, email: resolvedEmail, emailOriginNote });
    }

    candidates.sort((a, b) => (b.tailored.atsScoreAfter || 0) - (a.tailored.atsScoreAfter || 0));

    let imported = 0;
    for (const { msg, tailored, email, emailOriginNote } of candidates.slice(0, maxImport)) {
      const now = utcNow();
      await db.collection("jobs").add({
        ownerId: uid,
        externalId: msg.externalId,
        source: sourceLabel,
        rawJd: msg.body.slice(0, 19500),
        ...tailored,
        applyEmail: email,
        status: "pending_review",
        statusNote: emailOriginNote
          ? `${emailOriginNote} — tailored (${tailored.atsScoreBefore}% -> ${tailored.atsScoreAfter}% ATS)`
          : `Recruiter email found (${email}) — tailored (${tailored.atsScoreBefore}% -> ${tailored.atsScoreAfter}% ATS)`,
        appliedDate: "",
        createdAt: now,
        updatedAt: now,
      });
      existingIds.add(msg.externalId);
      imported += 1;
    }

    await logActivity(
      uid,
      "inbox_sync",
      `Synced ${sourceLabel}: ${imported} recruiter-email job(s) tailored (${companyEmailsResolved} via verified company career lookup), ${skippedNoEmail} portal-only skipped, ${blockedSpam} spam/unrelated blocked.`
    );
    return res.json({
      imported,
      companyEmailsResolved,
      skippedDuplicates,
      skippedNoEmail,
      blockedSpam,
      limit: maxImport,
      source: sourceLabel,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Re-Tailor an Existing Job ---
app.post("/api/jobs/:id/tailor", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("jobs").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Job not found." });
    }
    const job = snap.data();
    const cfg = await getUserSettings(uid);
    const resumeProfile = ["design", "procurement"].includes(req.body?.resumeProfile) ? req.body.resumeProfile : "auto";
    const targetScore = Number(cfg.minMatchScore || RESUME_WORDED_MIN_SCORE);
    const [tailored, verified] = await Promise.all([
      runStrictTailorPipeline(uid, {
        rawJd: job.rawJd,
        title: job.title,
        company: job.company,
        location: job.location,
        applyEmail: job.applyEmail,
        applyUrl: job.applyUrl,
        resumeProfile,
        targetScore,
      }),
      verifyAndFixApplicationBundle(uid, {
        rawJd: job.rawJd,
        title: job.title,
        company: job.company,
        location: job.location,
        applyEmail: job.applyEmail,
        emailSubject: job.emailSubject,
        emailBody: job.emailBody,
      }),
    ]);
    const finalLock = enforceEmailResumeConsistency({
      rawJd: job.rawJd,
      title: verified.title || tailored.title,
      company: tailored.company,
      location: tailored.location,
      applyEmail: tailored.applyEmail,
      emailSubject: verified.emailSubject || tailored.emailSubject,
      emailBody: verified.emailBody || tailored.emailBody,
      tailoredResume: tailored.tailoredResume,
    });
    const profileLabel = resumeProfile === "procurement" ? "Procurement CV" : resumeProfile === "design" ? "Design CV" : "AI Auto CV";
    const isAiValidated = String(tailored.tailorEngine || "").includes("ai-validated");
    const updatedFields = {
      ...tailored,
      title: finalLock.title,
      emailSubject: finalLock.emailSubject,
      emailBody: finalLock.emailBody,
      changesSummary: [
        `✅ Pre-Draft Verification (${verified.verifiedBy}): ${verified.verificationNote}`,
        ...(tailored.changesSummary || []),
      ].slice(0, 28),
      tailorEngine: String(tailored.tailorEngine || "built-in-ats").slice(0, 64),
      status: job.status === "skipped" ? "pending_review" : job.status,
      statusNote: `${isAiValidated ? "✨ AI Validated & " : ""}Re-tailored with ${profileLabel} (${tailored.atsScoreBefore}% -> ${tailored.atsScoreAfter}% ATS)`,
      updatedAt: utcNow(),
    };
    await ref.update(updatedFields);
    await logActivity(uid, "job_tailored", `${isAiValidated ? "AI-validated & re-tailored" : "Re-tailored"} ${verified.title} @ ${tailored.company} (${profileLabel}, ${tailored.atsScoreAfter}% ATS).`);
    return res.json({ id: ref.id, ...job, ...updatedFields });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Download / Open Tailored PDF for a Job ---
app.get("/api/jobs/:id/pdf", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("jobs").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Job not found." });
    }
    const job = snap.data();
    const isProcTrack = isProcurementJd(job.title || "", job.rawJd || "");
    let resume = job.tailoredResume || (isProcTrack ? await getUserProcurementResume(uid) : await getUserResume(uid));
    const oldHeadline = String(resume?.contact?.headline || "");
    const oldSummary = String(resume?.summary || "");
    // Auto-heal legacy corrupted alerts OR cross-track drift (e.g. Engineering Design headline on a Supply Chain/Procurement JD)
    const hasCrossTrackDrift =
      isProcTrack && /Mechanical\s+R&D\s*&\s*Product\s+Development|Mechanical\s+Design\s*&\s*Development\s+Engineer/i.test(`${oldHeadline} ${oldSummary}`);
    if (/\bat\s+[A-Z]|more\s+#|\d+\s+more\b|targeting\s+/i.test(`${oldHeadline} ${oldSummary}`) || hasCrossTrackDrift) {
      const masterResume = await getUserResume(uid);
      const procurementResume = await getUserProcurementResume(uid);
      const cleaned = parseAndTailorJob({
        rawJd: job.rawJd,
        title: job.title,
        company: job.company,
        location: job.location,
        applyEmail: job.applyEmail,
        applyUrl: job.applyUrl,
        masterResume,
        procurementResume,
        resumeProfile: isProcTrack ? "procurement" : "auto",
      });
      resume = cleaned.tailoredResume;
      await ref.update({ ...cleaned, updatedAt: utcNow() });
    }
    const trackFallback = isProcTrack ? PROCUREMENT_MASTER_RESUME : DEFAULT_MASTER_RESUME;
    const pdfOpt = optimizeResumeForResumeWorded(resume, job.matchedSkills || [], job.matchedSkills || [], {
      verifiedMasterFallback: trackFallback,
    });
    const pdfBuf = await renderResumePdfBuffer(pdfOpt.optimizedResume, job.matchedSkills || []);
    const filename = "Candidate_Resume.pdf";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${req.query.download === "true" ? "attachment" : "inline"}; filename="${filename}"`);
    return res.send(pdfBuf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// --- Apply to a Single Job (Dry-Run / Gmail Draft / Live Send) ---
async function executeJobApply(uid, jobId, overrides = {}) {
  const ref = db.collection("jobs").doc(jobId);
  const [snap, cfg, credSnap] = await Promise.all([
    ref.get(),
    getUserSettings(uid),
    db.collection("emailCredentials").doc(uid).get(),
  ]);
  if (!snap.exists || snap.data().ownerId !== uid) {
    throw new Error("Job not found.");
  }
  const job = snap.data();
  const mode = overrides.mode || cfg.applyMode || "draft";
  const recipient = (overrides.applyEmail || job.applyEmail || "").trim();
  let subject = (overrides.emailSubject || job.emailSubject || `Application for ${job.title}`).trim();
  let body = (overrides.emailBody || job.emailBody || "").trim();
  const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
  const cred = credSnap.exists ? credSnap.data() : null;
  const geminiKey = (cred?.geminiApiKey || "") || process.env.GEMINI_API_KEY || "";

  if (!recipient) {
    throw new Error("No recruiter email address on this job. Add an Apply Email first.");
  }
  if ((mode === "draft" || mode === "send") && /\.example$/i.test(recipient)) {
    throw new Error("This is a sample preview email (.example). Use Safe Dry-Run to test it, or enter a real recruiter email.");
  }
  const isManualEmail = job.source === "manual" || Boolean(overrides.applyEmail);
  if (!isValidRecruiterEmail(recipient, ownEmail, { allowManual: isManualEmail })) {
    throw new Error(`Blocked invalid, noreply, promotional, or own email (${recipient}). Enter a real recruiter email first.`);
  }

  // DUPLICATE-RECRUITER GUARD: Prevent accidentally emailing the exact same recruiter twice within 14 days
  if ((mode === "send" || mode === "draft") && overrides.allowDuplicate !== true) {
    const recLower = recipient.toLowerCase();
    const dupSnap = await db.collection("jobs").where("ownerId", "==", uid).where("applyEmail", "==", recipient).get();
    const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
    for (const d of dupSnap.docs) {
      if (d.id === jobId) continue;
      const other = d.data();
      if (other.status !== "applied" && other.status !== "draft_created") continue;
      if (String(other.statusNote || "").toLowerCase().includes("dry-run")) continue;
      const otherMs = Date.parse(other.updatedAt || (other.appliedDate ? `${other.appliedDate}T00:00:00Z` : "")) || 0;
      if (otherMs >= cutoffMs && String(other.applyEmail || "").trim().toLowerCase() === recLower) {
        const verb = other.status === "applied" ? "emailed" : "drafted";
        throw new Error(
          `Duplicate Guard: You already ${verb} ${recipient} for "${other.title || "a role"}" on ${other.appliedDate || other.updatedAt?.slice(0, 10) || "recently"}. Open the job card if you still want to send again.`
        );
      }
    }
  }

  if (job.source !== "manual") {
    const relevanceCheck = evaluateJobRelevance(
      {
        title: job.title,
        company: job.company,
        applyEmail: recipient,
        rawJd: job.rawJd,
        source: job.source,
      },
      ownEmail
    );
    if (!relevanceCheck.allowed) {
      throw new Error(`Blocked non-engineering/spam item: ${relevanceCheck.reason}`);
    }
    if (!Array.isArray(job.matchedSkills) || job.matchedSkills.length === 0) {
      throw new Error("Blocked job with zero matched Mechanical / Semiconductor / Procurement skills.");
    }
  }

  // STRICT > 92 (>= 93) AI / RESUME WORDED ATS GATE WITH AUTOMATIC ITERATIVE SELF-CORRECTION:
  // Automatically re-iterates if score <= 92 (< minGate) OR if a Supply Chain/Procurement JD has Engineering Design drift!
  const minGate = Math.max(RESUME_WORDED_MIN_SCORE, Number(cfg.minMatchScore || 0));
  let activeJob = job;
  let currentAts = Number(activeJob.atsScoreAfter || 0);
  const isProcTrack = isProcurementJd(activeJob.title || "", activeJob.rawJd || "");
  const activeHeadline = String(activeJob.tailoredResume?.contact?.headline || "");
  const activeSummary = String(activeJob.tailoredResume?.summary || "");
  const hasTrackDrift =
    isProcTrack && /Mechanical\s+R&D\s*&\s*Product\s+Development|Mechanical\s+Design\s*&\s*Development\s+Engineer/i.test(`${activeHeadline} ${activeSummary}`);
  if (mode !== "dry_run" && (currentAts < minGate || hasTrackDrift)) {
    const retried = await runStrictTailorPipeline(uid, {
      rawJd: activeJob.rawJd || "",
      title: activeJob.title || "",
      company: activeJob.company || "",
      location: activeJob.location || "",
      applyEmail: recipient,
      applyUrl: activeJob.applyUrl || "",
      resumeProfile: isProcTrack ? "procurement" : "auto",
      targetScore: minGate,
    });
    if (retried.atsScoreAfter > currentAts || hasTrackDrift) {
      const isAiValidated = String(retried.tailorEngine || "").includes("ai-validated");
      const retryNote = `${isAiValidated ? "✨ AI " : ""}Auto-iterated & corrected track/ATS: ${currentAts}% -> ${retried.atsScoreAfter}% (Gate >= ${minGate}%)`;
      await ref.update({
        title: retried.title,
        emailSubject: retried.emailSubject,
        emailBody: retried.emailBody,
        matchedSkills: retried.matchedSkills,
        missingSkills: retried.missingSkills,
        atsScoreBefore: retried.atsScoreBefore,
        atsScoreAfter: retried.atsScoreAfter,
        tailoredResume: retried.tailoredResume,
        changesSummary: retried.changesSummary,
        tailorEngine: String(retried.tailorEngine || activeJob.tailorEngine || "built-in-ats").slice(0, 64),
        statusNote: retryNote,
        updatedAt: utcNow(),
      });
      await logActivity(uid, "ats_auto_iterate", `${retried.title} @ ${activeJob.company}: ${retryNote}`);
      activeJob = { ...activeJob, ...retried };
      currentAts = Number(retried.atsScoreAfter || 0);
      if (!overrides.emailSubject || /mechanical\s+(?:design\s+)?engineer/i.test(subject)) {
        subject = retried.emailSubject;
      }
      if (!overrides.emailBody || /mechanical\s+(?:design\s+)?engineer/i.test(body)) {
        body = retried.emailBody;
      }
    }
    if (currentAts < minGate) {
      if (overrides.overrideAtsGate === true) {
        await logActivity(
          uid,
          "ats_manual_override",
          `${activeJob.title} @ ${activeJob.company}: Manual review override approved by user at ${currentAts}% ATS (auto-apply gate remains >= ${minGate}%).`
        );
      } else {
        throw new Error(
          `Blocked by >= ${minGate}% AI/ATS Gate even after automatic re-iteration (Best truthful score: ${currentAts}%). Open the job card to inspect the AI JD-vs-Resume Audit, Re-Tailor, or tap "Approve & Apply Anyway".`
        );
      }
    }
  }

  const rawResume = activeJob.tailoredResume || (isProcTrack ? await getUserProcurementResume(uid) : await getUserResume(uid));
  const resume = optimizeResumeForResumeWorded(rawResume, activeJob.matchedSkills || [], activeJob.matchedSkills || [], {
    targetScore: minGate,
    verifiedMasterFallback: isProcTrack ? PROCUREMENT_MASTER_RESUME : DEFAULT_MASTER_RESUME,
  }).optimizedResume;

  // FINAL FAST PRE-DRAFT / PRE-SEND VERIFICATION IN PARALLEL WITH PDF RENDERING:
  // Ensures Email Subject, Email Body, Job Title, and attached Candidate_Resume.pdf are 100% aligned with the JD BEFORE touching Gmail!
  const [pdfBuf, verified] = await Promise.all([
    renderResumePdfBuffer(resume, activeJob.matchedSkills || []),
    verifyAndFixApplicationBundle(uid, {
      rawJd: activeJob.rawJd || "",
      title: activeJob.title || "",
      company: activeJob.company || "",
      location: activeJob.location || "",
      applyEmail: recipient,
      emailSubject: subject,
      emailBody: body,
      tailoredResume: resume,
      geminiKey,
      geminiModel: normalizeGeminiModel(cred?.geminiModel || DEFAULT_GEMINI_MODEL),
      screening: cred?.screeningAnswers || DEFAULT_SCREENING_ANSWERS,
      skipAiCall: overrides.skipDuplicateAiVerify === true,
    }),
  ]);

  const finalTitle = verified.title || activeJob.title;
  subject = verified.emailSubject;
  body = verified.emailBody;
  if (verified.fixed) {
    await logActivity(
      uid,
      "preflight_auto_fix",
      `Auto-fixed Subject/Body mismatch before ${mode} (${verified.verifiedBy}): ${verified.issues[0] || verified.verificationNote}`
    );
  }

  const pdfFilename = "Candidate_Resume.pdf";
  const today = utcToday();
  const updatedChanges = [
    `✅ Pre-Send Check (${verified.verifiedBy}): ${verified.verificationNote}`,
    ...(activeJob.changesSummary || []).filter((c) => !String(c).startsWith("✅ Pre-Send Check")),
  ].slice(0, 28);

  if (mode === "dry_run") {
    const note = `Safe dry-run simulated email to ${recipient} with ${pdfFilename}.`;
    await ref.update({
      title: finalTitle,
      applyEmail: recipient,
      emailSubject: subject,
      emailBody: body,
      changesSummary: updatedChanges,
      status: "applied",
      statusNote: note,
      appliedDate: today,
      updatedAt: utcNow(),
    });
    await logActivity(uid, "apply_dry_run", `${finalTitle} @ ${activeJob.company}: ${note}`);
    return { mode: "dry_run", recipient, pdfFilename, emailSubject: subject, verifiedBy: verified.verifiedBy };
  }

  if (!cred) {
    throw new Error("Connect your.email@gmail.com in the Inbox tab to create drafts or send live emails.");
  }

  if (mode === "draft") {
    await saveApplicationDraft(cred, { to: recipient, subject, body, pdfBuffer: pdfBuf, pdfFilename });
    const note = `Gmail draft saved in ${cred.emailAddress} for ${recipient} with ${pdfFilename} (${verified.verifiedBy}).`;
    await ref.update({
      title: finalTitle,
      applyEmail: recipient,
      emailSubject: subject,
      emailBody: body,
      changesSummary: updatedChanges,
      status: "draft_created",
      statusNote: note,
      appliedDate: today,
      updatedAt: utcNow(),
    });
    await logActivity(uid, "gmail_draft", `${finalTitle} @ ${activeJob.company}: ${note}`);
    return { mode: "draft", recipient, pdfFilename, emailSubject: subject, verifiedBy: verified.verifiedBy };
  }

  const sentInfo = await sendApplicationEmail(cred, { to: recipient, subject, body, pdfBuffer: pdfBuf, pdfFilename });
  const sentAtIso = utcNow();
  const followUpRecord = await scheduleFollowUpForSentJob(uid, {
    jobId,
    title: finalTitle,
    company: activeJob.company || "Target Company",
    rawJd: activeJob.rawJd || "",
    recipient,
    originalSubject: subject,
    originalBody: body,
    messageId: sentInfo?.messageId || "",
    sentAt: sentAtIso,
  });
  const fuNote = followUpRecord
    ? ` · Auto follow-up scheduled (Day ${followUpRecord.day1Delay} & Day ${followUpRecord.day2Delay})`
    : "";
  const note = `Sent from ${cred.emailAddress} to ${recipient} with ${pdfFilename} (${verified.verifiedBy})${fuNote}.`;
  await ref.update({
    title: finalTitle,
    applyEmail: recipient,
    emailSubject: subject,
    emailBody: body,
    changesSummary: updatedChanges,
    status: "applied",
    statusNote: note,
    appliedDate: today,
    updatedAt: sentAtIso,
  });
  await logActivity(uid, "gmail_sent", `${finalTitle} @ ${activeJob.company}: ${note}`);
  return {
    mode: "send",
    recipient,
    pdfFilename,
    emailSubject: subject,
    verifiedBy: verified.verifiedBy,
    followUpScheduled: Boolean(followUpRecord),
    nextFollowUpAt: followUpRecord?.nextFollowUpAt || "",
  };
}

app.post("/api/jobs/:id/apply", requireAuth, async (req, res) => {
  try {
    const result = await executeJobApply(req.user.uid, req.params.id, req.body || {});
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/jobs/:id/mark-applied", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("jobs").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Job not found." });
    }
    const job = snap.data();
    const note = "Submitted via company job portal with tailored PDF resume.";
    await ref.update({
      status: "applied",
      statusNote: note,
      appliedDate: utcToday(),
      updatedAt: utcNow(),
    });
    await logActivity(uid, "portal_applied", `${job.title} @ ${job.company}: ${note}`);
    return res.json({ status: "applied", appliedDate: utcToday() });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Run Continuous Daily Cycle (Clean No-Email/Spam + Scan Inbox Alerts & Internet for Recruiter-Email JDs ONLY + Draft/Apply up to Cap) ---
app.post("/api/worker/run-daily", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const dailyLimit = Math.max(1, Math.min(Number(cfg.dailyApplyLimit || 3), 200));
    const minScore = Number(cfg.minMatchScore || 0);
    const mode = req.body?.mode || cfg.applyMode || "draft";

    // Step 1: Purge ALL existing spam AND ALL portal-only/no-recruiter-email jobs & drafts first
    const cleanup = await cleanupSpamJobsForUser(uid);

    const [masterResume, procurementResume, credSnap] = await Promise.all([
      getUserResume(uid),
      getUserProcurementResume(uid),
      db.collection("emailCredentials").doc(uid).get(),
    ]);
    const cred = credSnap.exists ? credSnap.data() : {};
    const geminiKey = cred?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const geminiModel = normalizeGeminiModel(cred?.geminiModel || DEFAULT_GEMINI_MODEL);
    const screening = cred?.screeningAnswers || DEFAULT_SCREENING_ANSWERS;

    const existingSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    const existingIds = new Set();
    existingSnap.forEach((doc) => {
      if (doc.data().externalId) existingIds.add(doc.data().externalId);
    });

    // Step 2: Gather candidate JDs from ALL sources, keeping ONLY items with a REAL Recruiter Email ID + Matching JD!
    const candidates = [];
    let skippedNoEmail = 0;

    // Source A: Dedicated Gmail Inbox Alerts (last 150 emails)
    if (cred?.emailAddress && cred?.appPassword) {
      try {
        const msgs = await fetchInboxJobEmails(cred, 35);
        for (const msg of msgs) {
          if (existingIds.has(msg.externalId)) continue;
          const tailored = parseAndTailorJob({
            rawJd: msg.body,
            applyUrl: msg.applyUrl || "",
            emailSender: msg.sender,
            emailSubject: msg.subject,
            masterResume,
            procurementResume,
          });
          const check = evaluateJobRelevance(
            {
              sender: msg.sender,
              subject: msg.subject,
              title: tailored.title,
              company: tailored.company,
              applyEmail: tailored.applyEmail,
              rawJd: msg.body,
              source: "imap_inbox",
            },
            ownEmail
          );
          if (!check.allowed || tailored.matchedSkills.length === 0) continue;
          let resolvedEmail = check.safeEmail;
          if (!resolvedEmail && tailored.company) {
            const lookup = await findCompanyCareerEmail(tailored.company, {
              ownEmail,
              searchProvider: cred?.searchProvider || "serper",
              searchApiKey: cred?.searchApiKey || "",
            });
            if (lookup.found && lookup.email) resolvedEmail = lookup.email;
          }
          if (!resolvedEmail) {
            skippedNoEmail += 1;
            continue;
          }
          candidates.push({
            externalId: msg.externalId,
            source: "imap_inbox",
            rawJd: msg.body,
            tailored,
            email: resolvedEmail,
          });
        }
      } catch {
        // Non-blocking inbox check error
      }
    }

    // Source B: Public Internet LinkedIn #hiring / #creomodeller Search Plugin (if configured)
    if (cred?.searchApiKey) {
      try {
        const webRes = await searchLinkedInHiringPosts({
          provider: cred.searchProvider || "serper",
          apiKey: cred.searchApiKey,
          deepExtract: true,
        });
        const webItems = Array.isArray(webRes) ? webRes : webRes.items || [];
        for (const item of webItems) {
          if (existingIds.has(item.externalId)) continue;
          const tailored = parseAndTailorJob({
            rawJd: item.rawJd,
            title: item.title,
            company: item.company,
            location: item.location,
            applyEmail: item.applyEmail,
            applyUrl: item.applyUrl,
            masterResume,
          });
          const check = evaluateJobRelevance(
            {
              title: tailored.title,
              company: tailored.company,
              applyEmail: tailored.applyEmail,
              rawJd: item.rawJd,
              source: item.source,
            },
            ownEmail
          );
          if (!check.allowed || tailored.matchedSkills.length === 0) continue;
          let resolvedEmail = check.safeEmail;
          if (!resolvedEmail && tailored.company) {
            const lookup = await findCompanyCareerEmail(tailored.company, {
              ownEmail,
              searchProvider: cred?.searchProvider || "serper",
              searchApiKey: cred?.searchApiKey || "",
            });
            if (lookup.found && lookup.email) resolvedEmail = lookup.email;
          }
          if (!resolvedEmail) {
            skippedNoEmail += 1;
            continue;
          }
          candidates.push({
            externalId: item.externalId,
            source: item.source,
            rawJd: item.rawJd,
            tailored,
            email: resolvedEmail,
          });
        }
      } catch {
        // Non-blocking web scan fallback
      }
    }

    // Source C: 12 Public Semiconductor & Hardware ATS Boards — ONLY if the JD explicitly includes a real recruiter email!
    try {
      const radar = await scanPublicAtsBoards({ maxPerBoard: 2, maxTotal: 16 });
      for (const item of radar.jobs) {
        if (existingIds.has(item.externalId)) continue;
        const tailored = parseAndTailorJob({
          rawJd: item.rawJd,
          title: item.title,
          company: item.company,
          location: item.location,
          applyEmail: item.applyEmail,
          applyUrl: item.applyUrl,
          masterResume,
        });
        const check = evaluateJobRelevance(
          {
            title: tailored.title,
            company: tailored.company,
            applyEmail: tailored.applyEmail,
            rawJd: item.rawJd,
            source: "ats_radar",
          },
          ownEmail
        );
        if (!check.allowed || tailored.matchedSkills.length === 0) continue;
        if (!check.safeEmail) {
          skippedNoEmail += 1;
          continue;
        }
        candidates.push({
          externalId: item.externalId,
          source: "ats_radar",
          rawJd: item.rawJd,
          tailored,
          email: check.safeEmail,
        });
      }
    } catch {
      // Non-blocking ATS check fallback
    }

    candidates.sort((a, b) => (b.tailored.atsScoreAfter || 0) - (a.tailored.atsScoreAfter || 0));

    let imported = 0;
    for (const cand of candidates.slice(0, dailyLimit)) {
      let finalTailored = cand.tailored;
      let finalSubject = cand.tailored.emailSubject;
      let finalBody = cand.tailored.emailBody;
      let engineUsed = "built-in-ats";

      // If Gemini AI key is connected, let Gemini 4 refine role, HR name, small details, and humanized email!
      if (geminiKey) {
        try {
          const ai = await analyzeHiringPostWithGemini({
            apiKey: geminiKey,
            model: geminiModel,
            rawText: cand.rawJd,
            masterResume,
            procurementResume,
            screening,
            ownEmail,
          });
          if (ai.title && ai.emailBody) {
            finalTailored = parseAndTailorJob({
              rawJd: ai.cleanJdText || cand.rawJd,
              title: ai.title,
              company: ai.company,
              location: ai.location,
              hrName: ai.hrName,
              applyEmail: ai.applyEmail || cand.email,
              masterResume,
              procurementResume,
              resumeProfile: ai.resumeTrack || "auto",
            });
            finalSubject = ai.emailSubject || finalTailored.emailSubject;
            finalBody = ai.emailBody || finalTailored.emailBody;
            engineUsed = ai.engine;
          }
        } catch {
          // Keep clean built-in parsed draft
        }
      }

      const safeCheck = enforceEmailResumeConsistency({
        rawJd: cand.rawJd,
        title: finalTailored.title,
        company: finalTailored.company,
        location: finalTailored.location,
        applyEmail: cand.email,
        emailSubject: finalSubject,
        emailBody: finalBody,
        tailoredResume: finalTailored.tailoredResume,
        masterResume,
      });
      finalSubject = safeCheck.emailSubject;
      finalBody = safeCheck.emailBody;

      const now = utcNow();
      await db.collection("jobs").add({
        ownerId: uid,
        externalId: cand.externalId,
        source: cand.source,
        rawJd: cand.rawJd.slice(0, 19500),
        ...finalTailored,
        title: safeCheck.title || finalTailored.title,
        applyEmail: cand.email,
        emailSubject: finalSubject,
        emailBody: finalBody,
        tailorEngine: engineUsed,
        status: "pending_review",
        statusNote: `Recruiter email found (${cand.email}) — tailored (${finalTailored.atsScoreBefore}% -> ${finalTailored.atsScoreAfter}% ATS)`,
        appliedDate: "",
        createdAt: now,
        updatedAt: now,
      });
      existingIds.add(cand.externalId);
      imported += 1;
    }

    let appliedToday = await countAppliedToday(uid);
    const pendingSnap = await db
      .collection("jobs")
      .where("ownerId", "==", uid)
      .where("status", "==", "pending_review")
      .get();

    const pending = [];
    pendingSnap.forEach((doc) => pending.push({ id: doc.id, ...doc.data() }));
    pending.sort((a, b) => (b.atsScoreAfter || 0) - (a.atsScoreAfter || 0));

    let processed = 0;
    let failed = 0;
    for (const job of pending) {
      if (job.source === "sample_example" || job.source === "sample_inbox" || /\.example$/i.test(job.applyEmail || "")) {
        continue;
      }
      if ((job.atsScoreAfter || 0) < minScore) continue;
      if (job.applyEmail && isValidRecruiterEmail(job.applyEmail, ownEmail, { allowManual: job.source === "manual" })) {
        if (appliedToday >= dailyLimit) break;
        try {
          await executeJobApply(uid, job.id, { mode });
          processed += 1;
          appliedToday += 1;
        } catch (err) {
          failed += 1;
          await logActivity(uid, "daily_cycle_error", `${job.title} @ ${job.company}: ${err.message}`, "error");
        }
      }
    }

    // Step 4: Automatically check recruiter replies and send any due Day 3 / Day 7 threaded follow-ups!
    let followUpSummary = { checked: 0, repliesStopped: 0, sent: 0, failed: 0 };
    try {
      followUpSummary = await processDueFollowUpsForUser(uid);
    } catch {
      // Non-blocking if inbox temporarily unreachable
    }
    const fuCycleNote =
      followUpSummary.sent > 0 || followUpSummary.repliesStopped > 0
        ? `, ${followUpSummary.sent} auto follow-up(s) sent, ${followUpSummary.repliesStopped} stopped (recruiter replied)`
        : "";

    await logActivity(
      uid,
      "daily_cycle",
      `Daily cycle complete: ${cleanup.removedCount} spam/no-email removed, ${imported} recruiter-email job(s) found (${skippedNoEmail} website-only skipped), ${processed} drafted/sent (${mode})${fuCycleNote}. Today: ${appliedToday}/${dailyLimit}.`
    );

    return res.json({
      imported,
      processed,
      skippedNoEmail,
      failed,
      spamRemoved: cleanup.removedCount,
      gmailDraftsRemoved: cleanup.gmailDraftsRemoved,
      appliedToday,
      dailyLimit,
      mode,
      followUpSummary,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Discovery Hub Endpoints ---
app.get("/api/discover/meta", (_req, res) => {
  res.json({
    boards: VERIFIED_ATS_BOARDS,
    linkedinShortcuts: LINKEDIN_HASHTAG_SHORTCUTS,
    booleanJobSearches: BOOLEAN_JOB_SEARCHES,
    targetCompanies: TARGET_SEMICONDUCTOR_COMPANIES,
    googleAlertConfig: GOOGLE_ALERT_CONFIG,
    googleAlerts: GOOGLE_ALERT_TEMPLATES,
    linkedinHashtags: LINKEDIN_HASHTAGS_TO_FOLLOW,
    webSearchTracks: WEB_SEARCH_TRACKS,
  });
});

app.get("/api/discover/search-config", requireAuth, async (req, res) => {
  try {
    const snap = await db.collection("emailCredentials").doc(req.user.uid).get();
    const data = snap.exists ? snap.data() : {};
    return res.json({
      searchConfigured: Boolean(data?.searchApiKey),
      searchProvider: data?.searchProvider || "serper",
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/discover/search-config", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const { provider = "serper", apiKey = "" } = req.body || {};
    if (!["serper", "tavily", "brave", "serpapi", "jsearch"].includes(provider)) {
      return res.status(400).json({ error: "Choose serper, tavily, brave, serpapi, or jsearch." });
    }
    if (!apiKey.trim()) {
      return res.status(400).json({ error: "Enter a valid API key." });
    }
    await db.collection("emailCredentials").doc(uid).set(
      {
        ownerId: uid,
        searchProvider: provider,
        searchApiKey: apiKey.trim(),
        updatedAt: utcNow(),
      },
      { merge: true }
    );
    await logActivity(uid, "discovery_plugin", `Saved ${provider} search plugin key for automated public LinkedIn #hiring discovery.`);
    return res.json({ searchConfigured: true, searchProvider: provider });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/discover/ats-scan", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const masterResume = await getUserResume(uid);
    const radar = await scanPublicAtsBoards({ maxPerBoard: 2, maxTotal: 16 });

    const existingSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    const existingIds = new Set();
    existingSnap.forEach((doc) => existingIds.add(doc.data().externalId));

    let imported = 0;
    let skippedDuplicates = 0;
    let skippedNoEmail = 0;
    for (const item of radar.jobs) {
      if (existingIds.has(item.externalId)) {
        skippedDuplicates += 1;
        continue;
      }
      const tailored = parseAndTailorJob({
        rawJd: item.rawJd,
        title: item.title,
        company: item.company,
        location: item.location,
        applyEmail: item.applyEmail,
        applyUrl: item.applyUrl,
        masterResume,
      });
      const validEmail = isValidRecruiterEmail(tailored.applyEmail, ownEmail) ? tailored.applyEmail : "";
      // STRICT RULE: Never import website-only listings with no recruiter email!
      if (!validEmail) {
        skippedNoEmail += 1;
        continue;
      }
      const now = utcNow();
      await db.collection("jobs").add({
        ownerId: uid,
        externalId: item.externalId,
        source: "ats_radar",
        rawJd: item.rawJd.slice(0, 19500),
        ...tailored,
        applyEmail: validEmail,
        status: "pending_review",
        statusNote: `Live ATS Radar (${item.company}) with recruiter email (${validEmail})`,
        appliedDate: "",
        createdAt: now,
        updatedAt: now,
      });
      existingIds.add(item.externalId);
      imported += 1;
    }

    await logActivity(
      uid,
      "ats_radar_scan",
      `Scanned ${radar.boardsScanned} ATS boards: ${imported} job(s) with recruiter email found (${skippedNoEmail} website-only skipped).`
    );
    return res.json({
      boardsScanned: radar.boardsScanned,
      boardsWithMatches: radar.boardsWithMatches,
      imported,
      skippedDuplicates,
      skippedNoEmail,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/discover/web-scan", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const credSnap = await db.collection("emailCredentials").doc(req.user.uid).get();
    const cred = credSnap.exists ? credSnap.data() : {};
    if (!cred?.searchApiKey) {
      return res.status(400).json({
        error: "Save a free Serper.dev (2,500 free searches, no card) or Tavily key first.",
      });
    }

    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const dailyLimit = Math.max(1, Math.min(Number(cfg.dailyApplyLimit || 3), 200));
    const mode = cfg.applyMode || "draft";
    const masterResume = await getUserResume(uid);
    const geminiKey = String(cred?.geminiApiKey || "").trim();

    const scanResult = await searchLinkedInHiringPosts({
      provider: cred.searchProvider || "serper",
      apiKey: cred.searchApiKey,
      customQuery: req.body?.customQuery || "",
      track: req.body?.track || "all",
      deepExtract: true,
    });
    const items = Array.isArray(scanResult) ? scanResult : scanResult.items || [];
    const enrichedCount = Number(scanResult?.enrichedCount || 0);
    const queriesRun = Number(scanResult?.queriesRun || 1);

    const existingSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    const existingIds = new Set();
    existingSnap.forEach((doc) => existingIds.add(doc.data().externalId));

    let imported = 0;
    let autoApplied = 0;
    let skippedDuplicates = 0;
    let skippedNoEmail = 0;
    let blockedSpam = 0;
    let appliedToday = await countAppliedToday(uid);

    for (const item of items) {
      if (existingIds.has(item.externalId)) {
        skippedDuplicates += 1;
        continue;
      }
      let tailored = parseAndTailorJob({
        rawJd: item.rawJd,
        title: item.title,
        company: item.company,
        location: item.location,
        applyEmail: item.applyEmail,
        applyUrl: item.applyUrl,
        masterResume,
      });
      const check = evaluateJobRelevance(
        {
          title: tailored.title,
          company: tailored.company,
          applyEmail: tailored.applyEmail,
          rawJd: item.rawJd,
          source: item.source,
        },
        ownEmail
      );
      if (!check.allowed || tailored.matchedSkills.length === 0) {
        blockedSpam += 1;
        continue;
      }

      let validEmail = check.safeEmail;
      if (!validEmail && tailored.company) {
        const lookup = await findCompanyCareerEmail(tailored.company, {
          ownEmail,
          searchProvider: cred?.searchProvider || "serper",
          searchApiKey: cred?.searchApiKey || "",
        });
        if (lookup.found && lookup.email) validEmail = lookup.email;
      }
      // STRICT RULE: Skip any #hiring post that does NOT have a valid recruiter or verified company career email ID!
      if (!validEmail) {
        skippedNoEmail += 1;
        continue;
      }

      let finalSubject = tailored.emailSubject;
      let finalBody = tailored.emailBody;
      let engineUsed = "built-in-ats";

      // Refine HR name, Role, Company, and humanized email with Gemini 2.5 Flash if connected
      if (geminiKey) {
        try {
          const ai = await analyzeHiringPostWithGemini({
            apiKey: geminiKey,
            rawText: item.rawJd,
            masterResume,
            ownEmail,
          });
          if (ai.title && ai.emailBody) {
            tailored = parseAndTailorJob({
              rawJd: ai.cleanJdText || item.rawJd,
              title: ai.title,
              company: ai.company,
              location: ai.location,
              hrName: ai.hrName,
              applyEmail: ai.applyEmail || validEmail,
              applyUrl: item.applyUrl,
              masterResume,
            });
            finalSubject = ai.emailSubject || tailored.emailSubject;
            finalBody = ai.emailBody || tailored.emailBody;
            engineUsed = ai.engine;
          }
        } catch {
          // Keep clean built-in parsed draft
        }
      }

      const now = utcNow();
      const docRef = await db.collection("jobs").add({
        ownerId: uid,
        externalId: item.externalId,
        source: item.source,
        rawJd: item.rawJd.slice(0, 19500),
        ...tailored,
        applyEmail: validEmail,
        emailSubject: finalSubject,
        emailBody: finalBody,
        tailorEngine: engineUsed,
        status: "pending_review",
        statusNote: `Found via ${cred.searchProvider} #hiring scan (${validEmail})`,
        appliedDate: "",
        createdAt: now,
        updatedAt: now,
      });
      existingIds.add(item.externalId);
      imported += 1;

      if (!/\.example$/i.test(validEmail) && appliedToday < dailyLimit) {
        try {
          await executeJobApply(uid, docRef.id, { mode });
          autoApplied += 1;
          appliedToday += 1;
        } catch (applyErr) {
          await logActivity(uid, "hiring_apply_error", `${tailored.title}: ${applyErr.message}`, "error");
        }
      }
    }

    await logActivity(
      uid,
      "linkedin_hiring_scan",
      `Auto #hiring web scan (${cred.searchProvider}, ${queriesRun} track(s)): ${items.length} posts scanned, ${enrichedCount} deep-extracted, ${imported} recruiter-email match(es), ${autoApplied} drafted/sent (${mode}), ${skippedNoEmail} no-email skipped.`
    );
    return res.json({
      imported,
      autoApplied,
      skippedDuplicates,
      skippedNoEmail,
      blockedSpam,
      enrichedCount,
      queriesRun,
      mode,
      totalFound: items.length,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/company/find-email", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const company = String(req.body?.company || "").trim();
    if (!company) return res.status(400).json({ error: "Company name is required." });
    const cfg = await getUserSettings(uid);
    const ownEmail = cfg.targetEmail || DEFAULT_TARGET_EMAIL;
    const credSnap = await db.collection("emailCredentials").doc(uid).get();
    const cred = credSnap.exists ? credSnap.data() : {};
    const result = await findCompanyCareerEmail(company, {
      ownEmail,
      searchProvider: cred?.searchProvider || "serper",
      searchApiKey: cred?.searchApiKey || "",
    });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/jobs/:id/rw-score", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const score = Math.round(Number(req.body?.score));
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      return res.status(400).json({ error: "Enter a valid Resume Worded score between 0 and 100." });
    }
    const ref = db.collection("jobs").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Job not found." });
    }
    const cfg = await getUserSettings(uid);
    const minGate = Number(cfg.minMatchScore || RESUME_WORDED_MIN_SCORE);
    const passed = score >= minGate;
    const note = passed
      ? `Resume Worded Verified: ${score}/100 (PASS >= ${minGate}% — Ready to draft/send)`
      : `Resume Worded Verified: ${score}/100 (BLOCKED < ${minGate}% — Re-tailor before proceeding)`;

    await ref.update({
      atsScoreAfter: score,
      statusNote: note,
      updatedAt: utcNow(),
    });
    await logActivity(uid, "resume_worded_check", `${snap.data().title} @ ${snap.data().company}: ${note}`);
    return res.json({ score, minGate, passed, statusNote: note });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/resume/upgrade-template", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const existing = await getUserResume(uid);
    const upgraded = structuredClone(DEFAULT_MASTER_RESUME);
    // Preserve user's real contact details if already set
    if (existing?.contact?.full_name) upgraded.contact.full_name = existing.contact.full_name;
    if (existing?.contact?.email) upgraded.contact.email = existing.contact.email;
    if (existing?.contact?.phone) upgraded.contact.phone = existing.contact.phone;
    if (existing?.contact?.linkedin) upgraded.contact.linkedin = existing.contact.linkedin;
    if (existing?.contact?.location) upgraded.contact.location = existing.contact.location;
    upgraded.ownerId = uid;
    upgraded.updatedAt = utcNow();

    await db.collection("resumes").doc(uid).set(upgraded);

    // Re-tailor all pending_review / draft_created jobs so every PDF immediately gets the 90+ single-column ATS format
    const jobsSnap = await db.collection("jobs").where("ownerId", "==", uid).get();
    let retailored = 0;
    for (const d of jobsSnap.docs) {
      const job = d.data();
      if (job.status === "applied" || job.status === "skipped") continue;
      const tailored = parseAndTailorJob({
        rawJd: job.rawJd || "",
        title: job.title || "",
        company: job.company || "",
        location: job.location || "",
        applyEmail: job.applyEmail || "",
        applyUrl: job.applyUrl || "",
        masterResume: upgraded,
      });
      await d.ref.update({
        matchedSkills: tailored.matchedSkills,
        missingSkills: tailored.missingSkills,
        atsScoreBefore: tailored.atsScoreBefore,
        atsScoreAfter: tailored.atsScoreAfter,
        tailoredResume: tailored.tailoredResume,
        changesSummary: tailored.changesSummary,
        updatedAt: utcNow(),
      });
      retailored += 1;
    }

    await logActivity(uid, "resume_upgraded", `Upgraded Master Resume to single-column 90+ ATS format and re-tailored ${retailored} active job(s).`);
    return res.json({ upgraded: true, retailored });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.get("/api/resume/procurement", requireAuth, async (req, res) => {
  try {
    const resume = await getUserProcurementResume(req.user.uid);
    return res.json(resume);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/resume/procurement", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const incoming = req.body?.resume;
    if (!incoming || !incoming.contact || !incoming.summary) {
      return res.status(400).json({ error: "Invalid procurement master resume payload." });
    }
    const clean = {
      ...structuredClone(PROCUREMENT_MASTER_RESUME),
      ...incoming,
      contact: {
        ...PROCUREMENT_MASTER_RESUME.contact,
        ...(incoming.contact || {}),
      },
      updatedAt: utcNow(),
    };
    await db.collection("emailCredentials").doc(uid).set(
      { ownerId: uid, procurementResume: clean, updatedAt: utcNow() },
      { merge: true }
    );
    await logActivity(uid, "resume_updated", "Saved Technical Procurement Master Resume.");
    return res.json(clean);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// =============================================================================
// AUTOMATIC THREADED FOLLOW-UP ENGINE (Day 3 + Day 7, Auto-Stops on Reply)
// =============================================================================

async function getUserFollowUpConfig(uid) {
  const credRef = db.collection("emailCredentials").doc(uid);
  const snap = await credRef.get();
  const data = snap.exists ? snap.data() : {};
  const settings = normalizeFollowUpSettings(data?.followUpSettings || DEFAULT_FOLLOWUP_SETTINGS);
  let cronToken = String(data?.followUpCronToken || "").trim();
  if (!cronToken) {
    cronToken = crypto.randomBytes(20).toString("hex");
    await credRef.set({ ownerId: uid, followUpCronToken: cronToken, updatedAt: utcNow() }, { merge: true });
  }
  return { settings, cronToken, cred: snap.exists ? data : null };
}

async function scheduleFollowUpForSentJob(
  uid,
  { jobId, title, company, rawJd = "", recipient, originalSubject, originalBody = "", messageId = "", sentAt = "" }
) {
  if (!jobId || !recipient || /\.example$/i.test(recipient)) return null;
  const { settings } = await getUserFollowUpConfig(uid);
  if (!settings.followUpEnabled) return null;

  const sentIso = sentAt || utcNow();
  const nextAt = addDaysIso(sentIso, settings.followUpDay1);
  const refs = messageId && String(messageId).includes("@") ? [String(messageId).trim()] : [];
  const docId = `${uid}_${jobId}`;
  const now = utcNow();

  const record = {
    ownerId: uid,
    jobId,
    title: String(title || "Target Role").slice(0, 200),
    company: String(company || "Target Company").slice(0, 160),
    rawJd: String(rawJd || "").slice(0, 4000),
    recipient: String(recipient).trim(),
    originalSubject: String(originalSubject || `Application for ${title}`).slice(0, 240),
    originalBody: String(originalBody || "").slice(0, 4000),
    originalMessageId: refs[0] || "",
    lastMessageId: refs[0] || "",
    threadReferences: refs,
    sentAt: sentIso,
    step: 0,
    maxSteps: settings.followUpMaxSteps,
    day1Delay: settings.followUpDay1,
    day2Delay: settings.followUpDay2,
    mode: settings.followUpMode,
    status: "scheduled",
    nextFollowUpAt: nextAt,
    lastFollowUpAt: "",
    lastFollowUpSubject: "",
    lastFollowUpBody: "",
    repliedAt: "",
    replyFrom: "",
    statusNote: `Follow-up #1 scheduled in ${settings.followUpDay1} days (Day ${settings.followUpDay1}${settings.followUpMaxSteps > 1 ? ` & Day ${settings.followUpDay2}` : ""}; auto-stops if recruiter replies).`,
    createdAt: now,
    updatedAt: now,
  };

  await db.collection("followUps").doc(docId).set(record);
  await logActivity(
    uid,
    "followup_scheduled",
    `Auto follow-up scheduled for ${record.title} @ ${record.company} (${record.recipient}): Day ${settings.followUpDay1}${settings.followUpMaxSteps > 1 ? ` & Day ${settings.followUpDay2}` : ""} in same thread.`
  );
  return { id: docId, ...record };
}

/**
 * Automatically enrolls real recently sent emails (last 14 days, status === "applied", non-dry-run)
 * that were sent before follow-ups were enabled so they also get Day 3 / Day 7 follow-ups!
 */
const lastEnrollSweepByUid = new Map();

async function enrollRecentSentJobs(uid, { force = false } = {}) {
  const nowMs = Date.now();
  if (!force && nowMs - (lastEnrollSweepByUid.get(uid) || 0) < 2 * 60 * 1000) {
    return 0;
  }
  lastEnrollSweepByUid.set(uid, nowMs);
  const { settings } = await getUserFollowUpConfig(uid);
  if (!settings.followUpEnabled) return 0;

  const [jobsSnap, existingFuSnap] = await Promise.all([
    db.collection("jobs").where("ownerId", "==", uid).where("status", "==", "applied").get(),
    db.collection("followUps").where("ownerId", "==", uid).get(),
  ]);

  const existingJobIds = new Set();
  existingFuSnap.forEach((d) => {
    const jid = d.data()?.jobId;
    if (jid) existingJobIds.add(jid);
  });

  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
  let enrolled = 0;

  for (const docSnap of jobsSnap.docs) {
    if (existingJobIds.has(docSnap.id)) continue;
    const job = docSnap.data();
    const rec = String(job.applyEmail || "").trim();
    const note = String(job.statusNote || "").toLowerCase();
    if (!rec || /\.example$/i.test(rec)) continue;
    if (note.includes("dry-run") || note.includes("portal")) continue;

    const sentIso = job.updatedAt || (job.appliedDate ? `${job.appliedDate}T09:00:00.000Z` : utcNow());
    const sentMs = Date.parse(sentIso) || 0;
    if (sentMs < cutoffMs) continue;

    const docId = `${uid}_${docSnap.id}`;
    const nextAt = addDaysIso(sentIso, settings.followUpDay1);
    const now = utcNow();
    await db.collection("followUps").doc(docId).set({
      ownerId: uid,
      jobId: docSnap.id,
      title: String(job.title || "Target Role").slice(0, 200),
      company: String(job.company || "Target Company").slice(0, 160),
      rawJd: String(job.rawJd || "").slice(0, 4000),
      recipient: rec,
      originalSubject: String(job.emailSubject || `Application for ${job.title}`).slice(0, 240),
      originalBody: String(job.emailBody || "").slice(0, 4000),
      originalMessageId: "",
      lastMessageId: "",
      threadReferences: [],
      sentAt: sentIso,
      step: 0,
      maxSteps: settings.followUpMaxSteps,
      day1Delay: settings.followUpDay1,
      day2Delay: settings.followUpDay2,
      mode: settings.followUpMode,
      status: "scheduled",
      nextFollowUpAt: nextAt,
      lastFollowUpAt: "",
      lastFollowUpSubject: "",
      lastFollowUpBody: "",
      repliedAt: "",
      replyFrom: "",
      statusNote: `Auto-enrolled from sent applications: Follow-up #1 scheduled (Day ${settings.followUpDay1}${settings.followUpMaxSteps > 1 ? ` & Day ${settings.followUpDay2}` : ""}; auto-stops if recruiter replies).`,
      createdAt: now,
      updatedAt: now,
    });
    enrolled += 1;
  }
  return enrolled;
}

/**
 * Checks INBOX for recruiter replies, stops any replied/bounced threads,
 * and sends all due Day 3 / Day 7 threaded follow-ups LIVE (or as draft if configured).
 */
async function processDueFollowUpsForUser(uid, { forceSendId = "", onlyIfDue = false } = {}) {
  await enrollRecentSentJobs(uid, { force: !onlyIfDue });
  const [{ settings, cred }, masterResume, fuSnap] = await Promise.all([
    getUserFollowUpConfig(uid),
    getUserResume(uid),
    db.collection("followUps").where("ownerId", "==", uid).where("status", "==", "scheduled").get(),
  ]);

  if (!forceSendId && !settings.followUpEnabled) {
    return { checked: 0, repliesStopped: 0, sent: 0, drafts: 0, failed: 0, skipped: "disabled" };
  }
  if (!cred?.emailAddress || !cred?.appPassword) {
    return { checked: 0, repliesStopped: 0, sent: 0, drafts: 0, failed: 0, skipped: "inbox_not_connected" };
  }

  const scheduled = [];
  fuSnap.forEach((d) => scheduled.push({ id: d.id, ref: d.ref, ...d.data() }));
  if (scheduled.length === 0) {
    return { checked: 0, repliesStopped: 0, sent: 0, drafts: 0, failed: 0 };
  }

  const nowMs = Date.now();
  // Fast-path for background app-open checks: if ZERO follow-ups are actually due yet, skip Gmail IMAP completely (<40ms)!
  if (onlyIfDue && !forceSendId) {
    const anyDue = scheduled.some((fu) => (Date.parse(fu.nextFollowUpAt || "") || Number.MAX_SAFE_INTEGER) <= nowMs);
    if (!anyDue) {
      return { checked: scheduled.length, repliesStopped: 0, sent: 0, drafts: 0, failed: 0, skipped: "none_due_yet" };
    }
  }

  // Step 1: Single fast IMAP envelope check across all active scheduled follow-ups
  let replyMap = new Map();
  try {
    replyMap = await checkRecruiterReplies(cred, scheduled);
  } catch {
    if (!forceSendId) {
      throw new Error("Could not verify Gmail inbox replies before auto follow-up — will retry automatically.");
    }
  }

  let repliesStopped = 0;
  let sent = 0;
  let drafts = 0;
  let failed = 0;

  for (const fu of scheduled) {
    const replyHit = replyMap.get(fu.id);
    if (replyHit && replyHit.replied) {
      const stopStatus = replyHit.isBounce ? "bounced" : "replied";
      const stopNote = replyHit.isBounce
        ? `Delivery bounce detected (${replyHit.subject || "undeliverable"}) — automatic follow-ups stopped.`
        : `Recruiter replied (${replyHit.from}) — automatic follow-ups stopped!`;
      await fu.ref.update({
        status: stopStatus,
        repliedAt: replyHit.repliedAt || utcNow(),
        replyFrom: replyHit.from || "",
        nextFollowUpAt: "",
        statusNote: stopNote,
        updatedAt: utcNow(),
      });
      await logActivity(uid, "followup_stopped_reply", `${fu.title} @ ${fu.company}: ${stopNote}`);
      repliesStopped += 1;
      continue;
    }

    const isForced = Boolean(forceSendId && fu.id === forceSendId);
    const dueMs = Date.parse(fu.nextFollowUpAt || "") || Number.MAX_SAFE_INTEGER;
    if (!isForced && dueMs > nowMs) continue;
    if (forceSendId && !isForced) continue;

    const nextStep = Number(fu.step || 0) + 1;
    const maxSteps = Number(fu.maxSteps || settings.followUpMaxSteps || 2);
    if (nextStep > maxSteps) {
      await fu.ref.update({
        status: "completed",
        nextFollowUpAt: "",
        updatedAt: utcNow(),
      });
      continue;
    }

    const activeMode = fu.mode || settings.followUpMode || "send";
    const fuGeminiKey = cred?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const fuGeminiModel = normalizeGeminiModel(cred?.geminiModel || DEFAULT_GEMINI_MODEL);
    let composed = composeFollowUpMessage({
      stepNumber: nextStep,
      title: fu.title,
      company: fu.company,
      rawJd: fu.rawJd,
      originalSubject: fu.originalSubject,
      originalBody: fu.originalBody,
      masterResume,
    });
    if (fu.customBody && String(fu.customBody).trim().length >= 25) {
      composed = {
        subject: String(fu.customSubject || composed.subject).trim(),
        body: String(fu.customBody).trim(),
        engine: "user-edited",
      };
    } else if (fuGeminiKey) {
      try {
        const aiFu = await composeHumanizedFollowUpWithGemini({
          apiKey: fuGeminiKey,
          model: fuGeminiModel,
          stepNumber: nextStep,
          title: fu.title,
          company: fu.company,
          rawJd: fu.rawJd,
          originalSubject: fu.originalSubject,
          originalBody: fu.originalBody,
          masterResume,
        });
        if (aiFu?.body) composed = aiFu;
      } catch {
        // Keep clean role-accurate deterministic follow-up on transient AI error
      }
    }

    try {
      let newMsgId = "";
      if (activeMode === "draft") {
        await saveFollowUpDraft(cred, {
          to: fu.recipient,
          subject: composed.subject,
          body: composed.body,
          inReplyTo: fu.lastMessageId || fu.originalMessageId || "",
          references: fu.threadReferences || [],
        });
        drafts += 1;
      } else {
        const resSend = await sendFollowUpEmail(cred, {
          to: fu.recipient,
          subject: composed.subject,
          body: composed.body,
          inReplyTo: fu.lastMessageId || fu.originalMessageId || "",
          references: fu.threadReferences || [],
        });
        newMsgId = resSend?.messageId || "";
        sent += 1;
      }

      const nowIso = utcNow();
      const updatedRefs = [...(fu.threadReferences || [])];
      if (newMsgId && !updatedRefs.includes(newMsgId)) updatedRefs.push(newMsgId);

      const hasMoreSteps = nextStep < maxSteps;
      const day2Delay = Number(fu.day2Delay || settings.followUpDay2 || 7);
      const day1Delay = Number(fu.day1Delay || settings.followUpDay1 || 3);
      let nextDueIso = "";
      if (hasMoreSteps) {
        const targetFromSent = Date.parse(addDaysIso(fu.sentAt || nowIso, day2Delay));
        const minGapFromNow = Date.parse(addDaysIso(nowIso, Math.max(2, day2Delay - day1Delay)));
        nextDueIso = new Date(Math.max(targetFromSent, minGapFromNow)).toISOString();
      }

      const verb = activeMode === "draft" ? "drafted" : "sent live";
      const statusNote = hasMoreSteps
        ? `Follow-up #${nextStep} ${verb} in same thread · Follow-up #${nextStep + 1} scheduled for ${nextDueIso.slice(0, 10)}.`
        : `Follow-up #${nextStep} (final) ${verb} in same thread — sequence complete.`;

      await fu.ref.update({
        step: nextStep,
        lastMessageId: newMsgId || fu.lastMessageId || "",
        threadReferences: updatedRefs,
        lastFollowUpAt: nowIso,
        lastFollowUpSubject: composed.subject,
        lastFollowUpBody: composed.body,
        customSubject: "",
        customBody: "",
        status: hasMoreSteps ? "scheduled" : "completed",
        nextFollowUpAt: nextDueIso,
        statusNote,
        updatedAt: nowIso,
      });

      await logActivity(
        uid,
        "followup_sent",
        `Follow-up #${nextStep} ${verb} to ${fu.recipient} (${fu.title} @ ${fu.company}) in same email thread.`
      );
    } catch (sendErr) {
      failed += 1;
      await logActivity(uid, "followup_error", `Follow-up failed for ${fu.title} @ ${fu.company}: ${sendErr.message}`, "error");
    }
  }

  return { checked: scheduled.length, repliesStopped, sent, drafts, failed };
}

app.get("/api/followups", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    await enrollRecentSentJobs(uid, { force: req.query?.sync === "true" });
    const [{ settings, cronToken }, snap] = await Promise.all([
      getUserFollowUpConfig(uid),
      db.collection("followUps").where("ownerId", "==", uid).get(),
    ]);

    const followUps = [];
    snap.forEach((d) => followUps.push({ id: d.id, ...d.data() }));
    const order = { scheduled: 0, replied: 1, completed: 2, cancelled: 3, bounced: 4 };
    followUps.sort((a, b) => {
      const oa = order[a.status] ?? 9;
      const ob = order[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });

    const stats = {
      scheduled: followUps.filter((f) => f.status === "scheduled").length,
      sentTotal: followUps.reduce((acc, f) => acc + Number(f.step || 0), 0),
      replied: followUps.filter((f) => f.status === "replied").length,
      completed: followUps.filter((f) => f.status === "completed").length,
    };

    const host = req.get("host") || "your-applyflow-app.run.app";
    const proto = req.get("x-forwarded-proto") || req.protocol || "https";
    const cronUrl = `${proto}://${host}/api/cron/process-followups?token=${cronToken}`;

    return res.json({ settings, followUps: followUps.slice(0, 60), stats, cronUrl });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/followups/settings", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const clean = normalizeFollowUpSettings(req.body || {});
    await db.collection("emailCredentials").doc(uid).set(
      { ownerId: uid, followUpSettings: clean, updatedAt: utcNow() },
      { merge: true }
    );
    // Update pending scheduled follow-ups to honor updated mode & step count
    const snap = await db.collection("followUps").where("ownerId", "==", uid).where("status", "==", "scheduled").get();
    for (const d of snap.docs) {
      const fu = d.data();
      const targetDays = Number(fu.step || 0) === 0 ? clean.followUpDay1 : clean.followUpDay2;
      await d.ref.update({
        day1Delay: clean.followUpDay1,
        day2Delay: clean.followUpDay2,
        maxSteps: clean.followUpMaxSteps,
        mode: clean.followUpMode,
        nextFollowUpAt: addDaysIso(fu.sentAt || utcNow(), targetDays),
        updatedAt: utcNow(),
      });
    }
    await logActivity(
      uid,
      "followup_settings",
      `Auto follow-up ${clean.followUpEnabled ? "enabled" : "paused"}: Day ${clean.followUpDay1}${clean.followUpMaxSteps > 1 ? ` & Day ${clean.followUpDay2}` : ""} (${clean.followUpMode === "draft" ? "Gmail Draft" : "Live Threaded Reply"}).`
    );
    return res.json({ settings: clean });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/followups/process", requireAuth, async (req, res) => {
  try {
    const onlyIfDue = req.body?.background === true;
    const result = await processDueFollowUpsForUser(req.user.uid, { onlyIfDue });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/followups/:id/send-now", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("followUps").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Follow-up record not found." });
    }
    const result = await processDueFollowUpsForUser(uid, { forceSendId: req.params.id });
    if (result.repliesStopped > 0) {
      return res.json({ ...result, message: "Recruiter already replied in your Gmail inbox — follow-up skipped automatically!" });
    }
    return res.json({ ...result, message: result.sent > 0 ? "Threaded follow-up sent live!" : result.drafts > 0 ? "Threaded follow-up saved to Gmail Drafts!" : "No follow-up sent." });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/followups/:id/cancel", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("followUps").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Follow-up record not found." });
    }
    await ref.update({
      status: "cancelled",
      nextFollowUpAt: "",
      statusNote: "Cancelled by user.",
      updatedAt: utcNow(),
    });
    return res.json({ status: "cancelled" });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/followups/:id/resume", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("followUps").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Follow-up record not found." });
    }
    const fu = snap.data();
    const { settings } = await getUserFollowUpConfig(uid);
    const delayDays = Number(fu.step || 0) === 0 ? settings.followUpDay1 : settings.followUpDay2;
    const nextAt = addDaysIso(utcNow(), Math.max(1, delayDays));
    await ref.update({
      status: "scheduled",
      nextFollowUpAt: nextAt,
      statusNote: `Resumed: next threaded follow-up scheduled for ${nextAt.slice(0, 10)}.`,
      updatedAt: utcNow(),
    });
    return res.json({ status: "scheduled", nextFollowUpAt: nextAt });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Preview / Edit Scheduled Follow-Up Message Before It Sends ---
app.get("/api/followups/:id/preview", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("followUps").doc(req.params.id);
    const [snap, masterResume, credSnap] = await Promise.all([
      ref.get(),
      getUserResume(uid),
      db.collection("emailCredentials").doc(uid).get(),
    ]);
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Follow-up record not found." });
    }
    const fu = snap.data();
    const nextStep = Number(fu.step || 0) + 1;
    if (fu.customBody && String(fu.customBody).trim().length >= 25) {
      return res.json({
        stepNumber: nextStep,
        subject: String(fu.customSubject || `Re: ${fu.originalSubject}`).trim(),
        body: String(fu.customBody).trim(),
        source: "user-edited",
      });
    }
    const cred = credSnap.exists ? credSnap.data() : {};
    const geminiKey = cred?.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const geminiModel = normalizeGeminiModel(cred?.geminiModel || DEFAULT_GEMINI_MODEL);
    let composed = composeFollowUpMessage({
      stepNumber: nextStep,
      title: fu.title,
      company: fu.company,
      rawJd: fu.rawJd,
      originalSubject: fu.originalSubject,
      originalBody: fu.originalBody,
      masterResume,
    });
    let source = "built-in-human";
    if (geminiKey) {
      try {
        const aiFu = await composeHumanizedFollowUpWithGemini({
          apiKey: geminiKey,
          model: geminiModel,
          stepNumber: nextStep,
          title: fu.title,
          company: fu.company,
          rawJd: fu.rawJd,
          originalSubject: fu.originalSubject,
          originalBody: fu.originalBody,
          masterResume,
        });
        if (aiFu?.body) {
          composed = aiFu;
          source = aiFu.engine || geminiModel;
        }
      } catch {
        // fallback cleanly
      }
    }
    return res.json({
      stepNumber: nextStep,
      subject: composed.subject,
      body: composed.body,
      source,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post("/api/followups/:id/edit", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const ref = db.collection("followUps").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== uid) {
      return res.status(404).json({ error: "Follow-up record not found." });
    }
    const customSubject = String(req.body?.subject || "").trim().slice(0, 240);
    const customBody = String(req.body?.body || "").trim().slice(0, 4000);
    if (customBody.length < 25) {
      return res.status(400).json({ error: "Follow-up message is too short." });
    }
    await ref.update({
      customSubject,
      customBody,
      statusNote: "Custom follow-up message saved — will be sent automatically on schedule (or when you tap Send Now).",
      updatedAt: utcNow(),
    });
    return res.json({ saved: true, subject: customSubject, body: customBody });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Live Recruiter Replies Inbox Feed (for 1-Tap AI Humanized Replying) ---
app.get("/api/inbox/replies", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [credSnap, jobsSnap, fuSnap] = await Promise.all([
      db.collection("emailCredentials").doc(uid).get(),
      db.collection("jobs").where("ownerId", "==", uid).where("status", "==", "applied").get(),
      db.collection("followUps").where("ownerId", "==", uid).get(),
    ]);
    const cred = credSnap.exists ? credSnap.data() : null;
    if (!cred?.emailAddress || !cred?.appPassword) {
      return res.json({ connected: false, replies: [] });
    }
    const sentRecords = [];
    fuSnap.forEach((d) => sentRecords.push({ id: d.id, ...d.data() }));
    jobsSnap.forEach((d) => {
      const j = d.data();
      if (j.applyEmail && !/\.example$/i.test(j.applyEmail)) {
        sentRecords.push({ id: d.id, jobId: d.id, ...j });
      }
    });
    const replies = await fetchRecruiterReplies(cred, sentRecords, 12);
    return res.json({ connected: true, replies });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// --- Application Performance & Reply Rate Analytics ---
app.get("/api/analytics", requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [jobsSnap, fuSnap] = await Promise.all([
      db.collection("jobs").where("ownerId", "==", uid).get(),
      db.collection("followUps").where("ownerId", "==", uid).get(),
    ]);

    const fuByJobId = new Map();
    let followUpsSent = 0;
    let scheduledFollowUps = 0;
    let repliedTotal = 0;
    const stageReplies = { initial: 0, day3: 0, day7: 0 };

    fuSnap.forEach((d) => {
      const f = d.data();
      if (f.jobId) fuByJobId.set(f.jobId, f);
      followUpsSent += Number(f.step || 0);
      if (f.status === "scheduled") scheduledFollowUps += 1;
      if (f.status === "replied") {
        repliedTotal += 1;
        const s = Number(f.step || 0);
        if (s <= 0) stageReplies.initial += 1;
        else if (s === 1) stageReplies.day3 += 1;
        else stageReplies.day7 += 1;
      }
    });

    const tracks = {
      design: { label: "Engineering Design & Semi", applied: 0, drafts: 0, replied: 0 },
      supply_chain: { label: "Supply Chain & Procurement", applied: 0, drafts: 0, replied: 0 },
      operations: { label: "Operations & Custom", applied: 0, drafts: 0, replied: 0 },
    };

    let appliedTotal = 0;
    let draftsTotal = 0;
    let atsSum = 0;
    let atsCount = 0;

    jobsSnap.forEach((d) => {
      const j = d.data();
      if (j.source === "sample_example" || j.source === "sample_inbox" || /\.example$/i.test(j.applyEmail || "")) {
        return;
      }
      const tr = classifyJdTrack(j.title || "", j.rawJd || "");
      const bucketKey = tr.isOperationsSubtrack
        ? "operations"
        : tr.track === "procurement"
        ? "supply_chain"
        : "design";

      if (j.status === "applied") {
        appliedTotal += 1;
        tracks[bucketKey].applied += 1;
      } else if (j.status === "draft_created") {
        draftsTotal += 1;
        tracks[bucketKey].drafts += 1;
      }
      if (Number(j.atsScoreAfter) > 0) {
        atsSum += Number(j.atsScoreAfter);
        atsCount += 1;
      }
      const fu = fuByJobId.get(d.id);
      if (fu && fu.status === "replied") {
        tracks[bucketKey].replied += 1;
      }
    });

    const trackList = Object.entries(tracks).map(([key, t]) => ({
      key,
      label: t.label,
      applied: t.applied,
      drafts: t.drafts,
      replied: t.replied,
      replyRatePct: t.applied > 0 ? Math.round((t.replied / t.applied) * 100) : 0,
    }));

    return res.json({
      overall: {
        applied: appliedTotal,
        drafts: draftsTotal,
        replied: repliedTotal,
        replyRatePct: appliedTotal > 0 ? Math.round((repliedTotal / appliedTotal) * 100) : 0,
        avgAtsScore: atsCount > 0 ? Math.round(atsSum / atsCount) : 0,
        followUpsSent,
        scheduledFollowUps,
      },
      tracks: trackList,
      stageReplies,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Secured token-authenticated webhook so an external free scheduler (or GitHub Actions) can fire due follow-ups 24/7
async function handleCronFollowUps(req, res) {
  try {
    const token = String(req.query?.token || req.headers["x-cron-token"] || "").trim();
    if (!token || token.length < 24) {
      return res.status(401).json({ error: "Missing or invalid follow-up cron token." });
    }
    const snap = await db.collection("emailCredentials").where("followUpCronToken", "==", token).limit(1).get();
    if (snap.empty) {
      return res.status(403).json({ error: "Unknown follow-up cron token." });
    }
    const uid = snap.docs[0].id;
    const result = await processDueFollowUpsForUser(uid);
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
app.post("/api/cron/process-followups", handleCronFollowUps);
app.get("/api/cron/process-followups", handleCronFollowUps);

// System-level 24/7 cron endpoint (used by private GitHub Actions twice daily) sweeping all connected users
async function handleSystemCronAll(req, res) {
  try {
    const token = String(req.headers["x-cron-token"] || req.query?.token || "").trim();
    if (!token || token.length < 24) {
      return res.status(401).json({ error: "Missing system cron token." });
    }
    const sysDoc = await db.collection("emailCredentials").doc("_system_cron").get();
    const expected = String((sysDoc.exists ? sysDoc.data()?.systemCronToken : "") || process.env.APPLYFLOW_CRON_TOKEN || "").trim();
    if (!expected || token !== expected) {
      return res.status(403).json({ error: "Invalid system cron token." });
    }
    const credSnap = await db.collection("emailCredentials").get();
    let usersChecked = 0;
    let totalSent = 0;
    let totalReplies = 0;
    for (const d of credSnap.docs) {
      if (d.id === "_system_cron") continue;
      const data = d.data();
      if (data?.emailAddress && data?.appPassword && data?.followUpSettings?.followUpEnabled !== false) {
        usersChecked += 1;
        const r = await processDueFollowUpsForUser(d.id).catch(() => ({ sent: 0, repliesStopped: 0 }));
        totalSent += Number(r?.sent || 0);
        totalReplies += Number(r?.repliesStopped || 0);
      }
    }
    return res.json({ ok: true, usersChecked, totalSent, totalReplies, time: utcNow() });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
app.post("/api/cron/process-all", handleSystemCronAll);
app.get("/api/cron/process-all", handleSystemCronAll);

// Lightweight in-process sweep every 4 hours while the Cloud Run instance stays warm
const FOLLOWUP_SWEEP_MS = 4 * 60 * 60 * 1000;
const followUpTimer = setInterval(async () => {
  try {
    const credSnap = await db.collection("emailCredentials").get();
    for (const d of credSnap.docs) {
      const data = d.data();
      if (data?.emailAddress && data?.appPassword && data?.followUpSettings?.followUpEnabled !== false) {
        await processDueFollowUpsForUser(d.id).catch(() => {});
      }
    }
  } catch {
    // Non-blocking background sweep
  }
}, FOLLOWUP_SWEEP_MS);
followUpTimer.unref();

// --- Serve Built Mobile PWA & Direct Android APK Download ---
const distDir = path.join(__dirname, "dist");
if (fs.existsSync(distDir)) {
  app.get("/download/ApplyFlow-Mobile.apk", (_req, res) => {
    const apkPath = path.join(distDir, "download", "ApplyFlow-Mobile.apk");
    if (!fs.existsSync(apkPath)) {
      return res.status(404).json({ error: "APK not found." });
    }
    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    res.setHeader("Content-Disposition", 'attachment; filename="ApplyFlow-Mobile.apk"');
    return res.sendFile(apkPath);
  });
  app.use(express.static(distDir));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";
app.listen(PORT, HOST, () => {
  console.log(`ApplyFlow Mobile listening on http://localhost:${PORT}`);
});
