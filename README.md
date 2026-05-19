# Visiting Card Extractor

Production-oriented visiting card lead extraction app with batch upload, collage splitting, review, duplicate detection, durable source image URLs, and Excel/CSV export.

## What It Does

- Accepts many card files at once from the browser file picker.
- Accepts ZIP batches containing card images/PDFs.
- Detects multiple cards inside one collage/photo and crops them into separate lead assets.
- Stores uploaded original/cropped card images through the backend at `/storage/card-images/...`.
- Creates one lead record per card with source image URL, parent image URL, crop metadata, extraction confidence, and raw extraction payload.
- Lets reviewers edit fields, approve/reject rows, and export approved leads to Excel or CSV.
- Persists local batches, card files, and leads in `data/database.json` for local production testing.
- Provides a Supabase production schema for managed Postgres tables, private storage buckets, row-level security, and approved export views.

## Run Locally

```bash
npm start
```

Open:

```text
http://localhost:4173
```

Use the local browser OCR fallback for offline-style testing, or start with a Groq key for the production vision extractor:

```bash
$env:GROQ_API_KEY="your-key"
npm start
```

## Test

```bash
npm test
```

## Local Backend Storage

Runtime data is intentionally ignored by Git:

```text
data/
  database.json
  card-images/
```

Every saved lead points back to a durable local image URL, for example:

```text
http://localhost:4173/storage/card-images/{batch_id}/{file_id}-card.jpg
```

## Production Deployment Path

1. Run `supabase/schema.sql` in Supabase.
2. Replace the local JSON persistence endpoints with Supabase Edge Functions or a server API using the same fields.
3. Store original and cropped cards in the private `card-images` bucket.
4. Store exports in the private `exports` bucket.
5. Use signed URLs for reviewers and export links.
6. Keep OCR/vision provider keys only on the server.
7. Export from `public.final_lead_export_rows` or the app's approved lead set.

## Current Data Contract

Each final lead carries:

- Lead identity and batch/client IDs.
- Source file ID/name.
- Source card image URL.
- Parent collage/original image URL.
- Crop index/count and crop bounds JSON.
- Name, company, designation, phone, email, website, address, industry, notes.
- Raw extracted text, field confidence JSON, full extraction payload JSON.
- Review status, reviewer fields, and timestamps.
