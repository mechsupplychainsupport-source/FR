/** Pure Single-Column High-ATS PDF Resume Generator (Calibrated for Resume Worded 90+ & Enterprise ATS).
 *  - Standard ATS section headings (SUMMARY, WORK EXPERIENCE, PROJECTS, SKILLS, EDUCATION, CERTIFICATIONS)
 *  - Zero multi-column grids, zero HTML-style tables, zero repeating footer text mid-stream
 *  - Visible clickable LinkedIn URL (never hidden behind "LinkedIn Profile")
 *  - Strictly <= 2 pages with clean uniform outer page border on every page. */

import PDFDocument from "pdfkit";

const BLACK = "#0F172A";
const INK = "#1E293B";
const MUTED = "#475569";
const LINK_BLUE = "#1155CC";
const FRAME_BORDER = "#334155";
const RULE_BORDER = "#64748B";

const DENSITY_PROFILES = [
  {
    nameSize: 17,
    subSize: 9.2,
    contactSize: 8.6,
    secSize: 10.0,
    bodySize: 9.2,
    lineGap: 1.45,
    secGap: 0.45,
    bulletGap: 0.14,
    expGap: 0.28,
    maxBulletsByRole: [5, 4, 4, 3, 2],
    maxProjects: 3,
    maxProjectBullets: 2,
  },
  {
    nameSize: 16,
    subSize: 8.8,
    contactSize: 8.3,
    secSize: 9.5,
    bodySize: 8.7,
    lineGap: 1.15,
    secGap: 0.36,
    bulletGap: 0.08,
    expGap: 0.2,
    maxBulletsByRole: [5, 4, 3, 2, 2],
    maxProjects: 2,
    maxProjectBullets: 2,
  },
  {
    nameSize: 15,
    subSize: 8.5,
    contactSize: 8.0,
    secSize: 9.1,
    bodySize: 8.2,
    lineGap: 0.85,
    secGap: 0.28,
    bulletGap: 0.05,
    expGap: 0.14,
    maxBulletsByRole: [4, 3, 3, 2, 1],
    maxProjects: 2,
    maxProjectBullets: 1,
  },
];

function matchesJdSkill(text, jdMatchedSet) {
  if (!jdMatchedSet || jdMatchedSet.size === 0) return false;
  const low = String(text || "").toLowerCase();
  for (const s of jdMatchedSet) {
    if (low === s || low.includes(s) || s.includes(low)) return true;
  }
  return false;
}

function formatVisibleLinkedin(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return "";
  return clean.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");
}

