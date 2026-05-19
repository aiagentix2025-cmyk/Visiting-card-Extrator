import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(".");
const dataRoot = join(root, "data");
const imageRoot = join(dataRoot, "card-images");
const dbPath = join(dataRoot, "database.json");
const port = Number(process.env.PORT || 4173);

if (!process.env.GROQ_API_KEY && process.argv[2]?.startsWith("gsk_")) {
  process.env.GROQ_API_KEY = process.argv[2];
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf"
};

createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { ok: true, storage: "local", groq_enabled: Boolean(process.env.GROQ_API_KEY) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/batches") {
    await handleCreateBatch(request, response);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/card-files") {
    await handleCardFileUpload(request, response, url);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/leads") {
    await handleCreateLead(request, response);
    return;
  }

  if (request.method === "PATCH" && url.pathname.startsWith("/api/leads/")) {
    await handleUpdateLead(request, response, url.pathname.split("/").pop());
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/batches/")) {
    await handleGetBatch(response, url.pathname.split("/").pop());
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/extract/groq") {
    await handleGroqExtraction(request, response);
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/storage/card-images/")) {
    await serveStoredImage(url, response);
    return;
  }

  const safePath = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  let filePath = resolve(join(root, safePath));

  if (!filePath.startsWith(root)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  if (!existsSync(filePath)) filePath = join(root, "index.html");
  if (statSync(filePath).isDirectory()) filePath = join(filePath, "index.html");

  response.writeHead(200, {
    "Content-Type": types[extname(filePath).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "no-store"
  });
  createReadStream(filePath).pipe(response);
}).listen(port, () => {
  console.log(`Card leads app running at http://localhost:${port}`);
  if (!process.env.GROQ_API_KEY) {
    console.log("Groq Vision is disabled until GROQ_API_KEY is set in this terminal.");
  }
});

async function handleCreateBatch(request, response) {
  try {
    const body = await readJson(request);
    const db = await readDb();
    const now = new Date().toISOString();
    const batch = {
      id: randomUUID(),
      client_id: cleanText(body.client_id) || "local-client",
      name: cleanText(body.name) || `Batch ${now.slice(0, 10)}`,
      status: "processing",
      total_files: 0,
      processed_files: 0,
      failed_files: 0,
      low_confidence_count: 0,
      duplicate_count: 0,
      extractor_provider: cleanText(body.extractor_provider) || "groq",
      created_at: now,
      updated_at: now
    };
    db.batches.push(batch);
    await writeDb(db);
    sendJson(response, 201, { batch });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Could not create batch." });
  }
}

async function handleCardFileUpload(request, response, requestUrl) {
  try {
    const body = await readJson(request, 35_000_000);
    const parsed = parseDataUrl(body.data_url);
    if (!parsed) {
      sendJson(response, 400, { error: "A valid data URL is required." });
      return;
    }

    const db = await readDb();
    const now = new Date().toISOString();
    const id = randomUUID();
    const clientId = cleanText(body.client_id) || "local-client";
    const batchId = cleanText(body.batch_id);
    const safeBatch = safePathPart(batchId || "unbatched");
    const safeName = safePathPart(cleanText(body.source_file_name) || `card-${id}${extensionForMime(parsed.mimeType)}`);
    const storedName = `${id}-${safeName.replace(/\.[^.]+$/, "")}${extensionForMime(parsed.mimeType, safeName)}`;
    const relativePath = `${safeBatch}/${storedName}`;
    const storagePath = join(imageRoot, safeBatch, storedName);
    const origin = `${requestUrl.protocol}//${requestUrl.host}`;
    await mkdir(join(imageRoot, safeBatch), { recursive: true });
    await writeFile(storagePath, parsed.buffer);

    const cardFile = {
      id,
      client_id: clientId,
      batch_id: batchId,
      parent_file_id: cleanText(body.parent_file_id),
      uploaded_by: cleanText(body.uploaded_by),
      source_file_name: cleanText(body.source_file_name) || safeName,
      storage_bucket: "card-images",
      storage_path: relativePath,
      source_image_url: `${origin}/storage/card-images/${relativePath}`,
      mime_type: parsed.mimeType,
      file_size_bytes: parsed.buffer.byteLength,
      page_number: numberOrNull(body.page_number),
      crop_index: Number(body.crop_index || 1),
      crop_count: Number(body.crop_count || 1),
      crop_bounds: body.crop_bounds || null,
      is_cropped_card: Boolean(body.is_cropped_card),
      checksum_sha256: "",
      processing_status: "queued",
      error_message: "",
      delete_after_export: false,
      deleted_from_storage_at: "",
      created_at: now
    };

    db.card_files.push(cardFile);
    const batch = db.batches.find((item) => item.id === batchId);
    if (batch) {
      batch.total_files = db.card_files.filter((item) => item.batch_id === batchId && (item.is_cropped_card || Number(item.crop_count || 1) === 1)).length;
      batch.updated_at = now;
    }
    await writeDb(db);
    sendJson(response, 201, { card_file: cardFile });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Could not save card image." });
  }
}

async function handleCreateLead(request, response) {
  try {
    const body = await readJson(request);
    const db = await readDb();
    const now = new Date().toISOString();
    const lead = { ...body.lead, id: body.lead?.lead_id || randomUUID(), updated_at: now };
    db.leads.push(lead);
    await updateBatchCounts(db, lead.source_batch_id);
    await writeDb(db);
    sendJson(response, 201, { lead });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Could not save lead." });
  }
}

