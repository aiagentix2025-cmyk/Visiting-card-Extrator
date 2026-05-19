import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";

const imagePath = process.argv[2]?.replace(/^"|"$/g, "");
if (!imagePath) {
  console.error("Usage: node scripts/test-groq-card.mjs <image-path>");
  process.exit(1);
}

const mimeTypes = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};

const bytes = await readFile(imagePath);
const mimeType = mimeTypes[extname(imagePath).toLowerCase()] || "image/png";
const imageDataUrl = `data:${mimeType};base64,${bytes.toString("base64")}`;

const response = await fetch("http://localhost:4173/api/extract/groq", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    file_name: basename(imagePath),
    mime_type: mimeType,
    image_data_url: imageDataUrl
  })
});

const payload = await response.json();
console.log(JSON.stringify(payload, null, 2));
process.exit(response.ok ? 0 : 1);
