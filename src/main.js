import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import {
  auth,
  db,
  getStandaloneUrl,
  handleFirestoreError,
  normalizeLocalhostGuard,
  onAuthStateChanged,
  OperationType,
  signInWithGooglePopup,
  signOutUser,
} from "./firebase.js";
import { DEFAULT_MASTER_RESUME, DEFAULT_TARGET_EMAIL, PROCUREMENT_MASTER_RESUME, SAMPLE_JOB_ALERTS } from "../lib/defaultResume.js";
import { parseAndTailorJob } from "../lib/jdEngine.js";
import { extractRecruiterEmailFromOcrText, extractTextFromScreenshot } from "./ocrHelper.js";

const $ = (id) => document.getElementById(id);

const DEFAULT_SCREENING = {
  totalExperience: "3.8",
  noticePeriod: "60 Days",
  currentCtc: "8 LPA",
  expectedCtc: "13 - 14 LPA",
  currentLocation: "Bengaluru, India",
  preferredLocations: "Bengaluru, Bengaluru, Chennai, Hyderabad, Pune (Open to Relocate)",
  cadSummary:
    "3.8 years in Semiconductor Equipment & Mechanical Design (ALD/ALE, ESC, PECVD, SolidWorks, Creo, AutoCAD, CATIA V5, ANSYS FEA, GD&T, Tolerance Stack-up, NPI/NPD, BOMs, CNC DFM/DFA)",
};

function loadLocalScreening() {
  try {
    const raw = localStorage.getItem("applyflow_screening_answers");
    if (!raw) return { ...DEFAULT_SCREENING };
    const parsed = { ...DEFAULT_SCREENING, ...JSON.parse(raw) };
    if (!parsed.currentCtc) parsed.currentCtc = DEFAULT_SCREENING.currentCtc;
    if (!parsed.expectedCtc) parsed.expectedCtc = DEFAULT_SCREENING.expectedCtc;
    if (!parsed.currentLocation) parsed.currentLocation = DEFAULT_SCREENING.currentLocation;
    if (!parsed.noticePeriod || parsed.noticePeriod === "30 Days (Negotiable)") {
      parsed.noticePeriod = DEFAULT_SCREENING.noticePeriod;
    }
    return parsed;
  } catch {
    return { ...DEFAULT_SCREENING };
  }
}

const state = {
  user: null,
  jobs: [],
  logs: [],
  resume: structuredClone(DEFAULT_MASTER_RESUME),
  procurementResume: structuredClone(PROCUREMENT_MASTER_RESUME),
  activeMasterTrack: "design",
  screening: loadLocalScreening(),
  geminiConfigured: false,
  settings: {
    targetEmail: DEFAULT_TARGET_EMAIL,
    imapConnected: false,
    applyMode: "draft",
    dailyApplyLimit: 3,
    minMatchScore: 93,
    autoApplyEnabled: false,
    notifyWebhookUrl: "",
  },
  followUps: [],
  followUpSettings: {
    followUpEnabled: true,
    followUpDay1: 3,
    followUpDay2: 7,
    followUpMaxSteps: 2,
    followUpMode: "send",
  },
  followUpStats: { scheduled: 0, sentTotal: 0, replied: 0, completed: 0 },
  followUpCronUrl: "",
  recruiterReplies: [],
  analytics: null,
  aiChatHistory: [],
  filter: "all",
  selectedJobId: null,
  unsubs: [],
};

function getActiveMasterResume() {
  return state.activeMasterTrack === "procurement"
    ? state.procurementResume || PROCUREMENT_MASTER_RESUME
    : state.resume || DEFAULT_MASTER_RESUME;
}

// Preview jobs shown to visitors before sign-in so the mobile app is immediately interactive
const PREVIEW_JOBS = SAMPLE_JOB_ALERTS.map((s, idx) => {
  const tailored = parseAndTailorJob({
    rawJd: s.body,
    emailSender: s.sender,
    emailSubject: s.subject,
    masterResume: DEFAULT_MASTER_RESUME,
  });
  return {
    id: `preview-${idx + 1}`,
    preview: true,
    source: "sample_preview",
    rawJd: s.body,
    ...tailored,
    status: "pending_review",
    statusNote: "Preview sample — tap Sign in with Google to save & apply.",
    appliedDate: "",
    createdAt: new Date().toISOString(),
  };
});

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(msg, type = "info") {
  const root = $("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function showPopupFallback() {
  $("link-open-standalone").href = getStandaloneUrl();
  $("popup-fallback-banner").classList.remove("hidden");
}

function sendLocalPhoneNotification(title, body) {
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, { body, icon: "/icon.svg" });
    } catch {
      // ignore on browsers restricting direct Notification constructor
    }
  }
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  try {
    const user = await signInWithGooglePopup();
    return user;
  } catch (err) {
    const code = err?.code || "";
    if (
      window.self !== window.top ||
      code === "auth/popup-blocked" ||
      code === "auth/popup-closed-by-user" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/unauthorized-domain"
    ) {
      showPopupFallback();
    }
    throw new Error(err?.message || "Please sign in with Google to continue.");
  }
}

async function authedApi(url, options = {}) {
  const user = await ensureSignedIn();
  const idToken = await user.getIdToken();
  const opts = { ...options };
  opts.headers = {
    Authorization: `Bearer ${idToken}`,
    "Content-Type": "application/json",
    ...(opts.headers || {}),
  };
  if (opts.body && typeof opts.body !== "string") {
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(url, opts);
  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/pdf")) {
    if (!resp.ok) throw new Error("Failed to generate PDF.");
    return resp.blob();
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `Request failed (${resp.status})`);
  return data;
}

/* --- Navigation --- */
function switchTab(tabName) {
  document.querySelectorAll(".bnav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-screen").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `tab-${tabName}`);
  });
  if (tabName === "process") {
    $("notify-badge").classList.add("hidden");
  }
}

/* --- Renderers --- */
function activeJobList() {
  return state.user ? state.jobs : PREVIEW_JOBS;
}

function renderDashboard() {
  const jobs = activeJobList();
  const today = new Date().toISOString().slice(0, 10);
  const appliedToday = jobs.filter(
    (j) => j.appliedDate === today && (j.status === "applied" || j.status === "draft_created")
  ).length;
  const dailyCap = Number(state.settings.dailyApplyLimit || 3);
  const pending = jobs.filter((j) => j.status === "pending_review" || j.status === "new").length;
  const drafts = jobs.filter((j) => j.status === "draft_created").length;
  const applied = jobs.filter((j) => j.status === "applied").length;
  const avgAts = jobs.length
    ? Math.round(jobs.reduce((acc, j) => acc + Number(j.atsScoreAfter || 0), 0) / jobs.length)
    : 0;

  $("stat-applied-today").textContent = String(appliedToday);
  $("stat-daily-cap").textContent = String(dailyCap);
  $("daily-progress-fill").style.width = `${Math.min(100, Math.round((appliedToday / Math.max(1, dailyCap)) * 100))}%`;
  $("stat-pending").textContent = String(pending);
  $("stat-drafts").textContent = String(drafts);
  $("stat-applied-total").textContent = String(applied);
  $("stat-avg-ats").textContent = `${avgAts}%`;
  $("header-inbox-label").textContent = state.settings.targetEmail || DEFAULT_TARGET_EMAIL;

  const filtered =
    state.filter === "all" ? jobs : jobs.filter((j) => j.status === state.filter);

  const list = $("mobile-job-list");
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-card">No jobs in this filter yet. Tap <strong>Sync Inbox</strong>, <strong>Load Sample Jobs</strong>, or <strong>Tailor</strong> below.</div>`;
  } else {
    list.innerHTML = filtered
      .map(
        (j) => `
      <button class="job-item" data-job-id="${escapeHtml(j.id)}">
        <div class="job-item-top">
          <span class="job-item-title">${escapeHtml(j.title)}</span>
          <span class="score-tag">${Number(j.atsScoreAfter || 0)}%</span>
        </div>
        <div class="job-item-company">${escapeHtml(j.company)}${j.location ? ` · ${escapeHtml(j.location)}` : ""}</div>
        <div class="job-item-foot">
          <span class="status-chip ${escapeHtml(j.status)}">${escapeHtml(String(j.status).replace(/_/g, " "))}</span>
          <span>${escapeHtml(j.applyEmail || j.source || "")}</span>
        </div>
      </button>
    `
      )
      .join("");

    list.querySelectorAll(".job-item").forEach((btn) => {
      btn.addEventListener("click", () => openJobSheet(btn.dataset.jobId));
    });
  }
  populateHumanizeJobSelect();
}

function renderProcessTimeline() {
  const container = $("process-timeline");
  if (!state.logs.length) {
    container.innerHTML = `<div class="empty-card">Your real-time application timeline will appear here as soon as you sync, tailor, or apply.</div>`;
    return;
  }
  container.innerHTML = state.logs
    .map(
      (l) => `
    <div class="timeline-item">
      <div class="timeline-top">
        <span class="status-chip ${l.level === "error" ? "failed" : "applied"}">${escapeHtml(l.eventType)}</span>
        <span class="mono">${escapeHtml(String(l.createdAt || "").replace("T", " ").slice(0, 19))}</span>
      </div>
      <div class="timeline-msg">${escapeHtml(l.message)}</div>
    </div>
  `
    )
    .join("");
}

function renderResumeTab() {
  const r = getActiveMasterResume();
  const c = r.contact || {};
  document.querySelectorAll(".master-track-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.masterTrack === state.activeMasterTrack);
  });
  const saveBtn = $("btn-save-resume");
  if (saveBtn) {
    saveBtn.textContent =
      state.activeMasterTrack === "procurement" ? "Save Procurement Master" : "Save Design Master";
  }
  $("mr-name").value = c.full_name || "";
  $("mr-headline").value = c.headline || "";
  $("mr-email").value = c.email || DEFAULT_TARGET_EMAIL;
  $("mr-phone").value = c.phone || "";
  $("mr-linkedin").value = c.linkedin || "";
  $("mr-summary").value = r.summary || "";

  const sc = state.screening || DEFAULT_SCREENING;
  if ($("sc-exp")) $("sc-exp").value = sc.totalExperience || "";
  if ($("sc-notice")) $("sc-notice").value = sc.noticePeriod || "";
  if ($("sc-current-ctc")) $("sc-current-ctc").value = sc.currentCtc || "";
  if ($("sc-expected-ctc")) $("sc-expected-ctc").value = sc.expectedCtc || "";
  if ($("sc-current-location")) $("sc-current-location").value = sc.currentLocation || "";
  if ($("sc-locations")) $("sc-locations").value = sc.preferredLocations || "";
  if ($("sc-cad-summary")) $("sc-cad-summary").value = sc.cadSummary || "";

  if ($("btn-qf-exp-years")) $("btn-qf-exp-years").textContent = `${sc.totalExperience || "3.8"}y Exp`;
  if ($("btn-qf-notice")) $("btn-qf-notice").textContent = sc.noticePeriod || "60 Days";
  if ($("btn-qf-curr-ctc")) $("btn-qf-curr-ctc").textContent = `Curr: ${sc.currentCtc || "8 LPA"}`;
  if ($("btn-qf-exp-ctc")) $("btn-qf-exp-ctc").textContent = `Exp: ${sc.expectedCtc || "13 - 14 LPA"}`;
  if ($("btn-qf-curr-loc")) $("btn-qf-curr-loc").textContent = sc.currentLocation || "Bengaluru, India";

  const skillsHtml = (r.skills || [])
    .map((g) => `<div><strong>${escapeHtml(g.category)}:</strong> ${escapeHtml((g.items || []).join(", "))}</div>`)
    .join("");
  const expHtml = (r.experience || [])
    .map(
      (e) => `
      <div style="margin-top:8px;"><strong>${escapeHtml(e.role)}</strong> — ${escapeHtml(e.company)} <span style="color:var(--ink-3)">(${escapeHtml(e.start_date)} – ${escapeHtml(e.end_date)})</span></div>
      <ul class="rp-bullets">${(e.bullets || []).slice(0, 4).map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>
    `
    )
    .join("");

  $("resume-preview-card").innerHTML = `
    <div class="rp-name">${escapeHtml(c.full_name)}</div>
    <div class="rp-head">${escapeHtml(c.headline)}</div>
    <div class="rp-contact">${[c.email, c.phone, c.location].filter(Boolean).map(escapeHtml).join(" · ")}</div>
    <div class="rp-sec">Summary</div>
    <div>${escapeHtml(r.summary)}</div>
    <div class="rp-sec">Core Skills</div>
    ${skillsHtml}
    <div class="rp-sec">Experience</div>
    ${expHtml}
  `;
}

function renderInboxTab() {
  const s = state.settings;
  $("set-inbox-email").value = s.targetEmail || DEFAULT_TARGET_EMAIL;
  $("set-apply-mode").value = s.applyMode || "draft";
  $("set-daily-limit").value = String(s.dailyApplyLimit ?? 3);
  $("set-min-score").value = String(Math.max(93, Number(s.minMatchScore) || 93));
  $("set-auto-apply").checked = Boolean(s.autoApplyEnabled);
  $("input-notify-webhook").value = s.notifyWebhookUrl || "";

  const badge = $("inbox-status-badge");
  const discBtn = $("btn-disconnect-inbox");
  if (s.imapConnected) {
    badge.textContent = `Connected (${s.targetEmail})`;
    badge.className = "status-chip applied";
    discBtn.classList.remove("hidden");
  } else {
    badge.textContent = "Not Connected";
    badge.className = "status-chip pending_review";
    discBtn.classList.add("hidden");
  }
}

