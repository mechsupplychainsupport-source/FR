# ApplyFlow Mobile — AI Job Application, Resume Tailoring & Auto Follow-Up App

ApplyFlow Mobile is an installable mobile PWA + Express backend powered by **Gemini 4**, **Firebase Auth + Firestore**, and **Gmail IMAP/SMTP** that automates your daily job search:

- **AI Resume Tailoring (`> 92%` ATS Gate)**: Dynamically rebuilds your resume around any pasted JD or LinkedIn `#hiring` screenshot (strictly `<= 2` pages, clean single-column ATS layout, zero overlapping text) and exports `Candidate_Resume.pdf`.
- **Two Master Resume Tracks**: Switch automatically between Track 1 (Primary Engineering / Technical) and Track 2 (Procurement / Supply Chain / Operations), or customize both directly inside the **Resume** tab.
- **✨ AI Conversation Studio Tab**: Interactive multi-turn Gemini 4 chat with direct links to Gemini AI (`gemini.google.com`), screenshot vision analysis, 1-tap resume updates, and editable humanized email replies.
- **Gmail Draft & Live Send + Threaded Auto Follow-Ups**: Connects to your Gmail via a 16-character App Password, automatically schedules Day 3 & Day 7 threaded follow-ups, and stops immediately if the recruiter replies.
- **📩 Live Recruiter Replies Inbox & 📊 Analytics**: Reads real human recruiter replies from Gmail with 1-tap humanized reply drafting, plus reply-rate & ATS performance analytics.

---

## Quick Setup (5 Minutes)

### 1. Clone & Install
```bash
git clone https://github.com/mechsupplychainsupport-source/FR.git
cd FR
npm install
```

### 2. Configure Your Own Firebase Project
1. Create a free project at [Firebase Console](https://console.firebase.google.com).
2. Enable **Authentication → Google Sign-In**.
3. Create a **Firestore Database** and deploy [`firestore.rules`](./firestore.rules).
4. Register a **Web App** in Firebase Project Settings and paste your config into `firebase-applet-config.json` and `.firebaserc`:
   ```json
   {
     "projectId": "your-firebase-project-id",
     "appId": "1:...:web:...",
     "apiKey": "YOUR_FIREBASE_WEB_API_KEY",
     "authDomain": "your-firebase-project-id.firebaseapp.com",
     "firestoreDatabaseId": "(default)",
     "storageBucket": "your-firebase-project-id.firebasestorage.app",
     "messagingSenderId": "000000000000"
   }
   ```

### 3. Customize Your Default Profile (Optional)
You can edit your resume directly inside the app's **Resume** tab after signing in, or update the default starter resumes and email in [`lib/defaultResume.js`](./lib/defaultResume.js).

### 4. Run Locally or Deploy to Google Cloud Run
**Run locally:**
```bash
npm run build
npm start
```
Then open `http://localhost:8080`.

**Deploy live to Cloud Run:**
```bash
npm run build
gcloud run deploy applyflow-mobile \
  --source . \
  --region asia-east1 \
  --allow-unauthenticated
```
*(Add your Cloud Run domain to **Firebase Console → Authentication → Settings → Authorized domains** so Google Sign-In works on mobile.)*

### 5. Connect Gmail & Free Gemini 4 AI Inside the App
1. Open the app on your phone and **Sign in with Google**.
2. Go to the **Inbox** tab → enter your dedicated job-search Gmail + **16-character Gmail App Password** ([create one here](https://myaccount.google.com/apppasswords)).
3. Go to **AI Chat** (or **Inbox → AI Model**) → tap **🔑 Gemini API Key** ([get a free key](https://aistudio.google.com/apikey)) and paste your key to activate **Gemini 4 Helium**.
4. Go to the **Resume** tab → paste/edit your own Master Resume details and tap **Save**.

---

## Optional: 24/7 Hands-Free Auto Follow-Ups (GitHub Actions)
A ready-to-use twice-daily workflow is included at [`.github/workflows/auto-followups.yml`](./.github/workflows/auto-followups.yml):
1. Set an environment variable `APPLYFLOW_CRON_TOKEN` (any random 64-char secret) on your Cloud Run service.
2. In your GitHub repo **Settings → Secrets and variables → Actions**, add:
   - `APPLYFLOW_CRON_TOKEN` (same secret)
   - `APPLYFLOW_APP_URL` (your deployed Cloud Run URL, e.g. `https://your-app.run.app`)
3. Enable Actions — your app will automatically check recruiter replies and send due Day 3 / Day 7 follow-ups twice daily at **9:30 AM & 5:30 PM IST**.
