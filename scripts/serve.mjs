import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(".");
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

  if (request.method === "POST" && url.pathname === "/api/extract/groq") {
    await handleGroqExtraction(request, response);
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

function readJson(request) {
  return new Promise((resolve, reject) => {
    let data = "";
    request.on("data", (chunk) => {
      data += chunk;
      if (data.length > 15_000_000) {
        request.destroy();
        reject(new Error("Image payload is too large."));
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

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}
