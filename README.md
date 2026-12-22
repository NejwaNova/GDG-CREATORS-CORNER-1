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

## Persistent Storage on Render

Plain JSON files inside a Render free-tier container are wiped whenever the service sleeps, restarts, or redeploys. You have two simple options:

### Option A: MongoDB Atlas (Free, 1 env var, zero SQL/migrations)
1. Create a free MongoDB Atlas cluster, allow network access (`0.0.0.0/0`), and copy the connection string.
2. In Render (**Service → Environment**), add:
   - `MONGODB_URI` = your MongoDB connection string
   - `ADMIN_PASSWORD`
   - `SESSION_SECRET`
   - `NODE_ENV=production`
3. Redeploy. On first start, the server automatically seeds Robi from `data/stories.json` and stores all future stories, suggestions, and uploaded photos in MongoDB.

### Option B: Keep JSON files with a Render Persistent Disk
1. Attach a persistent disk to your Render service (e.g., mounted at `/var/data`).
2. Add `DATA_DIR=/var/data` in Render **Environment** and redeploy.

You can check which storage mode is active at `https://<your-render-url>/api/health`:
- `{ "ok": true, "storage": "mongodb" }`
- `{ "ok": true, "storage": "json" }`