/* --- Job Review Sheet --- */
function openJobSheet(jobId) {
  const job = activeJobList().find((j) => j.id === jobId);
  if (!job) return;
  state.selectedJobId = jobId;

  const minGate = Math.max(93, Number(state.settings?.minMatchScore) || 93);
  const afterScore = Number(job.atsScoreAfter ?? 0);
  const passesGate = afterScore >= minGate;

  $("sheet-title").textContent = job.title;
  $("sheet-company").textContent = `${job.company}${job.location ? ` · ${job.location}` : ""}`;
  $("sheet-before").textContent = `${job.atsScoreBefore ?? 0}%`;
  $("sheet-after").textContent = `${afterScore}%`;

  const gateBadge = $("sheet-rw-gate-badge");
  if (gateBadge) {
    const aiTag = String(job.tailorEngine || "").includes("ai-validated") ? "✨ AI " : "";
    gateBadge.textContent = passesGate ? `${aiTag}PASS ≥ ${minGate}` : `${aiTag}BLOCKED < ${minGate}`;
    gateBadge.className = `status-chip ${passesGate ? "applied" : "skipped"}`;
  }
  if ($("sheet-rw-score-input")) $("sheet-rw-score-input").value = "";

  $("sheet-matched").innerHTML = (job.matchedSkills || []).length
    ? job.matchedSkills.map((s) => `<span class="skill-chip hit">${escapeHtml(s)}</span>`).join("")
    : `<span class="hint">No exact skill tags detected</span>`;

  $("sheet-missing").innerHTML = (job.missingSkills || []).length
    ? job.missingSkills.map((s) => `<span class="skill-chip miss">${escapeHtml(s)}</span>`).join("")
    : `<span class="hint">All detected skills covered</span>`;

  $("sheet-changes").innerHTML = (job.changesSummary || [])
    .map((c) => `<li>${escapeHtml(c)}</li>`)
    .join("");

  const hasEmail = Boolean(String(job.applyEmail || "").trim());
  $("sheet-email").value = job.applyEmail || "";
  $("sheet-subject").value = job.emailSubject || "";
  $("sheet-body").value = job.emailBody || "";
  $("sheet-mode").value =
    job.source === "sample_example" || /\.example$/i.test(job.applyEmail || "")
      ? "dry_run"
      : state.settings.applyMode || "draft";

  $("sheet-email-section")?.classList.toggle("hidden", !hasEmail);
  $("btn-sheet-apply")?.classList.toggle("hidden", !hasEmail);
  $("sheet-no-email-banner")?.classList.toggle("hidden", hasEmail);
  const overrideBtn = $("btn-sheet-override-apply");
  if (overrideBtn) {
    overrideBtn.classList.toggle("hidden", passesGate || !hasEmail);
    overrideBtn.textContent = `✅ Approve & Apply Anyway (${afterScore}% Manual Override)`;
  }

  const note = $("sheet-status-note");
  if (job.statusNote) {
    note.textContent = job.statusNote;
    note.classList.remove("hidden");
  } else {
    note.classList.add("hidden");
  }

  const portal = $("btn-sheet-portal");
  if (job.applyUrl) {
    portal.href = job.applyUrl;
    portal.classList.remove("hidden");
    portal.classList.toggle("btn-primary", !hasEmail);
    portal.classList.toggle("btn-secondary", hasEmail);
  } else {
    portal.classList.add("hidden");
  }

  const recruiterLink = $("btn-sheet-find-recruiter");
  if (recruiterLink) {
    const comp = job.company && job.company !== "Target Company" ? job.company : job.title;
    const q = `${comp} (Recruiter OR "Talent Acquisition" OR "Hiring Manager" OR Mechanical)`;
    recruiterLink.href = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
  }

  $("job-sheet-backdrop").classList.remove("hidden");
}

function closeJobSheet() {
  $("job-sheet-backdrop").classList.add("hidden");
}

/* --- Firestore Subscriptions (Strictly Gated Inside onAuthStateChanged) --- */
function clearSubscriptions() {
  for (const unsub of state.unsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  state.unsubs = [];
}

function attachUserListeners(user) {
  clearSubscriptions();

  // 1. Jobs list (filtered by ownerId == user.uid)
  const jobsQuery = query(collection(db, "jobs"), where("ownerId", "==", user.uid));
  state.unsubs.push(
    onSnapshot(
      jobsQuery,
      (snap) => {
        const rows = [];
        snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
        rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        state.jobs = rows;
        renderDashboard();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, "jobs")
    )
  );

  // 2. Activity logs (filtered by ownerId == user.uid)
  const logsQuery = query(collection(db, "activityLogs"), where("ownerId", "==", user.uid));
  state.unsubs.push(
    onSnapshot(
      logsQuery,
      (snap) => {
        const rows = [];
        snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
        rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        state.logs = rows.slice(0, 60);
        renderProcessTimeline();
        if (state.logs.length > 0) {
          $("notify-badge").classList.remove("hidden");
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, "activityLogs")
    )
  );

  // 3. Master resume doc
  const resumeRef = doc(db, "resumes", user.uid);
  state.unsubs.push(
    onSnapshot(
      resumeRef,
      (snap) => {
        if (snap.exists()) {
          state.resume = snap.data();
        } else {
          state.resume = structuredClone(DEFAULT_MASTER_RESUME);
        }
        renderResumeTab();
      },
      (err) => handleFirestoreError(err, OperationType.GET, `resumes/${user.uid}`)
    )
  );

  // 4. Automation settings doc
  const settingsRef = doc(db, "automationSettings", user.uid);
  state.unsubs.push(
    onSnapshot(
      settingsRef,
      (snap) => {
        if (snap.exists()) {
          state.settings = { ...state.settings, ...snap.data() };
        }
        renderInboxTab();
        renderDashboard();
      },
      (err) => handleFirestoreError(err, OperationType.GET, `automationSettings/${user.uid}`)
    )
  );
}

/* --- Actions --- */
async function handleSync(sample = false) {
  try {
    const res = await authedApi(`/api/email/sync?sample=${sample ? "true" : "false"}`, { method: "POST" });
    const noEmailNote = res.skippedNoEmail ? `, ${res.skippedNoEmail} website-only skipped` : "";
    const blockedNote = res.blockedSpam ? `, ${res.blockedSpam} spam blocked` : "";
    const msg = `Imported ${res.imported} recruiter-email job(s)${noEmailNote}${blockedNote}.`;
    toast(msg, "success");
    if (res.imported > 0) sendLocalPhoneNotification("ApplyFlow — Recruiter-Email Jobs", msg);
  } catch (err) {
    toast(err.message, "error");
  }
}

async function handleCleanSpam() {
  const btn = $("btn-clean-spam");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Cleaning...";
  }
  try {
    const res = await authedApi("/api/jobs/cleanup-spam", { method: "POST" });
    const c = res.counts || {};
    const draftNote = res.gmailDraftsRemoved ? ` & ${res.gmailDraftsRemoved} invalid Gmail draft(s)` : "";
    const noEmailNote = res.removedNoEmail ? ` (${res.removedNoEmail} had no recruiter email)` : "";
    const msg = `Removed ${res.removedCount} spam/no-email item(s)${noEmailNote}${draftNote}. Clean recruiter-email total: ${c.applied || 0} applied, ${c.drafts || 0} drafts, ${c.pending || 0} pending.`;
    toast(msg, "success");
  } catch (err) {
    toast(err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Clean Queue";
    }
  }
}

async function handleFreshReset() {
  const confirmed = window.confirm(
    "Fresh Reset: Remove ALL old jobs from ApplyFlow and ALL ApplyFlow drafts from your Gmail Drafts folder, lower daily limit to 3, and load 3 clean Semiconductor/Mechanical examples?"
  );
  if (!confirmed) return;
  const btn = $("btn-fresh-reset");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Resetting...";
  }
  try {
    const res = await authedApi("/api/jobs/fresh-reset", {
      method: "POST",
      body: { seedExamples: true },
    });
    const msg = `Fresh reset done! Removed ${res.jobsDeleted} old job(s) & ${res.gmailDraftsDeleted} Gmail draft(s). Limit set to ${res.dailyApplyLimit} with ${res.examplesSeeded} clean examples ready.`;
    toast(msg, "success");
    state.filter = "all";
    document.querySelectorAll(".filter-pill").forEach((p) => p.classList.toggle("active", p.dataset.filter === "all"));
    renderDashboard();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Fresh Reset";
    }
  }
}

async function handleRunDaily() {
  const btn = $("btn-run-daily-now");
  btn.disabled = true;
  try {
    const res = await authedApi("/api/worker/run-daily", { method: "POST" });
    const cleanNote = res.spamRemoved ? ` (${res.spamRemoved} spam/no-email removed)` : "";
    const skipNote = res.skippedNoEmail ? `, ${res.skippedNoEmail} website-only skipped` : "";
    const msg = `Daily cycle${cleanNote}: ${res.processed} recruiter-email job(s) drafted/sent${skipNote}. Today ${res.appliedToday}/${res.dailyLimit}.`;
    toast(msg, "success");
    sendLocalPhoneNotification("ApplyFlow Daily Cycle Done", msg);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
  }
}