async function handleUpdateLead(request, response, leadId) {
  try {
    const body = await readJson(request);
    const db = await readDb();
    const lead = db.leads.find((item) => item.lead_id === leadId || item.id === leadId);
    if (!lead) {
      sendJson(response, 404, { error: "Lead not found." });
      return;
    }
    Object.assign(lead, body.lead || {}, { updated_at: new Date().toISOString() });
    await updateBatchCounts(db, lead.source_batch_id);
    await writeDb(db);
    sendJson(response, 200, { lead });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Could not update lead." });
  }
}

async function handleGetBatch(response, batchId) {
  const db = await readDb();
  const batch = db.batches.find((item) => item.id === batchId);
  if (!batch) {
    sendJson(response, 404, { error: "Batch not found." });
    return;
  }
  sendJson(response, 200, {
    batch,
    card_files: db.card_files.filter((item) => item.batch_id === batchId),
    leads: db.leads.filter((item) => item.source_batch_id === batchId)
  });
}

async function serveStoredImage(url, response) {
  const relative = normalize(decodeURIComponent(url.pathname.replace("/storage/card-images/", ""))).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(imageRoot, relative));
  if (!filePath.startsWith(imageRoot) || !existsSync(filePath)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  response.writeHead(200, {
    "Content-Type": types[extname(filePath).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "private, max-age=3600"
  });
  createReadStream(filePath).pipe(response);
}

async function handleGroqExtraction(request, response) {
  if (!process.env.GROQ_API_KEY) {
    sendJson(response, 400, { error: "Set GROQ_API_KEY before starting the server to use Groq Vision." });
    return;
  }

  try {
    const body = await readJson(request);
    if (!body.image_data_url || !String(body.image_data_url).startsWith("data:image/")) {
      sendJson(response, 400, { error: "A base64 image data URL is required." });
      return;
    }

    const groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.GROQ_VISION_MODEL || "meta-llama/llama-4-scout-17b-16e-instruct",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: extractionPrompt(body.file_name || "uploaded-card") },
              { type: "image_url", image_url: { url: body.image_data_url } }
            ]
          }
        ]
      })
    });

    const groqJson = await groqResponse.json();
    if (!groqResponse.ok) {
      sendJson(response, groqResponse.status, { error: groqJson.error?.message || "Groq API request failed." });
      return;
    }

    const content = groqJson.choices?.[0]?.message?.content || "{}";
    sendJson(response, 200, { extraction: JSON.parse(content) });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Groq extraction failed." });
  }
}

function extractionPrompt(fileName) {
  return `Extract every useful lead field from this visiting/business card image (${fileName}).
Return only valid JSON. Do not invent data that is not visible.
If both front and back of a card appear in the image, combine them into one lead record.
Company/brand, person's name, title/designation, contact info, website, address, services, QR appointment hints, and tagline/notes are important.

Schema:
{
  "full_name": "",
  "company_name": "",
  "designation": "",
  "department": "",
  "mobile_number": "",
  "alternate_phone": "",
  "email": "",
  "alternate_email": "",
  "website": "",
  "linkedin_url": "",
  "industry": "",
  "services": [],
  "notes": "",
  "address": {
    "line_1": "",
    "line_2": "",
    "city": "",
    "state": "",
    "postal_code": "",
    "country": ""
  },
  "raw_text": "",
  "field_confidence": {
    "full_name": 0,
    "company_name": 0,
    "mobile_number": 0,
    "email": 0
  },
  "needs_review": true,
  "issues": []
}`;
}

function readJson(request, limit = 15_000_000) {
  return new Promise((resolve, reject) => {
    let data = "";
    request.on("data", (chunk) => {
      data += chunk;
      if (data.length > limit) {
        request.destroy();
        reject(new Error("Request payload is too large."));
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });
    request.on("error", reject);
  });
}

async function readDb() {
  await mkdir(dataRoot, { recursive: true });
  try {
    return JSON.parse(await readFile(dbPath, "utf8"));
  } catch {
    return { batches: [], card_files: [], leads: [], duplicate_candidates: [], export_jobs: [], audit_events: [] };
  }
}

async function writeDb(db) {
  await mkdir(dataRoot, { recursive: true });
  await writeFile(dbPath, `${JSON.stringify(db, null, 2)}\n`);
}

async function updateBatchCounts(db, batchId) {
  const batch = db.batches.find((item) => item.id === batchId);
  if (!batch) return;
  const leads = db.leads.filter((item) => item.source_batch_id === batchId);
  batch.processed_files = leads.length;
  batch.failed_files = leads.filter((item) => String(item.notes || "").includes("Extraction failed")).length;
  batch.low_confidence_count = leads.filter((item) => Number(item.extraction_confidence || 0) < 0.72).length;
  batch.duplicate_count = leads.filter((item) => item.review_status === "duplicate").length;
  batch.status = leads.length ? "reviewing" : batch.status;
  batch.updated_at = new Date().toISOString();
}

function parseDataUrl(dataUrl) {
  const match = String(dataUrl || "").match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], buffer: Buffer.from(match[2], "base64") };
}

function extensionForMime(mimeType, fallbackName = "") {
  if (/\.pdf$/i.test(fallbackName) || mimeType === "application/pdf") return ".pdf";
  if (/\.png$/i.test(fallbackName) || mimeType === "image/png") return ".png";
  if (/\.webp$/i.test(fallbackName) || mimeType === "image/webp") return ".webp";
  return ".jpg";
}

function safePathPart(value) {
  return String(value || "file").replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 140) || "file";
}

function cleanText(value) {
  return value == null ? "" : String(value).trim();
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}
