/**
 * Automatic Threaded Follow-Up Engine for ApplyFlow Mobile.
 * - Schedules Day 3 (Follow-up #1) and Day 7 (Follow-up #2) after every sent application email.
 * - Generates polite, humanized, role-accurate threaded replies matching the candidate's tone.
 * - Automatically stops the sequence if the recruiter replies or a bounce is detected.
 */

import { classifyJdTrack } from "./defaultResume.js";

export const DEFAULT_FOLLOWUP_SETTINGS = {
  followUpEnabled: true,
  followUpDay1: 3,
  followUpDay2: 7,
  followUpMaxSteps: 2,
  followUpMode: "send", // "send" (live threaded reply) | "draft"
};

export function normalizeFollowUpSettings(raw = {}) {
  const day1 = Math.max(1, Math.min(30, Math.round(Number(raw.followUpDay1 ?? DEFAULT_FOLLOWUP_SETTINGS.followUpDay1) || 3)));
  const rawDay2 = Math.max(day1 + 1, Math.min(60, Math.round(Number(raw.followUpDay2 ?? DEFAULT_FOLLOWUP_SETTINGS.followUpDay2) || 7)));
  const maxSteps = Math.max(1, Math.min(2, Math.round(Number(raw.followUpMaxSteps ?? DEFAULT_FOLLOWUP_SETTINGS.followUpMaxSteps) || 2)));
  const mode = raw.followUpMode === "draft" ? "draft" : "send";
  return {
    followUpEnabled: raw.followUpEnabled !== false,
    followUpDay1: day1,
    followUpDay2: rawDay2,
    followUpMaxSteps: maxSteps,
    followUpMode: mode,
  };
}

export function addDaysIso(baseIso, days) {
  const baseMs = baseIso ? Date.parse(baseIso) : Date.now();
  const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(safeBase + Number(days) * 24 * 60 * 60 * 1000).toISOString();
}

export function extractGreetingNameFromBody(emailBody = "") {
  const m = String(emailBody || "").match(/^\s*(?:Hello|Hi|Dear)\s+([A-Z][a-z]{1,22})[,!]/m);
  if (!m) return "";
  const name = m[1].trim();
  if (/^(?:Team|Sir|Madam|Hiring|Recruiter|HR|All|There)$/i.test(name)) return "";
  return name;
}

export function buildFollowUpSubject(originalSubject = "", title = "", candidateName = "Your Name") {
  const cleanOrig = String(originalSubject || "").trim();
  if (!cleanOrig) {
    return `Re: Application for ${title || "Open Position"} – ${candidateName}`;
  }
  return /^re:\s*/i.test(cleanOrig) ? cleanOrig : `Re: ${cleanOrig}`;
}

export function composeFollowUpMessage({
  stepNumber = 1, // 1 = Day 3 check-in, 2 = Day 7 final check-in
  title = "",
  company = "",
  rawJd = "",
  originalSubject = "",
  originalBody = "",
  masterResume = null,
}) {
  const candidateName = masterResume?.contact?.full_name || "Your Name";
  const candidatePhone = masterResume?.contact?.phone || "+91 9000000000";
  const candidateEmail = masterResume?.contact?.email || "your.email@gmail.com";
  const currentRole = masterResume?.experience?.[0]?.role || "Mechanical Engineer II";

  const cleanTitle = String(title || "this position").trim();
  const cleanCompany =
    company && !/^target company$/i.test(String(company).trim()) ? String(company).trim() : "";
  const companyPhrase = cleanCompany ? ` at ${cleanCompany}` : "";

  const hrFirstName = extractGreetingNameFromBody(originalBody);
  const greeting = hrFirstName ? `Hello ${hrFirstName},` : "Hello Team,";

  const track = classifyJdTrack(cleanTitle, rawJd);
  const teamLabel = track.isOperationsSubtrack
    ? "operations team"
    : track.isSupplyChainSubtrack
    ? "supply chain team"
    : track.track === "procurement"
    ? "procurement and supply chain team"
    : "engineering team";

  const subject = buildFollowUpSubject(originalSubject, cleanTitle, candidateName);
  const contactLine = [candidatePhone, candidateEmail].filter(Boolean).join(" | ");

  const body =
    stepNumber <= 1
      ? [
          greeting,
          "",
          `I hope you are doing well. I am writing to kindly follow up on my application for the ${cleanTitle} position${companyPhrase} that I shared a few days ago.`,
          "",
          `I remain very interested in this opportunity and would be glad to share any additional details or discuss how my 3.8 years of experience can contribute to your ${teamLabel}.`,
          "",
          "Thank you for your time and consideration.",
          "",
          "Regards,",
          "",
          candidateName,
          currentRole,
          contactLine,
        ].join("\n")
      : [
          greeting,
          "",
          `I hope your week is going well. I wanted to send one final polite follow-up regarding my application for the ${cleanTitle} position${companyPhrase}.`,
          "",
          `My updated resume is attached earlier in this thread for your convenience, and I would truly appreciate the opportunity to connect if the role is still open or if another suitable opening comes up within your ${teamLabel}.`,
          "",
          "Wishing you and the team all the best.",
          "",
          "Regards,",
          "",
          candidateName,
          currentRole,
          contactLine,
        ].join("\n");

  return { subject, body, teamLabel, hrFirstName };
}
