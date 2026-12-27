# GDG AASTU | The Creator's Corner

A permanent, read-only web archive and admin publishing studio for **GDG AASTU's weekly "Community Voices" series**—spotlighting Telegram creators, developers, and community builders.

## Features

- **Read-Only Public Archive (`/`)**: Visitors can browse all published guest stories, search by guest/topic/handle, and filter by the 4 monthly rotating themes:
  1. **Beyond the Screen** — life, habits, and growth outside of coding
  2. **Lessons From the Community** — what they've learned from the people around them
  3. **Things I Wish I Knew** — what the guest would tell their beginner self
  4. **Community Builders' Corner** — how to start, run, and grow communities
- **Permanent Shareable Guest Pages (`/story/:slug`)**: Every guest gets a dedicated, clean URL featuring their profile photo, role, links, intro, **terminal-style question bars** (carrying over the Telegram code-block style), key takeaways, and prev/next navigation.
- **Password-Protected Admin Studio (`/admin`)**:
  - Only the signed-in owner can publish, edit, or delete articles.
  - **Guest Profile Image Upload**: Upload JPG/PNG/WebP/GIF images directly from your computer (stored in MongoDB when `MONGODB_URI` is set, or `data/uploads/` locally) or paste an external image URL.
  - **Copy Telegram Post**: Generates a formatted Telegram snippet with code-block question styling and the permanent link back to the website.
  - **Outreach Template**: Ready-to-copy guest outreach signed `"GDG AASTU Content Team"`.

## Setup & Running Locally

1. Copy `.env.example` to `.env` and configure your values:

```env
ADMIN_PASSWORD=gdg-aastu-creator-2026
SESSION_SECRET=change-this-to-a-long-random-secret-in-production
PORT=3001
```

2. Install dependencies & run in development mode:

```bash
npm install
npm run dev
```

- App & Archive: `http://localhost:3001`
- Admin Studio: `http://localhost:3001/admin`

3. Build & run in production:

```bash
npm run build
npm start
```

## Saving Updates Locally & Showing Them to All Visitors (No Database Needed)

All stories and photos are saved as plain JSON right in `data/stories.json` inside this folder.

### Workflow 1 (Easiest, Zero Setup): Edit Locally & Click "Publish to Live Site"
1. Run `npm run build` (once after pulling/updating code) and `npm start`.
2. Open `http://localhost:3001/admin`, sign in, add/edit creators, or move stories to drafts.
   - Every change is saved immediately to `data/stories.json` in your local folder.
3. Click **Publish to Live Site** in the `/admin` banner (or run `npm run publish-data`).
   - This commits and pushes `data/stories.json` to GitHub so Render updates and **every site visitor** sees your exact changes permanently.

### Workflow 2: Edit Directly on Render Without MongoDB (GitHub Auto-Save)
Plain JSON files inside a Render free-tier container are wiped whenever Render sleeps or restarts. To edit on your live Render URL without setting up any database:
1. Create a GitHub Personal Access Token with **Contents: Read & Write** access to your repo.
2. In Render (**Service → Environment**), add:
   - `GITHUB_TOKEN` = your GitHub token
   - `GITHUB_REPO` = `owner/repo` (e.g. `NejwaNova/GDG-CREATORS-CORNER-1`)
   - `GITHUB_BRANCH` = `master`
3. Every change you save in `/admin` commits `data/stories.json` directly to GitHub and pulls it on startup.

### Optional Alternatives (Persistent Disk or MongoDB Atlas)
- **Render Persistent Disk**: Mount a disk (e.g. `/var/data`) and set `DATA_DIR=/var/data`.
- **MongoDB Atlas**: Set `MONGODB_URI` if you ever prefer a hosted database instead of `data/stories.json`.

You can check which storage mode is active at `/api/health` or in the `/admin` status banner.
