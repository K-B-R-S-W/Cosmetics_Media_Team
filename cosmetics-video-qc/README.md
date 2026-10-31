# Cosmetics.lk Video Analyzer & Content Intelligence Platform

Production-grade automated creative quality control, competitor market intelligence, and confidence-aware video performance prediction for Cosmetics.lk.

---

## Architecture Overview

```
cosmetics-video-qc/
├── frontend/                  # Next.js 14 Production Web Application
│   ├── src/app/               # App Router pages (Dashboard, Analyzer, Competitors, Settings)
│   ├── package.json           # React 18, Lucide Icons, Supabase Client
│   └── .env.example           # Frontend environment variables template
│
├── backend/                   # Python AI & Background Worker Engine
│   ├── worker/                # Daemon service, atomic job claim, heartbeat monitor, cost router
│   ├── preprocessor/          # Deterministic OpenCV Lucas-Kanade optical flow, MAD cuts, Whisper
│   ├── music/                 # YAMNet full-track scan, ACRCloud -> SongFinder fallback chain
│   ├── agents/                # Gemini 3.7 Flash visual understanding, event extractor, QC Judge
│   ├── intelligence/          # Novelty engine, perceptual dHash, presenter clustering
│   ├── prediction/            # Confidence-aware view predictor, What-If simulator, calibration
│   ├── competitors/           # Apify social scraper integration (TikTok & Instagram Reels)
│   ├── scrapers/              # Scheduled scrapers and historical sync
│   ├── models/                # Pydantic schemas (finding, report, classification)
│   ├── config/                # Multi-account API key pools
│   ├── db/                    # Supabase PostgreSQL schema & local SQLite fallback
│   ├── prompts/               # Prompt templates
│   ├── tests/                 # Full unit & integration test suite
│   ├── requirements.txt       # Python backend dependencies
│   └── .env.example           # Backend environment variables template
│
├── legacy/                    # Archived Streamlit Prototype (historical reference)
├── spec.md                    # Master Specification v1
└── .github/workflows/ci.yml   # Continuous Integration Pipeline
```

---

## Quickstart

### 1. Database Setup (Supabase)
1. Open your project on the [Supabase Dashboard](https://supabase.com/dashboard).
2. Go to the **SQL Editor**, paste the contents of `backend/db/supabase_schema.sql`, and run the script.
3. This creates all tables, indexes, and storage buckets (`videos`, `frames`, `reports`, `exports`).

### 2. Backend Engine Setup
```bash
cd backend
pip install -r requirements.txt
cp .env.example .env
# Fill in your GEMINI_API_KEY, GROQ_API_KEY, and SUPABASE credentials in .env
```

To run the background worker daemon:
```bash
python -m worker.runner
```

To analyze a single video file locally:
```bash
python -m worker.runner --single-video path/to/video.mp4 --platforms tiktok,instagram
```

To run tests:
```bash
pytest tests/ -v
```

### 3. Frontend Web Application Setup
```bash
cd frontend
npm install
cp .env.example .env.local
# Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) to access the QC Bench, Competitor Intelligence, and Content Analytics Dashboard.