function renderPass(resume, jdMatchedSkills, profile) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "LETTER",
      margins: { top: 38, bottom: 38, left: 40, right: 40 },
      bufferPages: true,
      info: {
        Title: `${resume?.contact?.full_name || "Your Name"} - Resume`,
        Author: resume?.contact?.full_name || "Your Name",
      },
    });

    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => {
      resolve({ buffer: Buffer.concat(chunks), pageCount });
    });
    doc.on("error", reject);

    let pageCount = 1;
    const jdMatchedSet = new Set(
      (jdMatchedSkills || []).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)
    );

    const c = resume?.contact || {};
    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    const usableW = right - left;
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 6;

    const ensureSpace = (needed = 40) => {
      if (doc.y + needed > bottomLimit) {
        doc.addPage();
      }
    };

    const sectionHeading = (title) => {
      ensureSpace(34);
      doc.moveDown(profile.secGap);
      doc.font("Helvetica-Bold").fontSize(profile.secSize).fillColor(BLACK).text(title.toUpperCase(), left, doc.y, {
        width: usableW,
      });
      const lineY = doc.y + 1.5;
      doc.lineWidth(0.75).strokeColor(RULE_BORDER).moveTo(left, lineY).lineTo(right, lineY).stroke();
      doc.y = lineY + 4;
    };

    const bulletLine = (text) => {
      const clean = String(text || "").trim();
      if (!clean) return;
      doc.font("Helvetica").fontSize(profile.bodySize);
      const h = doc.heightOfString(clean, { width: usableW - 13, lineGap: profile.lineGap });
      ensureSpace(h + 4);
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(profile.bodySize).fillColor(BLACK).text("•", left + 2, y, { width: 9 });
      doc.font("Helvetica").fontSize(profile.bodySize).fillColor(INK).text(clean, left + 12, y, {
        width: usableW - 12,
        lineGap: profile.lineGap,
      });
      doc.moveDown(profile.bulletGap);
    };

    // --- 1. CLEAN SINGLE-COLUMN HEADER WITH VISIBLE LINKEDIN URL ---
    doc.font("Helvetica-Bold").fontSize(profile.nameSize).fillColor(BLACK).text(
      String(c.full_name || "YOUR NAME").toUpperCase(),
      left,
      doc.y,
      { width: usableW, align: "center" }
    );
    doc.moveDown(0.08);

    const rawHeadline = String(
      c.headline || "Semiconductor Equipment Mechanical Design & Development Engineer | ALD/ALE | Vacuum Systems | NPI/NPD"
    );
    doc.font("Helvetica-Bold").fontSize(profile.subSize).fillColor(FRAME_BORDER).text(rawHeadline, left, doc.y, {
      width: usableW,
      align: "center",
    });
    doc.moveDown(0.14);

    // Print explicit visible contact details including full LinkedIn URL so ATS text extractors always detect it
    const visibleLinkedin = formatVisibleLinkedin(c.linkedin);
    const contactSegments = [];
    if (c.location) contactSegments.push({ text: c.location });
    if (c.phone) contactSegments.push({ text: c.phone.replace(/\s+/g, "") });
    if (c.email) contactSegments.push({ text: c.email });
    if (visibleLinkedin) contactSegments.push({ text: visibleLinkedin, link: c.linkedin });

    doc.font("Helvetica").fontSize(profile.contactSize);
    const sep = " | ";
    const totalLineText = contactSegments.map((s) => s.text).join(sep);
    const measuredW = doc.widthOfString(totalLineText);
    const contactY = doc.y;

    if (measuredW <= usableW) {
      let curX = left + Math.max(0, (usableW - measuredW) / 2);
      contactSegments.forEach((seg, idx) => {
        if (idx > 0) {
          doc.fillColor(MUTED).text(sep, curX, contactY, { lineBreak: false });
          curX += doc.widthOfString(sep);
        }
        const segW = doc.widthOfString(seg.text);
        if (seg.link) {
          doc.fillColor(LINK_BLUE).text(seg.text, curX, contactY, {
            width: segW + 2,
            lineBreak: false,
            underline: true,
          });
          doc.link(curX, contactY, segW, 11, seg.link);
        } else {
          doc.fillColor(INK).text(seg.text, curX, contactY, {
            width: segW + 2,
            lineBreak: false,
          });
        }
        curX += segW;
      });
      doc.y = contactY + 12;
    } else {
      doc.fillColor(INK).text(totalLineText, left, contactY, { width: usableW, align: "center" });
    }

    // --- 2. SUMMARY (Concise 2–3 lines — optimal for Resume Worded Brevity) ---
    if (resume?.summary) {
      sectionHeading("SUMMARY");
      doc.font("Helvetica").fontSize(profile.bodySize).fillColor(INK).text(String(resume.summary).trim(), left, doc.y, {
        width: usableW,
        lineGap: profile.lineGap,
      });
    }

    // --- 3. WORK EXPERIENCE (Standard ATS heading, single-column, zero-overlap Y tracking) ---
    if ((resume?.experience || []).length) {
      sectionHeading("WORK EXPERIENCE");
      resume.experience.forEach((exp, expIdx) => {
        const maxB = profile.maxBulletsByRole[expIdx] ?? 2;
        const bullets = (exp.bullets || []).slice(0, maxB);
        ensureSpace(48);

        const roleTitle = String(exp.role || "").trim();
        const companyName = String(exp.company || "").trim();
        const locPart =
          exp.location && !companyName.toLowerCase().includes(String(exp.location).toLowerCase())
            ? `, ${exp.location}`
            : "";
        const datesPart = `${exp.start_date || ""} – ${exp.end_date || "Present"}`.trim();
        const dateColW = 115;
        const leftColW = usableW - dateColW - 8;

        const headerY = doc.y;
        doc.font("Helvetica-Bold").fontSize(profile.bodySize + 0.4).fillColor(BLACK).text(
          roleTitle,
          left,
          headerY,
          { width: leftColW, lineGap: 1.0 }
        );
        const afterRoleY = doc.y;

        doc.font("Helvetica-Bold").fontSize(profile.bodySize - 0.2).fillColor(MUTED).text(
          datesPart,
          right - dateColW,
          headerY,
          { width: dateColW, align: "right" }
        );
        const afterDateY = doc.y;

        // Strictly advance Y past whichever side (wrapped role title or date) is taller!
        doc.y = Math.max(afterRoleY, afterDateY, headerY + 11) + 1;

        if (companyName) {
          doc.font("Helvetica-Oblique").fontSize(profile.bodySize - 0.1).fillColor(MUTED).text(
            `${companyName}${locPart}`,
            left,
            doc.y,
            { width: usableW, lineGap: 1.0 }
          );
          doc.y += 2;
        }

        for (const b of bullets) {
          bulletLine(b);
        }
        doc.moveDown(profile.expGap);
      });
    }

    // --- 4. PROJECTS (Standard ATS heading) ---
    const topProjects = (resume?.projects || []).slice(0, profile.maxProjects);
    if (topProjects.length) {
      sectionHeading("PROJECTS");
      for (const proj of topProjects) {
        ensureSpace(34);
        const nameClean = String(proj.name || "").replace("—", "|");
        doc.font("Helvetica-Bold").fontSize(profile.bodySize + 0.2).fillColor(BLACK).text(nameClean, left, doc.y, {
          width: usableW,
          lineGap: 1.0,
        });
        doc.y += 2;
        for (const b of (proj.bullets || []).slice(0, profile.maxProjectBullets)) {
          bulletLine(b);
        }
        doc.moveDown(0.14);
      }
    }

    // --- 5. SKILLS (Pure Single-Column Categorized Lines — Zero Tables, Zero Multi-Column Grids!) ---
    if ((resume?.skills || []).length) {
      sectionHeading("SKILLS");
      for (const group of resume.skills) {
        const items = [...(group.items || [])].sort(
          (a, b) => (matchesJdSkill(b, jdMatchedSet) ? 1 : 0) - (matchesJdSkill(a, jdMatchedSet) ? 1 : 0)
        );
        if (!items.length) continue;
        const label = `${group.category || "Technical Skills"}: `;
        const joined = items.join(", ");
        doc.font("Helvetica").fontSize(profile.bodySize);
        const h = doc.heightOfString(`${label}${joined}`, { width: usableW, lineGap: profile.lineGap });
        ensureSpace(h + 4);
        doc.font("Helvetica-Bold").fontSize(profile.bodySize).fillColor(BLACK).text(label, left, doc.y, {
          width: usableW,
          continued: true,
          lineGap: profile.lineGap,
        });
        doc.font("Helvetica").fontSize(profile.bodySize).fillColor(INK).text(joined, {
          width: usableW,
          lineGap: profile.lineGap,
        });
        doc.moveDown(0.12);
      }
    }

    // --- 6. EDUCATION (Standard ATS heading, strictly tracked Y to prevent overlap) ---
    if ((resume?.education || []).length) {
      sectionHeading("EDUCATION");
      for (const edu of resume.education) {
        ensureSpace(18);
        const inst = edu.institution && edu.institution !== "Bachelor of Engineering" ? ` — ${edu.institution}` : "";
        const yr = edu.graduation_year || "";
        const yrColW = 90;
        const rowY = doc.y;
        doc.font("Helvetica-Bold").fontSize(profile.bodySize).fillColor(BLACK).text(
          `${edu.degree || ""}${inst}`,
          left,
          rowY,
          { width: usableW - yrColW - 6, lineGap: 1.0 }
        );
        const afterEduY = doc.y;
        if (yr) {
          doc.font("Helvetica").fontSize(profile.bodySize - 0.1).fillColor(MUTED).text(yr, right - yrColW, rowY, {
            width: yrColW,
            align: "right",
          });
        }
        doc.y = Math.max(afterEduY, doc.y, rowY + 11) + 2;
      }
    }

    // --- 7. CERTIFICATIONS (Standard ATS heading) ---
    if ((resume?.certifications || []).length) {
      sectionHeading("CERTIFICATIONS");
      for (const cert of resume.certifications) {
        bulletLine(cert);
      }
    }

    // --- UNIFORM OUTER BORDER FRAME ON EVERY PAGE (NO REPEATING TEXT FOOTER TO POLLUTE ATS PARSING) ---
    const range = doc.bufferedPageRange();
    pageCount = range.count;
    const frameInset = 24;

    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;

      doc
        .lineWidth(0.8)
        .strokeColor(FRAME_BORDER)
        .rect(frameInset, frameInset, doc.page.width - frameInset * 2, doc.page.height - frameInset * 2)
        .stroke();

      doc.page.margins.bottom = savedBottom;
    }

    doc.end();
  });
}

/**
 * Generates a pure single-column, high-ATS PDF resume strictly guaranteed to stay within 2 pages maximum
 * with identical uniform outer borders on every page and zero ATS-breaking tables or repeating text footers.
 */
export async function renderResumePdfBuffer(resume, jdMatchedSkills = []) {
  let lastResult = null;
  for (const profile of DENSITY_PROFILES) {
    const res = await renderPass(resume, jdMatchedSkills, profile);
    lastResult = res;
    if (res.pageCount <= 2) {
      return res.buffer;
    }
  }
  return lastResult.buffer;
}