async function handleSheetApply({ overrideAtsGate = false } = {}) {
  const job = activeJobList().find((j) => j.id === state.selectedJobId);
  if (!job) return;
  const btn = overrideAtsGate ? $("btn-sheet-override-apply") : $("btn-sheet-apply");
  if (btn) btn.disabled = true;
  try {
    if (job.preview) {
      await handleSync(true);
      closeJobSheet();
      toast("Signed in & imported 3 clean examples — tap any job again to review.", "success");
      return;
    }
    const mode = $("sheet-mode").value;
    if (overrideAtsGate && mode === "send") {
      const ok = window.confirm(
        `Manual Override: Send "${$("sheet-subject").value.trim() || job.title}" (${job.atsScoreAfter ?? 0}% ATS) with Candidate_Resume.pdf live to ${$("sheet-email").value.trim()}?`
      );
      if (!ok) return;
    }
    const res = await authedApi(`/api/jobs/${job.id}/apply`, {
      method: "POST",
      body: {
        mode,
        applyEmail: $("sheet-email").value.trim(),
        emailSubject: $("sheet-subject").value.trim(),
        emailBody: $("sheet-body").value.trim(),
        overrideAtsGate: Boolean(overrideAtsGate),
      },
    });
    const fuSuffix = res.followUpScheduled ? " · Auto follow-up scheduled (Day 3 & Day 7)" : "";
    const label =
      res.mode === "dry_run"
        ? `Dry-run simulated for ${res.recipient}`
        : res.mode === "draft"
        ? `Gmail draft saved for ${res.recipient}`
        : `Sent live to ${res.recipient}${fuSuffix}`;
    toast(overrideAtsGate ? `${label} (Manual Override)` : label, "success");
    sendLocalPhoneNotification("ApplyFlow Application Sent", `${job.title} @ ${job.company}: ${label}`);
    if (res.mode === "send") void refreshFollowUps();
    closeJobSheet();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openBlobPdf(blob, filename = "Candidate_Resume.pdf") {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast(`Downloaded ${filename}`, "success");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function bindEvents() {
  if (window.self !== window.top) {
    showPopupFallback();
  }

  document.querySelectorAll(".bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("btn-notify-bell").addEventListener("click", () => switchTab("process"));

  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.filter = pill.dataset.filter;
      renderDashboard();
    });
  });

  $("btn-auth").addEventListener("click", async () => {
    if (state.user) {
      await signOutUser();
      toast("Signed out.");
    } else {
      try {
        await ensureSignedIn();
        toast("Signed in with Google!", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    }
  });

  $("btn-sync-inbox").addEventListener("click", () => handleSync(false));
  $("btn-clean-spam")?.addEventListener("click", handleCleanSpam);
  $("btn-fresh-reset")?.addEventListener("click", handleFreshReset);
  $("btn-load-samples")?.addEventListener("click", () => handleSync(true));
  $("btn-run-daily-now").addEventListener("click", handleRunDaily);

  // Instant Apply Bar (Gemini 2.5 Flash Vision + Smart LinkedIn Fallback -> Editable Draft Preview -> Draft/Send + PDF)
  let qaThumbUrl = null;
  let qaImageBase64 = "";
  let qaImageMime = "image/jpeg";
  let qaEngineUsed = "smart-linkedin-parser";
  let qaResumeTrack = "auto";

  const resetQaPreview = () => {
    if (qaThumbUrl) {
      URL.revokeObjectURL(qaThumbUrl);
      qaThumbUrl = null;
    }
    qaImageBase64 = "";
    qaResumeTrack = "auto";
    $("qa-ocr-preview")?.classList.add("hidden");
    if ($("qa-file-input")) $("qa-file-input").value = "";
  };

  const fileToCompressedBase64 = async (file) => {
    const bitmap = await createImageBitmap(file);
    const maxW = 1400;
    const scale = bitmap.width > maxW ? maxW / bitmap.width : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
    return { base64: dataUrl.split(",")[1] || "", mimeType: "image/jpeg" };
  };

  const applyAnalysisToPreview = (data) => {
    qaEngineUsed = data.engine || "smart-linkedin-parser";
    qaResumeTrack = data.resumeTrack === "procurement" || data.resumeTrack === "design" ? data.resumeTrack : "auto";
    $("qa-draft-preview")?.classList.remove("hidden");
    if ($("qa-engine-badge")) {
      const trackLabel =
        qaResumeTrack === "procurement"
          ? "Procurement CV"
          : qaResumeTrack === "design"
          ? "Engineering Design CV"
          : "Auto CV";
      const engineLabel = qaEngineUsed.includes("gemini") ? "✨ Gemini 2.5 Flash" : "Smart Parser";
      $("qa-engine-badge").textContent = `${engineLabel} · ${trackLabel}`;
    }
    if ($("qa-role-input")) $("qa-role-input").value = data.title || "";
    if ($("qa-company-input")) $("qa-company-input").value = data.company || "";
    if ($("qa-hr-input")) $("qa-hr-input").value = data.hrName || "";
    if ($("qa-email-input")) $("qa-email-input").value = data.applyEmail || "";
    if ($("qa-subject-input")) $("qa-subject-input").value = data.emailSubject || "";
    if ($("qa-body-input")) $("qa-body-input").value = data.emailBody || "";
    if (data.cleanJdText && $("qa-text-input") && !$("qa-text-input").value.trim()) {
      $("qa-text-input").value = data.cleanJdText;
    }
  };

  async function runAiAnalyze({ useImage = false } = {}) {
    const rawText = ($("qa-text-input")?.value || "").trim();
    if (!rawText && !(useImage && qaImageBase64)) {
      toast("Upload a hiring screenshot or paste hiring post text first.", "error");
      return null;
    }
    const btn = $("btn-qa-analyze");
    if (btn) {
      btn.disabled = true;
      btn.textContent = state.geminiConfigured ? "✨ Gemini AI classifying & drafting..." : "Analyzing post...";
    }
    try {
      const data = await authedApi("/api/ai/analyze-post", {
        method: "POST",
        body: {
          rawText,
          imageBase64: useImage || state.geminiConfigured ? qaImageBase64 : "",
          mimeType: qaImageMime,
        },
      });
      applyAnalysisToPreview(data);
      const hrNote = data.hrName ? ` · HR: ${data.hrName}` : "";
      const trackToast = data.resumeTrack === "procurement" ? "Procurement CV" : "Engineering Design CV";
      toast(`Draft ready (${trackToast}): ${data.title} @ ${data.company}${hrNote}`, "success");
      return data;
    } catch (err) {
      toast(err.message, "error");
      return null;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "✨ Analyze & Draft Email with AI";
      }
    }
  }

  $("btn-qa-gemini-toggle")?.addEventListener("click", () => {
    $("qa-gemini-box")?.classList.toggle("hidden");
  });

  $("btn-save-gemini-key")?.addEventListener("click", async () => {
    const btn = $("btn-save-gemini-key");
    const apiKey = ($("input-gemini-key")?.value || "").trim();
    const model = ($("select-gemini-model")?.value || "gemini-helium").trim();
    if (!apiKey && !state.geminiConfigured) {
      return toast("Paste your free Gemini API key first.", "error");
    }
    btn.disabled = true;
    btn.textContent = "Verifying...";
    try {
      const body = apiKey ? { apiKey, model } : { model };
      const res = await authedApi("/api/ai/gemini-config", {
        method: "POST",
        body,
      });
      state.geminiConfigured = Boolean(res.geminiConfigured);
      state.geminiModel = res.activeModel || res.model || model;
      if ($("input-gemini-key")) $("input-gemini-key").value = "";
      $("qa-gemini-box")?.classList.add("hidden");
      updateGeminiBadgeUi();
      toast(
        `✨ Gemini 4 AI active (${state.geminiModel})! Resume analysis, mail drafting & humanized replies upgraded.`,
        "success"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Save";
    }
  });

  $("btn-qa-upload")?.addEventListener("click", () => $("qa-file-input")?.click());
  $("btn-qa-clear-img")?.addEventListener("click", resetQaPreview);
  $("btn-qa-analyze")?.addEventListener("click", () => runAiAnalyze({ useImage: Boolean(qaImageBase64) }));

  $("qa-file-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (qaThumbUrl) URL.revokeObjectURL(qaThumbUrl);
    qaThumbUrl = URL.createObjectURL(file);
    if ($("qa-thumb")) $("qa-thumb").src = qaThumbUrl;
    $("qa-ocr-preview")?.classList.remove("hidden");
    if ($("qa-ocr-bar")) $("qa-ocr-bar").style.width = "20%";

    const uploadBtn = $("btn-qa-upload");
    if (uploadBtn) uploadBtn.disabled = true;
    try {
      const compressed = await fileToCompressedBase64(file);
      qaImageBase64 = compressed.base64;
      qaImageMime = compressed.mimeType;

      // Path A: If Gemini AI is connected, send screenshot DIRECTLY to Gemini 2.5 Flash Vision (fastest & highest accuracy!)
      if (state.geminiConfigured) {
        if ($("qa-ocr-status")) $("qa-ocr-status").textContent = "✨ Gemini Vision reading screenshot & drafting...";
        if ($("qa-ocr-bar")) $("qa-ocr-bar").style.width = "65%";
        const data = await runAiAnalyze({ useImage: true });
        if (data) {
          if ($("qa-text-input")) $("qa-text-input").value = data.cleanJdText || "";
          if ($("qa-ocr-bar")) $("qa-ocr-bar").style.width = "100%";
          if ($("qa-ocr-status")) {
            $("qa-ocr-status").textContent = `✨ Gemini: ${data.title} @ ${data.company}${data.hrName ? ` (HR: ${data.hrName})` : ""}`;
          }
          return;
        }
      }

      // Path B: Fallback on-device OCR + Smart LinkedIn Post Parser
      if ($("qa-ocr-status")) $("qa-ocr-status").textContent = "Reading screenshot text...";
      const own = state.settings?.targetEmail || DEFAULT_TARGET_EMAIL;
      const { text, email } = await extractTextFromScreenshot(file, own, (statusMsg, pct) => {
        if ($("qa-ocr-status")) $("qa-ocr-status").textContent = statusMsg;
        if ($("qa-ocr-bar") && pct !== null) $("qa-ocr-bar").style.width = `${Math.min(90, pct)}%`;
      });
      if ($("qa-text-input")) $("qa-text-input").value = text;
      if ($("qa-email-input") && email) $("qa-email-input").value = email;

      if ($("qa-ocr-status")) $("qa-ocr-status").textContent = "Extracting role, company, HR & drafting email...";
      const analyzed = await runAiAnalyze({ useImage: false });
      if ($("qa-ocr-bar")) $("qa-ocr-bar").style.width = "100%";
      if ($("qa-ocr-status")) {
        $("qa-ocr-status").textContent = analyzed
          ? `✓ ${analyzed.title} @ ${analyzed.company}${analyzed.hrName ? ` (HR: ${analyzed.hrName})` : ""}`
          : email
          ? `✓ Found recruiter email: ${email}`
          : "✓ Text extracted — review fields below";
      }
    } catch (err) {
      if ($("qa-ocr-status")) $("qa-ocr-status").textContent = `Error: ${err.message}`;
      toast(`Could not process screenshot: ${err.message}`, "error");
    } finally {
      if (uploadBtn) uploadBtn.disabled = false;
    }
  });

  async function submitQuickApply(mode) {
    const text = ($("qa-text-input")?.value || "").trim();
    const own = state.settings?.targetEmail || DEFAULT_TARGET_EMAIL;

    // If user pasted text without clicking Analyze yet, analyze first so Subject & Body are accurate!
    if ($("qa-draft-preview")?.classList.contains("hidden") && (text || qaImageBase64)) {
      const analyzed = await runAiAnalyze({ useImage: Boolean(qaImageBase64) });
      if (!analyzed) return;
    }

    const title = ($("qa-role-input")?.value || "").trim();
    const company = ($("qa-company-input")?.value || "").trim();
    const hrName = ($("qa-hr-input")?.value || "").trim();
    const emailSubject = ($("qa-subject-input")?.value || "").trim();
    const emailBody = ($("qa-body-input")?.value || "").trim();
    let email = ($("qa-email-input")?.value || "").trim();
    if (!email && text) {
      email = extractRecruiterEmailFromOcrText(text, own);
      if (email && $("qa-email-input")) $("qa-email-input").value = email;
    }
    if (!text && !email) {
      toast("Upload a hiring screenshot or paste the hiring post text first.", "error");
      return;
    }
    if (!email) {
      toast("No recruiter email detected. Please type the recruiter email in the preview box above.", "error");
      $("qa-email-input")?.focus();
      return;
    }
    if (mode === "send") {
      const ok = window.confirm(
        `Send "${emailSubject || title}" with your tailored PDF resume live from ${own} to ${email}?`
      );
      if (!ok) return;
    }

    const draftBtn = $("btn-qa-draft");
    const sendBtn = $("btn-qa-send");
    if (draftBtn) draftBtn.disabled = true;
    if (sendBtn) sendBtn.disabled = true;
    try {
      const rawJd = text || `Role: ${title}\nCompany: ${company}\nApply Email: ${email}`;
      const created = await authedApi("/api/jobs/create", {
        method: "POST",
        body: {
          rawJd,
          title,
          company,
          hrName,
          applyEmail: email,
          emailSubject,
          emailBody,
          resumeProfile: "auto",
          tailorEngine: qaEngineUsed,
          autoApplyIfEmail: true,
          applyModeOverride: mode,
        },
      });
      const res = created.autoApplyResult;
      if (created.id && !state.jobs.some((j) => j.id === created.id)) {
        state.jobs = [created, ...state.jobs];
        renderDashboard();
      }
      if (res && res.error) {
        toast(`Saved to queue — opening JD-vs-Resume Audit & Re-Tailor: ${res.error}`, "error");
        if (created.id) openJobSheet(created.id);
      } else if (res) {
        const fuSuffix = res.followUpScheduled ? " · Auto follow-up scheduled (Day 3 & Day 7)" : "";
        const msg =
          res.mode === "send"
            ? `Sent live with Candidate_Resume.pdf to ${res.recipient}${fuSuffix}!`
            : `Gmail draft saved with Candidate_Resume.pdf for ${res.recipient}!`;
        toast(msg, "success");
        sendLocalPhoneNotification("ApplyFlow Instant Apply", `${created.title}: ${msg}`);
        if (res.mode === "send") void refreshFollowUps();
        if ($("qa-text-input")) $("qa-text-input").value = "";
        if ($("qa-email-input")) $("qa-email-input").value = "";
        $("qa-draft-preview")?.classList.add("hidden");
        resetQaPreview();
      } else {
        toast("Saved to queue — opening Job Review Sheet.", "info");
        if (created.id) openJobSheet(created.id);
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      if (draftBtn) draftBtn.disabled = false;
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  $("btn-qa-draft")?.addEventListener("click", () => submitQuickApply("draft"));
  $("btn-qa-send")?.addEventListener("click", () => submitQuickApply("send"));

  // Paste JD / LinkedIn #hiring Post form
  $("form-paste-jd").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("btn-submit-jd");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = state.geminiConfigured
      ? "✨ Gemini AI Classifying, Tailoring & Validating vs JD..."
      : "Tailoring & Validating Against JD...";
    try {
      const created = await authedApi("/api/jobs/create", {
        method: "POST",
        body: {
          title: $("jd-title").value,
          company: $("jd-company").value,
          applyEmail: $("jd-email").value,
          applyUrl: $("jd-url").value,
          rawJd: $("jd-text").value,
          resumeProfile: $("jd-resume-profile")?.value || "auto",
          autoApplyIfEmail: $("jd-auto-apply") ? $("jd-auto-apply").checked : true,
        },
      });
      $("form-paste-jd").reset();
      if ($("jd-auto-apply")) $("jd-auto-apply").checked = true;
      const auto = created.autoApplyResult;
      const isAi = String(created.tailorEngine || "").includes("ai-validated");
      if (auto && !auto.error) {
        const verb = auto.mode === "send" ? "Sent live" : auto.mode === "draft" ? "Gmail draft saved" : "Dry-run simulated";
        toast(`${verb} to ${auto.recipient} (${created.atsScoreAfter}% ${isAi ? "AI " : ""}ATS)!`, "success");
        sendLocalPhoneNotification("ApplyFlow — Applied", `${created.title} @ ${created.company}: ${verb}`);
      } else if (!created.applyEmail) {
        toast(`${isAi ? "✨ AI Validated" : "Tailored"} (${created.atsScoreAfter}% ATS) — tap Tailored PDF ↗ for Candidate_Resume.pdf`, "success");
        sendLocalPhoneNotification("ApplyFlow — Resume Validated", `${created.title} @ ${created.company} (${created.atsScoreAfter}%)`);
      } else {
        toast(`Tailored resume ready (${created.atsScoreAfter}% ${isAi ? "AI " : ""}ATS)!`, "success");
        sendLocalPhoneNotification("ApplyFlow — Resume Tailored", `${created.title} @ ${created.company}`);
      }
      if (created.id && !state.jobs.some((j) => j.id === created.id)) {
        state.jobs = [created, ...state.jobs];
        renderDashboard();
      }
      switchTab("queue");
      if (created.id && (!created.applyEmail || (auto && auto.error))) {
        openJobSheet(created.id);
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  // Phone Notification permission + Notify AI webhook save
  $("btn-enable-phone-alerts").addEventListener("click", async () => {
    if (!("Notification" in window)) {
      toast("Your browser does not support native notifications. Use the Notify AI webhook below.", "error");
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      toast("Mobile notifications enabled!", "success");
      sendLocalPhoneNotification("ApplyFlow Notifications Active", "You'll be alerted when jobs are tailored or applied.");
    } else {
      toast("Notification permission was not granted.", "error");
    }
  });

  $("btn-save-notify").addEventListener("click", async () => {
    try {
      const user = await ensureSignedIn();
      const ref = doc(db, "automationSettings", user.uid);
      await setDoc(
        ref,
        {
          ownerId: user.uid,
          targetEmail: state.settings.targetEmail || DEFAULT_TARGET_EMAIL,
          applyMode: state.settings.applyMode || "draft",
          dailyApplyLimit: Number(state.settings.dailyApplyLimit || 3),
          notifyWebhookUrl: $("input-notify-webhook").value.trim(),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      toast("Notify AI webhook saved!", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 2-Master Resume Track Switcher (Engineering Design vs Technical Procurement)
  document.querySelectorAll(".master-track-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeMasterTrack = btn.dataset.masterTrack === "procurement" ? "procurement" : "design";
      renderResumeTab();
    });
  });

  // Master Resume Save & PDF Preview (supports both Engineering Design & Technical Procurement masters)
  $("btn-save-resume").addEventListener("click", async () => {
    try {
      const user = await ensureSignedIn();
      const isProc = state.activeMasterTrack === "procurement";
      const updated = structuredClone(getActiveMasterResume());
      updated.contact.full_name = $("mr-name").value.trim();
      updated.contact.headline = $("mr-headline").value.trim();
      updated.contact.email = $("mr-email").value.trim();
      updated.contact.phone = $("mr-phone").value.trim();
      updated.contact.linkedin = $("mr-linkedin").value.trim();
      updated.summary = $("mr-summary").value.trim();
      updated.updatedAt = new Date().toISOString();

      if (isProc) {
        const saved = await authedApi("/api/resume/procurement", {
          method: "POST",
          body: { resume: updated },
        });
        state.procurementResume = saved;
        renderResumeTab();
        toast("Technical Procurement Master Resume saved!", "success");
      } else {
        updated.ownerId = user.uid;
        try {
          await setDoc(doc(db, "resumes", user.uid), updated);
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `resumes/${user.uid}`);
        }
        toast("Engineering Design Master Resume saved!", "success");
      }
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $("btn-upgrade-master-90")?.addEventListener("click", async () => {
    const btn = $("btn-upgrade-master-90");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Upgrading...";
    try {
      const res = await authedApi("/api/resume/upgrade-template", { method: "POST" });
      toast(`Upgraded Master Resume to pure single-column 90+ ATS format & re-tailored ${res.retailored} job(s)!`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $("btn-preview-master-pdf").addEventListener("click", async () => {
    try {
      const resp = await fetch("/api/pdf/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: getActiveMasterResume() }),
      });
      if (!resp.ok) throw new Error("Failed to render PDF");
      await openBlobPdf(await resp.blob(), "Candidate_Resume.pdf");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // Dedicated Inbox Connect / Disconnect & Daily Rules
  $("btn-connect-inbox").addEventListener("click", async () => {
    const btn = $("btn-connect-inbox");
    btn.disabled = true;
    try {
      const res = await authedApi("/api/email/connect-imap", {
        method: "POST",
        body: {
          emailAddress: $("set-inbox-email").value.trim(),
          appPassword: $("set-app-password").value.trim(),
        },
      });
      $("set-app-password").value = "";
      toast(`Connected ${res.emailAddress}!`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-disconnect-inbox").addEventListener("click", async () => {
    try {
      await authedApi("/api/email/disconnect", { method: "POST" });
      toast("Disconnected inbox.");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $("btn-save-rules").addEventListener("click", async () => {
    try {
      const user = await ensureSignedIn();
      const payload = {
        ownerId: user.uid,
        targetEmail: $("set-inbox-email").value.trim() || DEFAULT_TARGET_EMAIL,
        applyMode: $("set-apply-mode").value,
        dailyApplyLimit: Math.max(1, Math.min(200, Number($("set-daily-limit").value) || 3)),
        minMatchScore: Math.max(0, Math.min(100, Number($("set-min-score").value) || 0)),
        autoApplyEnabled: $("set-auto-apply").checked,
        autoTailorOnSync: true,
        updatedAt: new Date().toISOString(),
      };
      try {
        await setDoc(doc(db, "automationSettings", user.uid), payload, { merge: true });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `automationSettings/${user.uid}`);
      }
      toast("Daily rules saved!", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // Review Sheet buttons
  $("btn-close-sheet").addEventListener("click", closeJobSheet);
  $("job-sheet-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "job-sheet-backdrop") closeJobSheet();
  });
  $("btn-sheet-apply").addEventListener("click", () => handleSheetApply({ overrideAtsGate: false }));
  $("btn-sheet-override-apply")?.addEventListener("click", () => handleSheetApply({ overrideAtsGate: true }));
  $("btn-sheet-add-email")?.addEventListener("click", () => {
    $("sheet-no-email-banner")?.classList.add("hidden");
    $("sheet-email-section")?.classList.remove("hidden");
    $("btn-sheet-apply")?.classList.remove("hidden");
    $("sheet-email")?.focus();
  });

  $("btn-sheet-find-email")?.addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job) return;
    const btn = $("btn-sheet-find-email");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Checking...";
    try {
      const res = await authedApi("/api/company/find-email", {
        method: "POST",
        body: { company: job.company },
      });
      if (res.found && res.email) {
        $("sheet-email").value = res.email;
        toast(`Verified company career email: ${res.email}`, "success");
      } else {
        toast(res.reason || `No public careers email published for ${job.company} — use Open Portal.`, "info");
        if (res.careerUrl && !$("btn-sheet-portal").getAttribute("href")) {
          $("btn-sheet-portal").href = res.careerUrl;
          $("btn-sheet-portal").classList.remove("hidden");
        }
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $("btn-sheet-save-rw")?.addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) return toast("Sign in and import jobs first.", "error");
    const raw = ($("sheet-rw-score-input")?.value || "").trim();
    const score = Number(raw);
    if (!raw || !Number.isFinite(score) || score < 0 || score > 100) {
      return toast("Enter your Resume Worded score between 0 and 100.", "error");
    }
    const btn = $("btn-sheet-save-rw");
    btn.disabled = true;
    try {
      const res = await authedApi(`/api/jobs/${job.id}/rw-score`, {
        method: "POST",
        body: { score },
      });
      $("sheet-after").textContent = `${res.score}%`;
      const gateBadge = $("sheet-rw-gate-badge");
      if (gateBadge) {
        gateBadge.textContent = res.passed ? `PASS ≥ ${res.minGate}` : `BLOCKED < ${res.minGate}`;
        gateBadge.className = `status-chip ${res.passed ? "applied" : "skipped"}`;
      }
      const note = $("sheet-status-note");
      if (note) {
        note.textContent = res.statusNote;
        note.classList.remove("hidden");
      }
      toast(
        res.passed
          ? `Verified ${res.score}/100 on Resume Worded — unlocked to draft/send!`
          : `Score ${res.score}/100 is below ${res.minGate} — blocked until >= ${res.minGate}.`,
        res.passed ? "success" : "error"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-sheet-pdf").addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job) return;
    const filename = "Candidate_Resume.pdf";
    try {
      if (job.preview) {
        const resp = await fetch("/api/pdf/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resume: job.tailoredResume }),
        });
        if (!resp.ok) throw new Error("Failed to render PDF");
        openBlobPdf(await resp.blob(), filename);
      } else {
        const blob = await authedApi(`/api/jobs/${job.id}/pdf`);
        openBlobPdf(blob, filename);
      }
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $("btn-sheet-copy-cl").addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job) return;
    await navigator.clipboard.writeText(job.coverLetter || "");
    toast("Cover letter copied!", "success");
  });

  $("btn-save-screening")?.addEventListener("click", async () => {
    const payload = {
      totalExperience: $("sc-exp")?.value.trim() || "3.8",
      noticePeriod: $("sc-notice")?.value.trim() || "60 Days",
      currentCtc: $("sc-current-ctc")?.value.trim() || "8 LPA",
      expectedCtc: $("sc-expected-ctc")?.value.trim() || "13 - 14 LPA",
      currentLocation: $("sc-current-location")?.value.trim() || "Bengaluru, India",
      preferredLocations: $("sc-locations")?.value.trim() || DEFAULT_SCREENING.preferredLocations,
      cadSummary: $("sc-cad-summary")?.value.trim() || DEFAULT_SCREENING.cadSummary,
    };
    state.screening = payload;
    try {
      localStorage.setItem("applyflow_screening_answers", JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
    if (state.user) {
      try {
        await authedApi("/api/profile/screening", { method: "POST", body: payload });
      } catch {
        // already saved locally
      }
    }
    renderResumeTab();
    toast("Easy Apply screening answers saved!", "success");
  });

  const copyQuick = async (text, label, emptyHint = "") => {
    const clean = String(text || "").trim();
    if (!clean) {
      toast(emptyHint || `Set ${label} in the Resume tab first.`, "info");
      return;
    }
    await navigator.clipboard.writeText(clean);
    toast(`${label} copied!`, "success");
  };
  $("btn-qf-email")?.addEventListener("click", () => {
    const email = state.resume?.contact?.email || DEFAULT_TARGET_EMAIL;
    copyQuick(email, "Email");
  });
  $("btn-qf-phone")?.addEventListener("click", () => {
    const phone = state.resume?.contact?.phone || "+91 9000000000";
    copyQuick(phone, "Phone");
  });
  $("btn-qf-linkedin")?.addEventListener("click", () => {
    const li = state.resume?.contact?.linkedin || "https://www.linkedin.com/in/your-profile/";
    copyQuick(li, "LinkedIn URL");
  });
  $("btn-qf-exp-years")?.addEventListener("click", () => {
    copyQuick(state.screening?.totalExperience || "3.8", "Experience (3.8 Years)");
  });
  $("btn-qf-notice")?.addEventListener("click", () => {
    copyQuick(state.screening?.noticePeriod || "60 Days", "Notice Period (60 Days)");
  });
  $("btn-qf-curr-ctc")?.addEventListener("click", () => {
    copyQuick(state.screening?.currentCtc || "8 LPA", "Current CTC (8 LPA)");
  });
  $("btn-qf-exp-ctc")?.addEventListener("click", () => {
    copyQuick(state.screening?.expectedCtc || "13 - 14 LPA", "Expected CTC (13 - 14 LPA)");
  });
  $("btn-qf-curr-loc")?.addEventListener("click", () => {
    copyQuick(state.screening?.currentLocation || "Bengaluru, India", "Current Location (Bengaluru, India)");
  });
  $("btn-qf-locations")?.addEventListener("click", () => {
    copyQuick(state.screening?.preferredLocations || DEFAULT_SCREENING.preferredLocations, "Relocation / Preferred Locations");
  });
  $("btn-qf-exp")?.addEventListener("click", () => {
    copyQuick(state.screening?.cadSummary || DEFAULT_SCREENING.cadSummary, "CAD / Creo / Semiconductor Pitch");
  });
  $("btn-qf-note")?.addEventListener("click", () => {
    copyQuick($("sheet-body").value || "", "Humanized Outreach Message");
  });

  $("btn-sheet-mark-applied")?.addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) return toast("Sign in and import jobs first.", "error");
    const btn = $("btn-sheet-mark-applied");
    btn.disabled = true;
    try {
      await authedApi(`/api/jobs/${job.id}/mark-applied`, { method: "POST" });
      toast(`Marked ${job.title} @ ${job.company} as Applied!`, "success");
      sendLocalPhoneNotification("ApplyFlow — Portal Applied", `${job.title} @ ${job.company}`);
      closeJobSheet();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  async function runSheetRetailor(resumeProfile = "auto") {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) return toast("Sign in and import jobs first.", "error");
    const btn =
      resumeProfile === "design"
        ? $("btn-sheet-use-design")
        : resumeProfile === "procurement"
        ? $("btn-sheet-use-procurement")
        : $("btn-sheet-retailor");
    const origText = btn?.textContent || "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "✨ Rebuilding & Validating (> 92 ATS)...";
    }
    try {
      const updated = await authedApi(`/api/jobs/${job.id}/tailor`, {
        method: "POST",
        body: { resumeProfile },
      });
      const idx = state.jobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) state.jobs[idx] = { ...state.jobs[idx], ...updated };
      renderDashboard();
      openJobSheet(job.id);
      const lbl =
        resumeProfile === "procurement"
          ? "Procurement / Ops Ref"
          : resumeProfile === "design"
          ? "Engineering Design Ref"
          : "Universal JD-First Rebuild";
      toast(`✨ Rebuilt (${lbl}) — ${updated.atsScoreAfter}% ATS! Tap Approve & Apply below.`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  $("btn-sheet-use-design")?.addEventListener("click", () => runSheetRetailor("design"));
  $("btn-sheet-use-procurement")?.addEventListener("click", () => runSheetRetailor("procurement"));
  $("btn-sheet-retailor").addEventListener("click", () => runSheetRetailor("auto"));

  $("btn-sheet-skip").addEventListener("click", async () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) return closeJobSheet();
    try {
      const user = await ensureSignedIn();
      try {
        await updateDoc(doc(db, "jobs", job.id), {
          status: "skipped",
          statusNote: "Skipped during mobile review",
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `jobs/${job.id}`);
      }
      toast("Marked as skipped.");
      closeJobSheet();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* --- Discover Hub Loader & Actions --- */
async function loadDiscoverMeta() {
  try {
    const resp = await fetch("/api/discover/meta");
    if (!resp.ok) return;
    const data = await resp.json();

    const boardWrap = $("ats-board-chips");
    if (boardWrap) {
      boardWrap.innerHTML = (data.boards || [])
        .map((b) => `<span class="skill-chip hit">${escapeHtml(b.company)}</span>`)
        .join("");
    }

    const liWrap = $("linkedin-shortcuts-list");
    if (liWrap) {
      liWrap.innerHTML = (data.linkedinShortcuts || [])
        .map(
          (s) => `
          <a class="shortcut-link" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
            <div>
              <span class="shortcut-title">${escapeHtml(s.label)}</span>
              <span class="shortcut-desc">${escapeHtml(s.desc)}</span>
            </div>
            <span style="font-weight:700;color:var(--accent);flex-shrink:0;">↗</span>
          </a>
        `
        )
        .join("");
    }

    const boolWrap = $("boolean-searches-list");
    if (boolWrap) {
      const items = data.booleanJobSearches || [];
      boolWrap.innerHTML = items
        .map(
          (b, idx) => `
          <div class="alert-copy-row">
            <div class="alert-copy-head">
              <div style="min-width:0;">
                <span class="priority-pill">${escapeHtml(b.priority || "Search")}</span>
                <strong style="display:block;font-size:12.5px;margin-top:3px;">${escapeHtml(b.label)}</strong>
              </div>
              <div class="bool-actions">
                <button type="button" class="btn btn-sm btn-secondary btn-copy-bool" data-bool-idx="${idx}">Copy</button>
                <a class="btn btn-sm btn-primary" href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer">LinkedIn ↗</a>
              </div>
            </div>
            <code class="alert-query-code">${escapeHtml(b.query)}</code>
          </div>
        `
        )
        .join("");

      boolWrap.querySelectorAll(".btn-copy-bool").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const item = items[Number(btn.dataset.boolIdx)];
          if (!item) return;
          try {
            await navigator.clipboard.writeText(item.query);
            toast(`Copied Boolean search: ${item.label}`, "success");
          } catch {
            toast("Copy failed — select and copy manually.", "error");
          }
        });
      });
    }

    const compWrap = $("target-companies-list");
    if (compWrap) {
      compWrap.innerHTML = (data.targetCompanies || [])
        .map(
          (c) => `
          <a class="shortcut-link" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer">
            <div style="min-width:0;">
              <span class="shortcut-title">${escapeHtml(c.name)}</span>
              <span class="shortcut-desc">${escapeHtml(c.focus)} · <em>${escapeHtml(c.roles)}</em></span>
            </div>
            <span style="font-weight:700;color:var(--accent);flex-shrink:0;">↗</span>
          </a>
        `
        )
        .join("");
    }

    const gaWrap = $("google-alerts-list");
    if (gaWrap) {
      gaWrap.innerHTML = (data.googleAlerts || [])
        .map(
          (g, idx) => `
          <div class="alert-copy-row">
            <div class="alert-copy-head">
              <div style="min-width:0;">
                ${g.group ? `<span class="priority-pill">${escapeHtml(g.group)}</span>` : ""}
                <strong style="display:block;font-size:12.5px;margin-top:${g.group ? "3px" : "0"};">${escapeHtml(g.title)}</strong>
              </div>
              <button type="button" class="btn btn-sm btn-secondary btn-copy-ga" data-ga-idx="${idx}" style="flex-shrink:0;">Copy Query</button>
            </div>
            <code class="alert-query-code">${escapeHtml(g.query)}</code>
          </div>
        `
        )
        .join("");

      gaWrap.querySelectorAll(".btn-copy-ga").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const item = data.googleAlerts[Number(btn.dataset.gaIdx)];
          if (!item) return;
          await navigator.clipboard.writeText(item.query);
          toast(`Copied Alert: ${item.title}`, "success");
        });
      });
    }

    const hashWrap = $("linkedin-hashtags-chips");
    if (hashWrap) {
      const tags = data.linkedinHashtags || [];
      hashWrap.innerHTML = tags
        .map(
          (h) =>
            `<a class="skill-chip hit" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">${escapeHtml(h.tag)} ↗</a>`
        )
        .join("");

      const copyAllBtn = $("btn-copy-all-hashtags");
      if (copyAllBtn && !copyAllBtn.dataset.bound) {
        copyAllBtn.dataset.bound = "1";
        copyAllBtn.addEventListener("click", async () => {
          const text = tags.map((h) => h.tag).join("\n");
          if (!text) return;
          await navigator.clipboard.writeText(text);
          toast("Copied all 16 LinkedIn hashtags!", "success");
        });
      }
    }
  } catch {
    // non-fatal
  }
}

async function refreshSearchPluginStatus() {
  if (!state.user) return;
  try {
    const cfg = await authedApi("/api/discover/search-config");
    const badge = $("search-plugin-badge");
    if (cfg.searchConfigured) {
      badge.textContent = `Active (${cfg.searchProvider})`;
      badge.className = "status-chip applied";
      if ($("select-search-provider")) $("select-search-provider").value = cfg.searchProvider;
    } else {
      badge.textContent = "Setup Key";
      badge.className = "status-chip pending_review";
    }
  } catch {
    // ignore
  }
}

function bindDiscoverEvents() {
  $("btn-scan-ats-radar")?.addEventListener("click", async () => {
    const btn = $("btn-scan-ats-radar");
    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = "Scanning 12 Live Boards...";
    try {
      const res = await authedApi("/api/discover/ats-scan", { method: "POST" });
      const noEmailNote = res.skippedNoEmail ? ` (${res.skippedNoEmail} website-only skipped)` : "";
      const msg = `Scanned ${res.boardsScanned} boards: ${res.imported} recruiter-email job(s) found${noEmailNote}.`;
      toast(msg, "success");
      if (res.imported > 0) {
        sendLocalPhoneNotification("ApplyFlow Live Radar", msg);
        switchTab("queue");
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  $("btn-save-search-plugin")?.addEventListener("click", async () => {
    const btn = $("btn-save-search-plugin");
    btn.disabled = true;
    try {
      const provider = $("select-search-provider").value;
      const apiKey = $("input-search-apikey").value.trim();
      await authedApi("/api/discover/search-config", {
        method: "POST",
        body: { provider, apiKey },
      });
      $("input-search-apikey").value = "";
      toast(`Saved ${provider} search key! Tap "Scan & Auto-Apply #hiring" now.`, "success");
      await refreshSearchPluginStatus();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-run-web-scan")?.addEventListener("click", async () => {
    const btn = $("btn-run-web-scan");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Scanning & Deep-Extracting...";
    try {
      const customQuery = $("input-custom-search-query").value.trim();
      const track = $("select-search-track")?.value || "all";
      const res = await authedApi("/api/discover/web-scan", {
        method: "POST",
        body: { customQuery, track },
      });
      const autoNote = res.autoApplied ? `, ${res.autoApplied} drafted/sent (${res.mode})` : "";
      const deepNote = res.enrichedCount ? `, ${res.enrichedCount} deep-extracted` : "";
      const noEmailNote = res.skippedNoEmail ? `, ${res.skippedNoEmail} no-email skipped` : "";
      const msg = `Scanned ${res.totalFound} post(s) across ${res.queriesRun || 1} track(s)${deepNote}: ${res.imported} recruiter-email match(es)${autoNote}${noEmailNote}.`;
      const resultBox = $("web-scan-result");
      if (resultBox) {
        resultBox.innerHTML = `<strong>Last Scan Effectiveness:</strong> ${escapeHtml(String(res.totalFound || 0))} posts scanned · <strong>${escapeHtml(String(res.enrichedCount || 0))}</strong> deep-extracted · <strong>${escapeHtml(String(res.imported || 0))}</strong> recruiter emails matched · <strong>${escapeHtml(String(res.autoApplied || 0))}</strong> ${escapeHtml(res.mode || "draft")}ed · ${escapeHtml(String(res.skippedNoEmail || 0))} no-email skipped · ${escapeHtml(String(res.blockedSpam || 0))} spam/avoid blocked.`;
        resultBox.classList.remove("hidden");
      }
      toast(msg, "success");
      if (res.imported > 0) {
        sendLocalPhoneNotification("ApplyFlow #hiring Posts", msg);
        switchTab("queue");
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });
}

async function refreshScreeningAnswers() {
  if (!state.user) return;
  try {
    const data = await authedApi("/api/profile/screening");
    state.screening = { ...DEFAULT_SCREENING, ...data };
    try {
      localStorage.setItem("applyflow_screening_answers", JSON.stringify(state.screening));
    } catch {
      // ignore
    }
    renderResumeTab();
  } catch {
    // non-fatal
  }
}

function shortModelLabel(modelId) {
  const m = String(modelId || "gemini-helium").toLowerCase();
  if (m.includes("carbon")) return "Gemini 4 Carbon";
  if (m.includes("neon")) return "Gemini 4 Neon";
  if (m.includes("hydrogen")) return "Gemini 4 Hydrogen";
  if (m.includes("3.8")) return "Gemini 3.8 Flash";
  return "Gemini 4 Helium";
}

function updateGeminiBadgeUi() {
  const btn = $("btn-qa-gemini-toggle");
  const modelSel = $("select-gemini-model");
  const hrBadge = $("hr-model-badge");
  const aiChatSel = $("ai-chat-model");
  const aiChatBadge = $("ai-chat-model-badge");
  const aiKeyBtn = $("btn-ai-toggle-key");
  const activeModel = state.geminiModel || "gemini-helium";
  if (modelSel && [...modelSel.options].some((o) => o.value === activeModel)) {
    modelSel.value = activeModel;
  }
  if (aiChatSel && [...aiChatSel.options].some((o) => o.value === activeModel)) {
    aiChatSel.value = activeModel;
  }
  if (hrBadge) {
    hrBadge.textContent = state.geminiConfigured ? shortModelLabel(activeModel) : "Connect AI Key";
    hrBadge.className = `status-chip ${state.geminiConfigured ? "applied" : "pending_review"}`;
  }
  if (aiChatBadge) {
    aiChatBadge.textContent = state.geminiConfigured ? shortModelLabel(activeModel) : "Connect Key";
    aiChatBadge.className = `status-chip ${state.geminiConfigured ? "applied" : "pending_review"}`;
  }
  if (aiKeyBtn) {
    aiKeyBtn.textContent = state.geminiConfigured ? "Key ✓" : "Connect Key";
  }
  if (!btn) return;
  if (state.geminiConfigured) {
    btn.textContent = `✨ ${shortModelLabel(activeModel)}`;
    btn.style.borderColor = "var(--accent-border)";
    btn.style.background = "var(--accent-soft)";
    btn.style.color = "var(--accent)";
  } else {
    btn.textContent = "✨ Gemini 4 AI";
    btn.style.borderColor = "";
    btn.style.background = "";
    btn.style.color = "";
  }
}

async function refreshGeminiStatus() {
  if (!state.user) return;
  try {
    const data = await authedApi("/api/ai/gemini-config");
    state.geminiConfigured = Boolean(data?.geminiConfigured);
    state.geminiModel = data?.model || "gemini-helium";
    updateGeminiBadgeUi();
  } catch {
    // non-fatal
  }
}

/* --- Mobile Install Prompt (Android 1-Tap & iOS Safari Guide) --- */
let deferredInstallPrompt = null;

function setupInstallPrompt() {
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) return;

  const banner = $("install-app-banner");
  const installBtn = $("btn-install-app");
  const sub = $("install-banner-sub");
  const dismissBtn = $("btn-dismiss-install");

  dismissBtn?.addEventListener("click", () => banner.classList.add("hidden"));

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    sub.textContent = "Tap Install App to add ApplyFlow to your phone.";
    installBtn.textContent = "Install App";
    banner.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    banner.classList.add("hidden");
    toast("ApplyFlow installed on your phone!", "success");
  });

  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isIos) {
    sub.textContent = "Tap Share (↑) → Add to Home Screen.";
    installBtn.textContent = "How to Install";
    banner.classList.remove("hidden");
  }

  installBtn?.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice?.outcome === "accepted") {
        banner.classList.add("hidden");
      }
      deferredInstallPrompt = null;
    } else if (isIos) {
      toast("In Safari: tap the Share button (↑) at the bottom, then 'Add to Home Screen'.", "info");
    } else {
      toast("In Chrome: tap the ⋮ menu (top-right) → 'Install app' or 'Add to Home screen'.", "info");
    }
  });
}

async function refreshProcurementResume() {
  if (!state.user) return;
  try {
    const data = await authedApi("/api/resume/procurement");
    if (data && data.contact) {
      state.procurementResume = data;
      renderResumeTab();
    }
  } catch {
    // fallback to built-in PROCUREMENT_MASTER_RESUME
  }
}

/* --- Automatic Threaded Follow-Ups UI & Background Check --- */
function formatShortDate(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return String(iso).slice(0, 10);
  }
}

function renderFollowUps() {
  const s = state.followUpSettings || {};
  const badge = $("fu-status-badge");
  if (badge) {
    badge.textContent = s.followUpEnabled !== false ? `Active · Day ${s.followUpDay1 || 3}${Number(s.followUpMaxSteps || 2) > 1 ? ` & ${s.followUpDay2 || 7}` : ""}` : "Paused";
    badge.className = `status-chip ${s.followUpEnabled !== false ? "applied" : "skipped"}`;
  }
  if ($("set-fu-enabled")) $("set-fu-enabled").checked = s.followUpEnabled !== false;
  if ($("set-fu-day1")) $("set-fu-day1").value = String(s.followUpDay1 || 3);
  if ($("set-fu-day2")) $("set-fu-day2").value = String(s.followUpDay2 || 7);
  if ($("set-fu-steps")) $("set-fu-steps").value = String(s.followUpMaxSteps || 2);
  if ($("set-fu-mode")) $("set-fu-mode").value = s.followUpMode === "draft" ? "draft" : "send";

  const st = state.followUpStats || {};
  if ($("fu-stat-scheduled")) $("fu-stat-scheduled").textContent = String(st.scheduled || 0);
  if ($("fu-stat-replied")) $("fu-stat-replied").textContent = String(st.replied || 0);
  if ($("fu-stat-sent")) $("fu-stat-sent").textContent = String(st.sentTotal || 0);

  const list = $("followups-list");
  if (!list) return;
  if (!state.user) {
    list.innerHTML = `<div class="note-box">Sign in with Google to view automatic follow-ups scheduled for your sent applications.</div>`;
    return;
  }
  if (!state.followUps.length) {
    list.innerHTML = `<div class="note-box">No sent emails enrolled yet. The moment you send any live application email, ApplyFlow automatically schedules Day ${s.followUpDay1 || 3} &amp; Day ${s.followUpDay2 || 7} threaded follow-ups here!</div>`;
    return;
  }

  list.innerHTML = state.followUps
    .map((fu) => {
      const chipMap = {
        scheduled: { cls: "pending_review", label: `Scheduled · #${Number(fu.step || 0) + 1}` },
        replied: { cls: "applied", label: "Replied ✓ Stopped" },
        completed: { cls: "applied", label: `Done (${fu.step}/${fu.maxSteps})` },
        cancelled: { cls: "skipped", label: "Cancelled" },
        bounced: { cls: "skipped", label: "Bounced" },
      };
      const chip = chipMap[fu.status] || { cls: "pending_review", label: fu.status };
      const dueStr = fu.status === "scheduled" && fu.nextFollowUpAt ? ` · Next: ${formatShortDate(fu.nextFollowUpAt)}` : "";
      const sentStr = fu.sentAt ? `Sent ${formatShortDate(fu.sentAt)}` : "";
      const actions =
        fu.status === "scheduled"
          ? `<div class="quick-actions" style="margin-top:8px;margin-bottom:0;">
               <button type="button" class="btn btn-sm btn-secondary" data-fu-preview="${escapeHtml(fu.id)}">👁 Preview / Edit</button>
               <button type="button" class="btn btn-sm btn-primary flex-1" data-fu-send="${escapeHtml(fu.id)}">Send #${Number(fu.step || 0) + 1} Now</button>
               <button type="button" class="btn btn-sm btn-secondary" data-fu-cancel="${escapeHtml(fu.id)}">Cancel</button>
             </div>
             <div id="fu-edit-${escapeHtml(fu.id)}" class="hidden" style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border-strong);">
               <div class="field" style="margin-bottom:6px;">
                 <label style="font-size:11px;">Follow-Up Subject</label>
                 <input id="fu-edit-subj-${escapeHtml(fu.id)}" type="text" />
               </div>
               <div class="field" style="margin-bottom:6px;">
                 <label style="font-size:11px;">Follow-Up Message (Editable)</label>
                 <textarea id="fu-edit-body-${escapeHtml(fu.id)}" rows="5"></textarea>
               </div>
               <div class="quick-actions" style="margin:0;">
                 <button type="button" class="btn btn-sm btn-primary flex-1" data-fu-save-edit="${escapeHtml(fu.id)}">Save Custom Message</button>
                 <button type="button" class="btn btn-sm btn-secondary" data-fu-close-edit="${escapeHtml(fu.id)}">Close</button>
               </div>
             </div>`
          : fu.status === "cancelled"
          ? `<div class="quick-actions" style="margin-top:8px;margin-bottom:0;">
               <button type="button" class="btn btn-sm btn-secondary flex-1" data-fu-resume="${escapeHtml(fu.id)}">Resume Auto Follow-Up</button>
             </div>`
          : "";

      return `
        <div class="alert-copy-row">
          <div class="alert-copy-head">
            <strong style="font-size:13px;">${escapeHtml(fu.title)}</strong>
            <span class="status-chip ${chip.cls}">${escapeHtml(chip.label)}</span>
          </div>
          <div style="font-size:12px;color:var(--muted);margin:3px 0;">
            ${escapeHtml(fu.company)} · <code>${escapeHtml(fu.recipient)}</code>
          </div>
          <div style="font-size:11px;color:var(--muted);">
            ${escapeHtml(sentStr)}${escapeHtml(dueStr)}
          </div>
          <p class="hint" style="margin:5px 0 0;">${escapeHtml(fu.statusNote || "")}</p>
          ${actions}
        </div>
      `;
    })
    .join("");
}

async function refreshFollowUps() {
  if (!state.user) return;
  try {
    const data = await authedApi("/api/followups");
    if (data?.settings) state.followUpSettings = data.settings;
    state.followUps = Array.isArray(data?.followUps) ? data.followUps : [];
    state.followUpStats = data?.stats || { scheduled: 0, sentTotal: 0, replied: 0, completed: 0 };
    state.followUpCronUrl = data?.cronUrl || "";
    renderFollowUps();
  } catch {
    // non-fatal
  }
}

async function autoProcessDueFollowUpsBackground() {
  if (!state.user) return;
  try {
    // Zero network/IMAP overhead on app open if no scheduled follow-ups are actually due yet!
    const nowMs = Date.now();
    const hasDue = (state.followUps || []).some(
      (f) => f.status === "scheduled" && (Date.parse(f.nextFollowUpAt || "") || Number.MAX_SAFE_INTEGER) <= nowMs
    );
    if (!hasDue) return;

    const key = "applyflow_last_fu_auto_check";
    const lastMs = Number(localStorage.getItem(key) || 0);
    if (nowMs - lastMs < 30 * 60 * 1000) return;
    localStorage.setItem(key, String(nowMs));

    setTimeout(async () => {
      try {
        const res = await authedApi("/api/followups/process", {
          method: "POST",
          body: { background: true },
        });
        if (res && (res.sent > 0 || res.drafts > 0 || res.repliesStopped > 0)) {
          const parts = [];
          if (res.sent > 0) parts.push(`${res.sent} threaded follow-up(s) sent`);
          if (res.drafts > 0) parts.push(`${res.drafts} follow-up draft(s) saved`);
          if (res.repliesStopped > 0) parts.push(`${res.repliesStopped} stopped (recruiter replied!)`);
          toast(`Auto Follow-Ups: ${parts.join(" · ")}`, "success");
          sendLocalPhoneNotification("ApplyFlow Auto Follow-Ups", parts.join(" · "));
          await refreshFollowUps();
          refreshAnalytics();
        }
      } catch {
        // silent background check
      }
    }, 2000);
  } catch {
    // silent background check
  }
}

function bindFollowUpEvents() {
  $("btn-refresh-followups")?.addEventListener("click", async () => {
    await refreshFollowUps();
    refreshAnalytics();
    toast("Follow-ups refreshed.", "info");
  });

  $("btn-process-followups")?.addEventListener("click", async () => {
    if (!state.user) return toast("Sign in first.", "error");
    const btn = $("btn-process-followups");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Checking Replies & Sending Due...";
    try {
      const res = await authedApi("/api/followups/process", { method: "POST" });
      await refreshFollowUps();
      refreshAnalytics();
      if (res.skipped === "inbox_not_connected") {
        toast("Connect your.email@gmail.com in Inbox tab first.", "error");
      } else if (res.sent > 0 || res.drafts > 0 || res.repliesStopped > 0) {
        toast(
          `Checked ${res.checked}: ${res.sent} sent, ${res.drafts} drafted, ${res.repliesStopped} stopped (replied)!`,
          "success"
        );
      } else {
        toast(`Checked ${res.checked} scheduled thread(s) — none due yet (recruiter replies verified).`, "info");
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $("btn-save-fu-rules")?.addEventListener("click", async () => {
    if (!state.user) return toast("Sign in first.", "error");
    const btn = $("btn-save-fu-rules");
    btn.disabled = true;
    try {
      const payload = {
        followUpEnabled: Boolean($("set-fu-enabled")?.checked),
        followUpDay1: Number($("set-fu-day1")?.value || 3),
        followUpDay2: Number($("set-fu-day2")?.value || 7),
        followUpMaxSteps: Number($("set-fu-steps")?.value || 2),
        followUpMode: $("set-fu-mode")?.value || "send",
      };
      const res = await authedApi("/api/followups/settings", { method: "POST", body: payload });
      if (res?.settings) state.followUpSettings = res.settings;
      await refreshFollowUps();
      toast(
        payload.followUpEnabled
          ? `Auto Follow-Ups saved: Day ${state.followUpSettings.followUpDay1}${state.followUpSettings.followUpMaxSteps > 1 ? ` & Day ${state.followUpSettings.followUpDay2}` : ""} (${state.followUpSettings.followUpMode === "draft" ? "Gmail Draft" : "Live Threaded Reply"})!`
          : "Automatic follow-ups paused.",
        "success"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-copy-fu-cron")?.addEventListener("click", async () => {
    if (!state.followUpCronUrl) await refreshFollowUps();
    if (!state.followUpCronUrl) return toast("Sign in first to generate your private auto-trigger URL.", "error");
    await navigator.clipboard.writeText(state.followUpCronUrl);
    toast("Private 24/7 Auto Follow-Up URL copied!", "success");
  });

  $("followups-list")?.addEventListener("click", async (e) => {
    const previewBtn = e.target.closest("[data-fu-preview]");
    const saveEditBtn = e.target.closest("[data-fu-save-edit]");
    const closeEditBtn = e.target.closest("[data-fu-close-edit]");
    const sendBtn = e.target.closest("[data-fu-send]");
    const cancelBtn = e.target.closest("[data-fu-cancel]");
    const resumeBtn = e.target.closest("[data-fu-resume]");

    if (previewBtn) {
      const id = previewBtn.dataset.fuPreview;
      const box = $(`fu-edit-${id}`);
      if (box && !box.classList.contains("hidden")) {
        box.classList.add("hidden");
        return;
      }
      const orig = previewBtn.textContent;
      previewBtn.disabled = true;
      previewBtn.textContent = "Loading...";
      try {
        const res = await authedApi(`/api/followups/${id}/preview`);
        if ($(`fu-edit-subj-${id}`)) $(`fu-edit-subj-${id}`).value = res.subject || "";
        if ($(`fu-edit-body-${id}`)) $(`fu-edit-body-${id}`).value = res.body || "";
        box?.classList.remove("hidden");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        previewBtn.disabled = false;
        previewBtn.textContent = orig;
      }
    } else if (saveEditBtn) {
      const id = saveEditBtn.dataset.fuSaveEdit;
      const subject = ($(`fu-edit-subj-${id}`)?.value || "").trim();
      const body = ($(`fu-edit-body-${id}`)?.value || "").trim();
      if (body.length < 25) return toast("Follow-up message is too short.", "error");
      const orig = saveEditBtn.textContent;
      saveEditBtn.disabled = true;
      saveEditBtn.textContent = "Saving...";
      try {
        await authedApi(`/api/followups/${id}/edit`, { method: "POST", body: { subject, body } });
        toast("Custom follow-up saved! It will send automatically on schedule (or via Send Now).", "success");
        await refreshFollowUps();
      } catch (err) {
        toast(err.message, "error");
        saveEditBtn.disabled = false;
        saveEditBtn.textContent = orig;
      }
    } else if (closeEditBtn) {
      const id = closeEditBtn.dataset.fuCloseEdit;
      $(`fu-edit-${id}`)?.classList.add("hidden");
    } else if (sendBtn) {
      const id = sendBtn.dataset.fuSend;
      sendBtn.disabled = true;
      sendBtn.textContent = "Checking & Sending...";
      try {
        const res = await authedApi(`/api/followups/${id}/send-now`, { method: "POST" });
        toast(res.message || "Follow-up processed!", "success");
        await refreshFollowUps();
        refreshAnalytics();
      } catch (err) {
        toast(err.message, "error");
        sendBtn.disabled = false;
        sendBtn.textContent = "Send Follow-Up Now";
      }
    } else if (cancelBtn) {
      const id = cancelBtn.dataset.fuCancel;
      cancelBtn.disabled = true;
      try {
        await authedApi(`/api/followups/${id}/cancel`, { method: "POST" });
        toast("Follow-up cancelled.", "info");
        await refreshFollowUps();
        refreshAnalytics();
      } catch (err) {
        toast(err.message, "error");
        cancelBtn.disabled = false;
      }
    } else if (resumeBtn) {
      const id = resumeBtn.dataset.fuResume;
      resumeBtn.disabled = true;
      try {
        await authedApi(`/api/followups/${id}/resume`, { method: "POST" });
        toast("Follow-up resumed!", "success");
        await refreshFollowUps();
        refreshAnalytics();
      } catch (err) {
        toast(err.message, "error");
        resumeBtn.disabled = false;
      }
    }
  });
}

/* --- Live Recruiter Replies Inbox (1-Tap Humanized Replying) --- */
function renderRecruiterReplies(items, connected = true) {
  const list = $("replies-list");
  if (!list) return;
  if (!state.user) {
    list.innerHTML = `<p class="hint" style="margin:0;">Sign in with Google to check live recruiter replies from your dedicated inbox.</p>`;
    return;
  }
  if (!connected) {
    list.innerHTML = `<p class="hint" style="margin:0;">Connect <code>your.email@gmail.com</code> in the <strong>Inbox</strong> tab first.</p>`;
    return;
  }
  const arr = Array.isArray(items) ? items : [];
  if (arr.length === 0) {
    list.innerHTML = `<p class="hint" style="margin:0;">No human recruiter replies loaded yet. Tap <strong>Check Replies</strong> to scan your inbox for HR &amp; interview responses.</p>`;
    return;
  }
  list.innerHTML = arr
    .map((r, idx) => {
      const matchedBadge = r.matchedTitle
        ? `<span class="status-chip applied">${escapeHtml(r.matchedTitle)}${r.matchedCompany ? ` @ ${escapeHtml(r.matchedCompany)}` : ""}</span>`
        : `<span class="status-chip pending_review">Recruiter Email</span>`;
      return `
        <div class="alert-copy-row">
          <div class="alert-copy-head">
            <strong style="font-size:13px;">${escapeHtml(r.fromName || r.fromEmail)}</strong>
            ${matchedBadge}
          </div>
          <div style="font-size:11px;color:var(--muted);margin:2px 0;">
            <code>${escapeHtml(r.fromEmail)}</code> · ${escapeHtml(formatShortDate(r.date))}
          </div>
          <div style="font-size:12px;font-weight:600;margin:4px 0 2px;">${escapeHtml(r.subject)}</div>
          <p class="hint" style="margin:0 0 8px;">${escapeHtml(r.snippet || "")}</p>
          <button type="button" class="btn btn-sm btn-primary btn-block" data-reply-draft="${idx}">✨ Draft Humanized Reply</button>
        </div>
      `;
    })
    .join("");
}

async function loadRecruiterReplies() {
  if (!state.user) return toast("Sign in with Google first.", "error");
  const btn = $("btn-load-replies");
  const orig = btn?.textContent || "Check Replies";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Scanning Inbox...";
  }
  try {
    const res = await authedApi("/api/inbox/replies");
    state.recruiterReplies = Array.isArray(res?.replies) ? res.replies : [];
    renderRecruiterReplies(state.recruiterReplies, res?.connected !== false);
    if (res?.connected === false) {
      toast("Connect your.email@gmail.com in Inbox tab first.", "error");
    } else if (state.recruiterReplies.length > 0) {
      toast(`Found ${state.recruiterReplies.length} recruiter reply message(s)!`, "success");
    } else {
      toast("Inbox scanned — no new human recruiter replies found yet.", "info");
    }
  } catch (err) {
    toast(err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }
}

/* --- Application Performance & Reply Analytics --- */
function renderAnalytics(data) {
  const rateEl = $("an-reply-rate");
  const atsEl = $("an-avg-ats");
  const appliedEl = $("an-total-applied");
  const tracksEl = $("analytics-tracks");
  const stagesEl = $("analytics-stages");
  if (!rateEl || !tracksEl) return;

  if (!data || !data.overall) {
    rateEl.textContent = "0%";
    if (atsEl) atsEl.textContent = "0%";
    if (appliedEl) appliedEl.textContent = "0";
    tracksEl.innerHTML = `<p class="hint" style="margin:0;">Apply to jobs to track reply rates &amp; ATS performance by resume track.</p>`;
    if (stagesEl) stagesEl.textContent = "";
    return;
  }

  const ov = data.overall;
  rateEl.textContent = `${ov.replyRatePct || 0}%`;
  if (atsEl) atsEl.textContent = `${ov.avgAtsScore || 0}%`;
  if (appliedEl) appliedEl.textContent = String(ov.applied || 0);

  const trackRows = Array.isArray(data.tracks) ? data.tracks : [];
  tracksEl.innerHTML = trackRows
    .map((t) => {
      const pct = Math.min(100, Math.max(0, Number(t.replyRatePct || 0)));
      return `
        <div class="alert-copy-row" style="padding:8px 10px;">
          <div class="alert-copy-head" style="margin-bottom:4px;">
            <strong style="font-size:12px;">${escapeHtml(t.label)}</strong>
            <span class="mono" style="font-size:12px;font-weight:700;color:var(--accent);">${pct}% reply</span>
          </div>
          <div style="height:6px;background:var(--surface-2,rgba(0,0,0,0.08));border-radius:999px;overflow:hidden;margin-bottom:5px;">
            <div style="height:100%;width:${pct}%;background:var(--accent);border-radius:999px;"></div>
          </div>
          <div style="font-size:11px;color:var(--muted);">
            Applied: <strong>${t.applied}</strong> · Drafts: <strong>${t.drafts}</strong> · Replies: <strong>${t.replied}</strong>
          </div>
        </div>
      `;
    })
    .join("");

  if (stagesEl && data.stageReplies) {
    const st = data.stageReplies;
    stagesEl.textContent = `Replies by stage — Initial email: ${st.initial || 0} · Day 3 Follow-Up: ${st.day3 || 0} · Day 7 Follow-Up: ${st.day7 || 0} · Follow-ups sent: ${ov.followUpsSent || 0}`;
  }
}

async function refreshAnalytics() {
  if (!state.user) return;
  try {
    const data = await authedApi("/api/analytics");
    state.analytics = data;
    renderAnalytics(data);
  } catch {
    // non-fatal
  }
}

/* --- Gemini 4 Humanized Reply & Small-Detail Analyzer --- */
function populateHumanizeJobSelect() {
  const sel = $("hr-job-select");
  if (!sel) return;
  const prev = sel.value;
  const items = (state.jobs || []).slice(0, 40);
  sel.innerHTML = [
    `<option value="">General (Use Master Resumes + Screening Details)</option>`,
    ...items.map(
      (j) =>
        `<option value="${escapeHtml(j.id)}">${escapeHtml(j.title)} @ ${escapeHtml(j.company)}${j.applyEmail ? ` (${escapeHtml(j.applyEmail)})` : ""}</option>`
    ),
  ].join("");
  if (prev && items.some((j) => j.id === prev)) sel.value = prev;
}

function bindHumanizeReplyEvents() {
  let hrImageBase64 = "";
  let hrImageMime = "image/png";

  function clearHrScreenshot() {
    hrImageBase64 = "";
    hrImageMime = "image/png";
    if ($("hr-file-input")) $("hr-file-input").value = "";
    if ($("hr-thumb")) $("hr-thumb").removeAttribute("src");
    $("hr-img-preview")?.classList.add("hidden");
  }

  $("btn-hr-upload")?.addEventListener("click", () => {
    $("hr-file-input")?.click();
  });

  $("hr-file-input")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      return toast("Please choose a screenshot image (PNG/JPG/WEBP).", "error");
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!m) return toast("Could not read screenshot image.", "error");
      hrImageMime = m[1];
      hrImageBase64 = m[2];
      if ($("hr-thumb")) $("hr-thumb").src = dataUrl;
      $("hr-img-preview")?.classList.remove("hidden");
      toast("Screenshot attached — tap Analyze Small Details & Write Humanized Reply!", "success");
    };
    reader.readAsDataURL(file);
  });

  $("btn-hr-clear-img")?.addEventListener("click", clearHrScreenshot);

  $("btn-load-replies")?.addEventListener("click", loadRecruiterReplies);

  $("replies-list")?.addEventListener("click", (e) => {
    const draftBtn = e.target.closest("[data-reply-draft]");
    if (!draftBtn) return;
    const idx = Number(draftBtn.dataset.replyDraft);
    const reply = state.recruiterReplies?.[idx];
    if (!reply) return;
    clearHrScreenshot();
    if ($("hr-recruiter-msg")) {
      $("hr-recruiter-msg").value = `From: ${reply.fromName} <${reply.fromEmail}>\nSubject: ${reply.subject}\n\n${reply.fullText || reply.snippet || ""}`;
    }
    if ($("hr-reply-to")) $("hr-reply-to").value = reply.fromEmail || "";
    if ($("hr-reply-subject")) {
      $("hr-reply-subject").value = /^re:/i.test(reply.subject || "") ? reply.subject : `Re: ${reply.subject || ""}`;
    }
    if ($("hr-job-select") && reply.matchedJobId) {
      $("hr-job-select").value = reply.matchedJobId;
    }
    $("card-humanize-reply")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (state.geminiConfigured) {
      $("btn-hr-generate")?.click();
    } else {
      toast("Recruiter reply loaded into Analyzer — tap Analyze or connect Gemini key!", "info");
    }
  });

  $("btn-refresh-analytics")?.addEventListener("click", async () => {
    await refreshAnalytics();
    toast("Analytics refreshed.", "info");
  });

  $("hr-job-select")?.addEventListener("change", () => {
    const jobId = $("hr-job-select")?.value || "";
    const job = (state.jobs || []).find((j) => j.id === jobId);
    if (job) {
      if ($("hr-reply-to") && job.applyEmail) $("hr-reply-to").value = job.applyEmail;
      if ($("hr-reply-subject") && job.emailSubject) {
        $("hr-reply-subject").value = /^re:/i.test(job.emailSubject) ? job.emailSubject : `Re: ${job.emailSubject}`;
      }
    }
  });

  $("btn-hr-generate")?.addEventListener("click", async () => {
    if (!state.user) return toast("Sign in with Google first.", "error");
    const msg = ($("hr-recruiter-msg")?.value || "").trim();
    if (!msg && !hrImageBase64) {
      return toast("Paste a recruiter email/message or upload a 📷 screenshot first.", "error");
    }
    const btn = $("btn-hr-generate");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = `✨ ${shortModelLabel(state.geminiModel)} analyzing ${hrImageBase64 ? "screenshot & " : ""}small details...`;
    try {
      const jobId = $("hr-job-select")?.value || "";
      const userIntent = ($("hr-intent")?.value || "").trim();
      const tone = $("hr-tone")?.value || "warm_professional";
      const out = await authedApi("/api/ai/humanize-reply", {
        method: "POST",
        body: {
          recruiterMessage: msg,
          userIntent,
          jobId,
          tone,
          imageBase64: hrImageBase64,
          mimeType: hrImageMime,
        },
      });
      const detailsList = $("hr-details-list");
      if (detailsList) {
        const rows = [
          ...(out.smallDetailsSpotted || []).map((d) => `<li><strong>Detail:</strong> ${escapeHtml(d)}</li>`),
          out.resumeAlignmentCheck ? `<li><strong>Resume Check:</strong> ${escapeHtml(out.resumeAlignmentCheck)}</li>` : "",
          ...(out.quickTips || []).map((t) => `<li><strong>Tip:</strong> ${escapeHtml(t)}</li>`),
        ].filter(Boolean);
        detailsList.innerHTML = rows.join("") || "<li>Analyzed small details & verified against your resume.</li>";
      }
      if ($("hr-reply-subject") && out.suggestedSubject) $("hr-reply-subject").value = out.suggestedSubject;
      if ($("hr-reply-body")) $("hr-reply-body").value = out.humanizedReply || "";
      if ($("hr-model-badge") && out.modelUsed) $("hr-model-badge").textContent = shortModelLabel(out.modelUsed);
      const job = (state.jobs || []).find((j) => j.id === jobId);
      if ($("hr-reply-to") && !$("hr-reply-to").value.trim() && job?.applyEmail) {
        $("hr-reply-to").value = job.applyEmail;
      }
      $("hr-result-box")?.classList.remove("hidden");
      toast(`✨ Humanized reply ready (${shortModelLabel(out.modelUsed)})!`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $("btn-hr-copy")?.addEventListener("click", async () => {
    const body = ($("hr-reply-body")?.value || "").trim();
    if (!body) return toast("Generate a reply first.", "error");
    await navigator.clipboard.writeText(body);
    toast("Humanized reply copied!", "success");
  });

  async function sendOrDraftHumanizedReply(mode) {
    const to = ($("hr-reply-to")?.value || "").trim();
    const subject = ($("hr-reply-subject")?.value || "").trim();
    const body = ($("hr-reply-body")?.value || "").trim();
    if (!to || !body) return toast("Enter recruiter email and reply body first.", "error");
    if (mode === "send") {
      const ok = window.confirm(`Send this humanized reply LIVE from your.email@gmail.com to ${to}?`);
      if (!ok) return;
    }
    const btn = mode === "send" ? $("btn-hr-send") : $("btn-hr-draft");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = mode === "send" ? "Sending..." : "Saving...";
    try {
      const res = await authedApi("/api/ai/send-reply", {
        method: "POST",
        body: { to, subject, body, mode },
      });
      toast(
        res.mode === "send"
          ? `Humanized reply sent live to ${res.recipient}!`
          : `Humanized reply saved to Gmail Drafts for ${res.recipient}!`,
        "success"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  $("btn-hr-draft")?.addEventListener("click", () => sendOrDraftHumanizedReply("draft"));
  $("btn-hr-send")?.addEventListener("click", () => sendOrDraftHumanizedReply("send"));

  // 1-Tap Humanize & Small-Detail Polish inside Job Review Sheet
  $("btn-sheet-humanize")?.addEventListener("click", async () => {
    if (!state.user) return toast("Sign in with Google first.", "error");
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) return toast("Open a saved job card to humanize its draft.", "info");
    const btn = $("btn-sheet-humanize");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "✨ Humanizing...";
    try {
      const existingDraft = ($("sheet-body")?.value || job.emailBody || "").trim();
      const out = await authedApi("/api/ai/humanize-reply", {
        method: "POST",
        body: {
          existingDraft,
          jobId: job.id,
          userIntent:
            "Analyze every small detail in this JD (requested subject line, CTC/notice period/location asks, exact role & skills) and polish this application email so it sounds genuinely warm, natural, and human while matching Candidate_Resume.pdf.",
          tone: "warm_professional",
        },
      });
      if (out.suggestedSubject && $("sheet-subject")) $("sheet-subject").value = out.suggestedSubject;
      if (out.humanizedReply && $("sheet-body")) $("sheet-body").value = out.humanizedReply;
      const detailsSummary = (out.smallDetailsSpotted || []).slice(0, 2).join(" · ");
      toast(
        `✨ Polished by ${shortModelLabel(out.modelUsed)}${detailsSummary ? ` (${detailsSummary})` : ""}!`,
        "success"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
}

/* --- Interactive AI Conversation Studio (Gemini 4 Multi-Turn Tab) --- */
function populateAiChatContextSelect() {
  const sel = $("ai-chat-context");
  if (!sel) return;
  const prev = sel.value || "master:design";
  const items = (state.jobs || []).slice(0, 45);
  sel.innerHTML = [
    `<option value="master:design">Master Resume — Engineering Design &amp; Semiconductor</option>`,
    `<option value="master:procurement">Master Resume — Technical Procurement &amp; Operations</option>`,
    ...items.map(
      (j) =>
        `<option value="job:${escapeHtml(j.id)}">Job: ${escapeHtml(j.title)} @ ${escapeHtml(j.company)}${j.atsScoreAfter ? ` (${j.atsScoreAfter}% ATS)` : ""}</option>`
    ),
  ].join("");
  if ([...sel.options].some((o) => o.value === prev)) {
    sel.value = prev;
  }
}

function getSelectedAiChatContext() {
  const val = $("ai-chat-context")?.value || "master:design";
  if (val.startsWith("job:")) {
    const jobId = val.slice(4);
    const job = (state.jobs || []).find((j) => j.id === jobId) || null;
    return { mode: "job", jobId: job ? job.id : "", job, resumeTrack: "design" };
  }
  const track = val === "master:procurement" ? "procurement" : "design";
  return { mode: "master", jobId: "", job: null, resumeTrack: track };
}

function buildDirectGeminiContextPrompt() {
  const ctx = getSelectedAiChatContext();
  const resObj = ctx.job?.tailoredResume
    ? ctx.job.tailoredResume
    : ctx.resumeTrack === "procurement"
    ? state.procurementResume || PROCUREMENT_MASTER_RESUME
    : state.resume || DEFAULT_MASTER_RESUME;
  const expText = (resObj.experience || [])
    .map((e) => `- ${e.role} @ ${e.company} (${e.dates}): ${(e.bullets || []).slice(0, 3).join(" | ")}`)
    .join("\n");
  const skillsText = (resObj.skills || [])
    .map((g) => `${g.category}: ${(g.items || []).join(", ")}`)
    .join("\n");
  const s = state.screening || DEFAULT_SCREENING;
  const parts = [
    "Act as my personal career & resume editor + humanized recruiter reply writer for Your Name.",
    `Verified Details: 3.8 yrs exp | Current CTC: ${s.currentCtc || "8 LPA"} | Expected CTC: ${s.expectedCtc || "13-14 LPA"} | Notice: ${s.noticePeriod || "60 Days"} | Location: ${s.currentLocation || "Bengaluru, India"}`,
    "",
    "--- MY CURRENT RESUME ---",
    `Headline: ${resObj.contact?.headline || ""}`,
    `Summary: ${resObj.summary || ""}`,
    `Experience:\n${expText}`,
    `Skills:\n${skillsText}`,
  ];
  if (ctx.job) {
    parts.push(
      "",
      "--- ACTIVE JOB & EMAIL DRAFT ---",
      `Role: ${ctx.job.title} @ ${ctx.job.company} (${ctx.job.location || ""})`,
      `Recruiter Email: ${ctx.job.applyEmail || "(none)"}`,
      `Current Subject: ${ctx.job.emailSubject || ""}`,
      `Current Draft:\n${ctx.job.emailBody || ""}`,
      `Job Description:\n${String(ctx.job.rawJd || "").slice(0, 2200)}`
    );
  }
  parts.push("", "Please help me alter my resume, improve my email draft, or analyze & humanize a recruiter reply based on my next message:");
  return parts.join("\n");
}

function renderAiChatMessages() {
  const container = $("ai-chat-messages");
  if (!container) return;

  if (!state.aiChatHistory || state.aiChatHistory.length === 0) {
    const ctx = getSelectedAiChatContext();
    const ctxDesc = ctx.job
      ? `Active Job: <strong>${escapeHtml(ctx.job.title)} @ ${escapeHtml(ctx.job.company)}</strong>`
      : ctx.resumeTrack === "procurement"
      ? "Active Context: <strong>Technical Procurement &amp; Operations Master Resume</strong>"
      : "Active Context: <strong>Engineering Design &amp; Semiconductor Master Resume</strong>";
    container.innerHTML = `
      <div class="ai-msg assistant">
        <div class="ai-bubble">
          <div class="ai-msg-meta">
            <strong>✨ Gemini 4 Co-Pilot</strong>
            <span>Ready</span>
          </div>
          <div>Hi there! ${ctxDesc}.<br/><br/>Tell me what you'd like to change or paste/📷 screenshot any recruiter message:<br/>• <em>"Alter my summary and bullets to focus on Supplier Development &amp; RFx"</em><br/>• <em>"Make this mail draft shorter, warmer, and add 60 days notice + 13.5 LPA expected"</em><br/>• <em>"Analyze this HR screenshot and write a natural humanized reply"</em></div>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = state.aiChatHistory
    .map((msg, idx) => {
      if (msg.role === "user") {
        const thumbHtml = msg.thumbDataUrl
          ? `<img src="${msg.thumbDataUrl}" alt="Screenshot" style="max-width:160px;max-height:110px;border-radius:8px;margin-bottom:6px;display:block;border:1px solid rgba(255,255,255,0.35);" />`
          : "";
        return `
          <div class="ai-msg user">
            <div class="ai-bubble">${thumbHtml}${escapeHtml(msg.text || "(Screenshot attached)")}</div>
          </div>
        `;
      }

      const detailsHtml =
        (msg.smallDetailsSpotted && msg.smallDetailsSpotted.length > 0) || msg.resumeAlignmentCheck
          ? `<div class="changes-panel" style="margin:8px 0 0;">
               <span class="eyebrow">SMALL DETAILS &amp; RESUME CHECK</span>
               <ul>
                 ${(msg.smallDetailsSpotted || []).map((d) => `<li><strong>Detail:</strong> ${escapeHtml(d)}</li>`).join("")}
                 ${msg.resumeAlignmentCheck ? `<li><strong>Resume Match:</strong> ${escapeHtml(msg.resumeAlignmentCheck)}</li>` : ""}
               </ul>
             </div>`
          : "";

      let resumeCardHtml = "";
      if (msg.resumePatch) {
        const rp = msg.resumePatch;
        const atsPill = msg.estimatedAtsScore
          ? `<span class="status-chip applied">Est. ATS ${msg.estimatedAtsScore}%</span>`
          : `<span class="status-chip applied">Resume Update</span>`;
        const summaryList = (rp.changeSummary || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
        const previewLines = [
          rp.headline ? `<div style="font-size:11.5px;margin-top:4px;"><strong>New Headline:</strong> ${escapeHtml(rp.headline)}</div>` : "",
          rp.summary ? `<div style="font-size:11.5px;margin-top:4px;"><strong>New Summary:</strong> ${escapeHtml(rp.summary.slice(0, 240))}${rp.summary.length > 240 ? "…" : ""}</div>` : "",
        ].join("");
        const appliedLabel = msg.resumeApplied
          ? `✅ Applied${msg.appliedAtsScore ? ` (ATS ${msg.appliedAtsScore}%)` : ""}`
          : "✅ Apply to Resume & Rebuild PDF";
        resumeCardHtml = `
          <div class="ai-action-card">
            <div class="alert-copy-head">
              <strong style="font-size:12px;">📄 Proposed Resume Alterations</strong>
              ${atsPill}
            </div>
            ${summaryList ? `<ul style="margin:4px 0 4px;padding-left:16px;font-size:12px;">${summaryList}</ul>` : ""}
            ${previewLines}
            <div class="quick-actions" style="margin-top:8px;margin-bottom:0;">
              <button type="button" class="btn btn-sm btn-primary flex-1" data-ai-apply-resume="${idx}" ${msg.resumeApplied ? "disabled" : ""}>${appliedLabel}</button>
              <button type="button" class="btn btn-sm btn-secondary" data-ai-open-pdf="${idx}">PDF ↗</button>
            </div>
          </div>
        `;
      }

      let emailCardHtml = "";
      if (msg.emailUpdate) {
        const eu = msg.emailUpdate;
        const hasJob = Boolean(msg.jobId);
        emailCardHtml = `
          <div class="ai-action-card">
            <div class="alert-copy-head">
              <strong style="font-size:12px;">✉️ ${eu.isReply ? "Humanized Recruiter Reply" : "Updated Mail Draft"}</strong>
              <span class="status-chip pending_review">Editable</span>
            </div>
            <div class="field">
              <label>To (Recruiter Email)</label>
              <input id="ai-email-to-${idx}" type="email" value="${escapeHtml(eu.to || "")}" placeholder="recruiter@company.com" />
            </div>
            <div class="field">
              <label>Subject</label>
              <input id="ai-email-subj-${idx}" type="text" value="${escapeHtml(eu.subject || "")}" />
            </div>
            <div class="field">
              <label>Message Body</label>
              <textarea id="ai-email-body-${idx}" rows="6">${escapeHtml(eu.body || "")}</textarea>
            </div>
            <div class="quick-actions" style="margin-top:6px;margin-bottom:0;flex-wrap:wrap;">
              ${hasJob ? `<button type="button" class="btn btn-sm btn-secondary flex-1" data-ai-email-action="save_job" data-ai-idx="${idx}">✅ Save to Job</button>` : ""}
              <button type="button" class="btn btn-sm btn-secondary" data-ai-email-action="copy" data-ai-idx="${idx}">Copy</button>
              <button type="button" class="btn btn-sm btn-secondary flex-1" data-ai-email-action="draft" data-ai-idx="${idx}">Gmail Draft</button>
              <button type="button" class="btn btn-sm btn-primary flex-1" data-ai-email-action="send" data-ai-idx="${idx}">Send Live</button>
            </div>
          </div>
        `;
      }

      const suggestHtml =
        Array.isArray(msg.quickSuggestions) && msg.quickSuggestions.length > 0 && idx === state.aiChatHistory.length - 1
          ? `<div class="chip-wrap" style="margin-top:8px;">
               ${msg.quickSuggestions
                 .map((q) => `<button type="button" class="qf-chip" data-ai-suggest="${escapeHtml(q)}">${escapeHtml(q)}</button>`)
                 .join("")}
             </div>`
          : "";

      return `
        <div class="ai-msg assistant">
          <div class="ai-bubble">
            <div class="ai-msg-meta">
              <strong>✨ ${escapeHtml(shortModelLabel(msg.modelUsed || state.geminiModel))}</strong>
              <span>${escapeHtml(msg.time || "")}</span>
            </div>
            <div>${escapeHtml(msg.text || "")}</div>
            ${detailsHtml}
            ${resumeCardHtml}
            ${emailCardHtml}
            ${suggestHtml}
          </div>
        </div>
      `;
    })
    .join("");

  const last = container.lastElementChild;
  if (last) last.scrollIntoView({ behavior: "smooth", block: "end" });
}

function openAiChatWithJob(jobId, prefillText = "") {
  populateAiChatContextSelect();
  const sel = $("ai-chat-context");
  if (sel && jobId && [...sel.options].some((o) => o.value === `job:${jobId}`)) {
    sel.value = `job:${jobId}`;
  }
  switchTab("ai");
  renderAiChatMessages();
  if (prefillText && $("ai-chat-input")) {
    $("ai-chat-input").value = prefillText;
    $("ai-chat-input").focus();
  }
}

function bindAiChatEvents() {
  let chatImageBase64 = "";
  let chatImageMime = "image/png";
  let chatImageThumb = "";

  function clearChatImage() {
    chatImageBase64 = "";
    chatImageMime = "image/png";
    chatImageThumb = "";
    if ($("ai-chat-file")) $("ai-chat-file").value = "";
    if ($("ai-chat-thumb")) $("ai-chat-thumb").removeAttribute("src");
    $("ai-chat-img-preview")?.classList.add("hidden");
  }

  // Refresh context options whenever AI Chat tab is tapped
  document.querySelector('[data-tab="ai"]')?.addEventListener("click", () => {
    populateAiChatContextSelect();
    renderAiChatMessages();
  });

  $("ai-chat-context")?.addEventListener("change", () => {
    renderAiChatMessages();
  });

  // Direct Copy Context + Open Gemini AI link
  $("btn-ai-copy-open-gemini")?.addEventListener("click", async () => {
    const promptText = buildDirectGeminiContextPrompt();
    try {
      await navigator.clipboard.writeText(promptText);
      toast("Resume, JD & draft copied! Paste directly into Gemini AI.", "success");
    } catch {
      toast("Opening Gemini AI — copy your context from the app if needed.", "info");
    }
    window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
  });

  // Inline Gemini Key Connect / Save inside AI Chat Tab
  $("btn-ai-toggle-key")?.addEventListener("click", () => {
    $("ai-chat-key-box")?.classList.toggle("hidden");
  });

  $("btn-ai-chat-save-key")?.addEventListener("click", async () => {
    if (!state.user) return toast("Sign in with Google first.", "error");
    const key = ($("ai-chat-key-input")?.value || "").trim();
    if (!key) return toast("Paste your Gemini API key (starts with AIza...).", "error");
    const btn = $("btn-ai-chat-save-key");
    btn.disabled = true;
    btn.textContent = "Verifying...";
    try {
      const model = $("ai-chat-model")?.value || state.geminiModel || "gemini-helium";
      const res = await authedApi("/api/ai/gemini-config", {
        method: "POST",
        body: { geminiApiKey: key, model },
      });
      state.geminiConfigured = true;
      state.geminiModel = res.model || model;
      if ($("ai-chat-key-input")) $("ai-chat-key-input").value = "";
      $("ai-chat-key-box")?.classList.add("hidden");
      updateGeminiBadgeUi();
      toast(`✨ Connected ${shortModelLabel(state.geminiModel)}!`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Save";
    }
  });

  // Inline Gemini Model Switcher inside AI Chat Tab
  $("ai-chat-model")?.addEventListener("change", async () => {
    const chosen = $("ai-chat-model")?.value || "gemini-helium";
    state.geminiModel = chosen;
    updateGeminiBadgeUi();
    if (state.user && state.geminiConfigured) {
      try {
        await authedApi("/api/ai/gemini-config", { method: "POST", body: { model: chosen } });
        toast(`Switched AI model to ${shortModelLabel(chosen)}!`, "success");
      } catch (err) {
        toast(err.message, "error");
      }
    }
  });

  $("btn-ai-chat-clear")?.addEventListener("click", () => {
    state.aiChatHistory = [];
    clearChatImage();
    renderAiChatMessages();
    toast("Started a fresh AI conversation.", "info");
  });

  $("btn-ai-chat-shot")?.addEventListener("click", () => {
    $("ai-chat-file")?.click();
  });

  $("ai-chat-file")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast("Choose an image screenshot (PNG/JPG/WEBP).", "error");
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!m) return toast("Could not read screenshot image.", "error");
      chatImageMime = m[1];
      chatImageBase64 = m[2];
      chatImageThumb = dataUrl;
      if ($("ai-chat-thumb")) $("ai-chat-thumb").src = dataUrl;
      $("ai-chat-img-preview")?.classList.remove("hidden");
      toast("Screenshot attached to chat!", "success");
    };
    reader.readAsDataURL(file);
  });

  $("btn-ai-chat-clear-img")?.addEventListener("click", clearChatImage);

  async function sendAiChatMessage(overridePrompt = "") {
    if (!state.user) return toast("Sign in with Google first.", "error");
    const inputEl = $("ai-chat-input");
    const text = (overridePrompt || inputEl?.value || "").trim();
    if (!text && !chatImageBase64) {
      return toast("Type an instruction or attach a screenshot first.", "error");
    }

    const ctx = getSelectedAiChatContext();
    const imgB64 = chatImageBase64;
    const imgMime = chatImageMime;
    const imgThumb = chatImageThumb;

    const historyForApi = (state.aiChatHistory || []).slice(-8).map((m) => ({
      role: m.role,
      text: m.text || "",
    }));

    state.aiChatHistory.push({
      role: "user",
      text: text || "Analyze this screenshot and draft the best response / edits.",
      thumbDataUrl: imgThumb,
    });
    if (inputEl && !overridePrompt) inputEl.value = "";
    clearChatImage();

    // Add live thinking placeholder
    const thinkingIdx = state.aiChatHistory.length;
    state.aiChatHistory.push({
      role: "assistant",
      text: `✨ ${shortModelLabel(state.geminiModel)} is analyzing your resume, draft & small details...`,
      modelUsed: state.geminiModel,
      time: "...",
    });
    renderAiChatMessages();

    const sendBtn = $("btn-ai-chat-send");
    if (sendBtn) sendBtn.disabled = true;

    try {
      const out = await authedApi("/api/ai/chat", {
        method: "POST",
        body: {
          message: text,
          history: historyForApi,
          jobId: ctx.jobId,
          resumeTrack: ctx.resumeTrack,
          imageBase64: imgB64,
          mimeType: imgMime,
          tone: $("ai-chat-tone")?.value || "warm_professional",
          modelOverride: $("ai-chat-model")?.value || state.geminiModel || "gemini-helium",
        },
      });
      const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      state.aiChatHistory[thinkingIdx] = {
        role: "assistant",
        text: out.assistantReply || "Done!",
        smallDetailsSpotted: out.smallDetailsSpotted || [],
        resumeAlignmentCheck: out.resumeAlignmentCheck || "",
        resumePatch: out.resumePatch || null,
        estimatedAtsScore: out.estimatedAtsScore || null,
        emailUpdate: out.emailUpdate || null,
        quickSuggestions: out.quickSuggestions || [],
        modelUsed: out.modelUsed || state.geminiModel,
        jobId: out.jobId || ctx.jobId,
        resumeTrack: out.resumeTrack || ctx.resumeTrack,
        resumeApplied: false,
        time: nowTime,
      };
      renderAiChatMessages();
    } catch (err) {
      state.aiChatHistory[thinkingIdx] = {
        role: "assistant",
        text: `Could not complete request: ${err.message}`,
        modelUsed: state.geminiModel,
        time: "Error",
      };
      renderAiChatMessages();
      toast(err.message, "error");
    } finally {
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  $("btn-ai-chat-send")?.addEventListener("click", () => sendAiChatMessage());

  $("ai-chat-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendAiChatMessage();
    }
  });

  $("ai-quick-prompts")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-ai-prompt]");
    if (!chip) return;
    const prompt = chip.dataset.aiPrompt || "";
    if (!prompt) return;
    sendAiChatMessage(prompt);
  });

  // Delegated actions inside chat bubbles (Apply Resume, Open PDF, Apply/Copy/Draft/Send Email, Follow-up Suggestions)
  $("ai-chat-messages")?.addEventListener("click", async (e) => {
    const applyResBtn = e.target.closest("[data-ai-apply-resume]");
    const openPdfBtn = e.target.closest("[data-ai-open-pdf]");
    const emailActBtn = e.target.closest("[data-ai-email-action]");
    const suggestBtn = e.target.closest("[data-ai-suggest]");

    if (suggestBtn) {
      const q = suggestBtn.dataset.aiSuggest || "";
      if (q) sendAiChatMessage(q);
      return;
    }

    if (applyResBtn) {
      const idx = Number(applyResBtn.dataset.aiApplyResume);
      const msg = state.aiChatHistory?.[idx];
      if (!msg?.resumePatch) return;
      applyResBtn.disabled = true;
      applyResBtn.textContent = "Applying & Rebuilding PDF...";
      try {
        const res = await authedApi("/api/ai/chat/apply-resume", {
          method: "POST",
          body: {
            jobId: msg.jobId || "",
            resumeTrack: msg.resumeTrack === "procurement" ? "procurement" : "design",
            resumePatch: msg.resumePatch,
          },
        });
        msg.resumeApplied = true;
        msg.appliedAtsScore = res.atsScoreAfter || null;
        if (res.target === "master_design" && res.tailoredResume) {
          state.resume = res.tailoredResume;
          renderResumeTab();
        } else if (res.target === "master_procurement" && res.tailoredResume) {
          state.procurementResume = res.tailoredResume;
          renderResumeTab();
        }
        renderAiChatMessages();
        toast(
          res.target === "job"
            ? `✅ Tailored resume updated (ATS ${res.atsScoreAfter}%) — Candidate_Resume.pdf ready!`
            : "✅ Master resume updated — Candidate_Resume.pdf ready!",
          "success"
        );
      } catch (err) {
        toast(err.message, "error");
        applyResBtn.disabled = false;
        applyResBtn.textContent = "✅ Apply to Resume & Rebuild PDF";
      }
      return;
    }

    if (openPdfBtn) {
      const idx = Number(openPdfBtn.dataset.aiOpenPdf);
      const msg = state.aiChatHistory?.[idx];
      openPdfBtn.disabled = true;
      try {
        if (msg?.jobId) {
          const blob = await authedApi(`/api/jobs/${msg.jobId}/pdf`);
          openBlobPdf(blob, "Candidate_Resume.pdf");
        } else {
          const activeMaster =
            msg?.resumeTrack === "procurement"
              ? state.procurementResume || PROCUREMENT_MASTER_RESUME
              : state.resume || DEFAULT_MASTER_RESUME;
          const resp = await fetch("/api/pdf/preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resume: activeMaster }),
          });
          if (!resp.ok) throw new Error("Failed to render Candidate_Resume.pdf");
          openBlobPdf(await resp.blob(), "Candidate_Resume.pdf");
        }
      } catch (err) {
        toast(err.message, "error");
      } finally {
        openPdfBtn.disabled = false;
      }
      return;
    }

    if (emailActBtn) {
      const idx = Number(emailActBtn.dataset.aiIdx);
      const action = emailActBtn.dataset.aiEmailAction;
      const msg = state.aiChatHistory?.[idx];
      const to = ($(`ai-email-to-${idx}`)?.value || "").trim();
      const subject = ($(`ai-email-subj-${idx}`)?.value || "").trim();
      const body = ($(`ai-email-body-${idx}`)?.value || "").trim();

      if (action === "copy") {
        if (!body) return toast("Nothing to copy yet.", "error");
        await navigator.clipboard.writeText(body);
        toast("Copied message to clipboard!", "success");
        return;
      }

      if (action === "send") {
        if (!to || !body) return toast("Enter recruiter email and message body first.", "error");
        const ok = window.confirm(`Send this email LIVE from your.email@gmail.com to ${to}?`);
        if (!ok) return;
      }

      const orig = emailActBtn.textContent;
      emailActBtn.disabled = true;
      emailActBtn.textContent = action === "send" ? "Sending..." : "Saving...";
      try {
        const res = await authedApi("/api/ai/chat/apply-email", {
          method: "POST",
          body: {
            jobId: msg?.jobId || "",
            to,
            subject,
            body,
            action,
            isReply: Boolean(msg?.emailUpdate?.isReply),
          },
        });
        if (action === "save_job") {
          toast("✅ Saved updated email draft to job card!", "success");
        } else if (action === "draft") {
          toast(`💾 Saved Gmail draft for ${res.recipient}${res.attachedResume ? " (with Candidate_Resume.pdf)" : ""}!`, "success");
        } else {
          toast(`🚀 Sent LIVE to ${res.recipient}${res.attachedResume ? " (with Candidate_Resume.pdf)" : ""}!`, "success");
        }
      } catch (err) {
        toast(err.message, "error");
      } finally {
        emailActBtn.disabled = false;
        emailActBtn.textContent = orig;
      }
    }
  });

  // 1-Tap Jump from Job Review Sheet -> AI Conversation Studio
  $("btn-sheet-open-ai")?.addEventListener("click", () => {
    const job = activeJobList().find((j) => j.id === state.selectedJobId);
    if (!job || job.preview) {
      closeJobSheet();
      openAiChatWithJob("");
      return;
    }
    closeJobSheet();
    openAiChatWithJob(job.id);
    toast(`Loaded "${job.title} @ ${job.company}" in AI Chat!`, "info");
  });
}

/* --- Boot --- */
function boot() {
  if (normalizeLocalhostGuard()) return;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  setupInstallPrompt();
  bindEvents();
  bindDiscoverEvents();
  bindFollowUpEvents();
  bindHumanizeReplyEvents();
  bindAiChatEvents();
  loadDiscoverMeta();
  renderDashboard();
  renderResumeTab();
  renderInboxTab();
  renderProcessTimeline();
  renderFollowUps();
  renderRecruiterReplies([], true);
  renderAnalytics(null);
  populateHumanizeJobSelect();
  populateAiChatContextSelect();
  renderAiChatMessages();

  onAuthStateChanged(auth, (user) => {
    state.user = user;
    const authBtn = $("btn-auth");
    if (user) {
      authBtn.textContent = "Sign out";
      attachUserListeners(user);
      refreshSearchPluginStatus();
      refreshScreeningAnswers();
      refreshGeminiStatus();
      refreshProcurementResume();
      refreshAnalytics();
      renderRecruiterReplies([], true);
      refreshFollowUps().then(() => {
        populateHumanizeJobSelect();
        populateAiChatContextSelect();
        autoProcessDueFollowUpsBackground();
      });
    } else {
      authBtn.textContent = "Sign in with Google";
      clearSubscriptions();
      state.jobs = [];
      state.logs = [];
      state.followUps = [];
      state.followUpCronUrl = "";
      state.recruiterReplies = [];
      state.analytics = null;
      state.aiChatHistory = [];
      state.geminiConfigured = false;
      updateGeminiBadgeUi();
      state.resume = structuredClone(DEFAULT_MASTER_RESUME);
      state.procurementResume = structuredClone(PROCUREMENT_MASTER_RESUME);
      renderDashboard();
      renderResumeTab();
      renderProcessTimeline();
      renderFollowUps();
      renderRecruiterReplies([], true);
      renderAnalytics(null);
      populateHumanizeJobSelect();
      populateAiChatContextSelect();
      renderAiChatMessages();
    }
  });
}

boot();
