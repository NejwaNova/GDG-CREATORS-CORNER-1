# GDG AASTU | The Creator's Corner

A permanent, read-only web archive and admin publishing studio for **GDG AASTU's weekly "Community Voices" series**—spotlighting Telegram creators, developers, and community builders.

## Features

- **Read-Only Public Archive (`/`)**: Visitors can browse all published guest stories, search by guest/topic/handle, and filter by the 4 monthly rotating themes:
  1. **Things I Wish I Knew** — what the guest would tell their beginner self
  2. **Lessons From the Community** — what they've learned from the people around them
  3. **Beyond the Screen** — life, habits, and growth outside of coding
  4. **Community Builders' Corner** — how to start, run, and grow communities
- **Permanent Shareable Guest Pages (`/story/:slug`)**: Every guest gets a dedicated, clean URL featuring their profile photo, role, links, intro, **terminal-style question bars** (carrying over the Telegram code-block style), key takeaways, and prev/next navigation.
- **Password-Protected Admin Studio (`/admin`)**:
  - Only the signed-in owner can publish, edit, or delete articles.
  - **Guest Profile Image Upload**: Upload JPG/PNG/WebP/GIF images directly from your computer (stored in `data/uploads/` and served from `/uploads/...`) or paste an external image URL.
  - **Copy Telegram Post**: Generates a formatted Telegram snippet with code-block question styling and the permanent link back to the website.
  - **Outreach Template**: Ready-to-copy guest outreach signed `"GDG AASTU Content Team"`.

## Setup & Running

1. Configure `.env` (already created for local dev; update before deploying):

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

In production mode, the Express server serves the compiled `dist/` frontend, `/api/*` endpoints, and `/uploads/*` images on `PORT`.
#