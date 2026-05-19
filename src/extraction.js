export class LeadExtractor {
  async extract() {
    throw new Error("Extractor adapters must implement extract(file)");
  }
}

export class BrowserOcrExtractor extends LeadExtractor {
  async extract(file) {
    if (!file.type.startsWith("image/")) {
      return emptyExtraction(`Browser OCR supports images now. Use a server OCR worker for ${file.type || "this file type"}.`);
    }

    const text = await recognizeImageText(file);
    return parseBusinessCardText(text);
  }
}

export class GroqVisionExtractor extends LeadExtractor {
  async extract(file) {
    if (!file.type.startsWith("image/")) {
      return emptyExtraction(`Groq Vision local endpoint currently accepts image files. Use a PDF conversion worker for ${file.type || "this file type"}.`);
    }

    const response = await fetch("/api/extract/groq", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file_name: file.name,
        mime_type: "image/jpeg",
        image_data_url: await imageToDataUrl(file)
      })
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return emptyExtraction(payload.error || "Groq Vision extraction failed");
    }

    return normalizeExtractorPayload(payload.extraction || payload);
  }
}

export class MockExtractor extends LeadExtractor {
  async extract(file) {
    const parsed = parseNameFromFilename(file.name);
    const confidenceSeed = Math.max(0.58, Math.min(0.96, 0.72 + parsed.signal * 0.04));

    return {
      full_name: parsed.fullName,
      company_name: parsed.companyName,
      designation: parsed.designation,
      mobile_number: parsed.phone,
      alternate_phone: "",
      email: parsed.email,
      website: parsed.website,
      address: {
        line_1: parsed.addressLine,
        line_2: "",
        city: parsed.city,
        state: "",
        postal_code: "",
        country: parsed.country
      },
      raw_text: `Mock extraction from ${file.name}. Replace MockExtractor with a real OCR/vision provider adapter for production.`,
      field_confidence: {
        full_name: parsed.fullName ? confidenceSeed : 0.35,
        company_name: parsed.companyName ? confidenceSeed - 0.04 : 0.32,
        mobile_number: parsed.phone ? confidenceSeed - 0.08 : 0.28,
        email: parsed.email ? confidenceSeed : 0.25
      },
      needs_review: true,
      issues: ["Demo extractor used; verify all fields before export"]
    };
  }
}

export function getExtractorAdapter(name = "groq") {
  if (name === "groq") return new GroqVisionExtractor();
  if (name === "ocr") return new BrowserOcrExtractor();
  if (name === "mock") return new MockExtractor();
  return new GroqVisionExtractor();
}

async function recognizeImageText(file) {
  const tesseract = await loadTesseract();
  if (!tesseract.recognize) {
    throw new Error("OCR engine loaded, but recognize() is unavailable.");
  }
  const result = await tesseract.recognize(file, "eng");
  return result?.data?.text || "";
}

async function loadTesseract() {
  if (globalThis.Tesseract) return globalThis.Tesseract;

  try {
    const module = await import("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js");
    return module.default || module;
  } catch {
    throw new Error("OCR engine could not load. Check internet access, or use a server-side OCR provider.");
  }
}

export function parseBusinessCardText(rawText = "") {
  const lines = cleanLines(rawText);
  const joined = lines.join("\n");
  const email = firstMatch(joined, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const website = firstWebsite(lines, email);
  const phone = firstPhone(lines);
  const companyName = inferCompanyName(lines, email, website);
  const fullName = inferPersonName(lines, companyName);
  const designation = inferDesignationFromText(lines, fullName);
  const address = inferAddress(lines);
  const services = inferServices(lines);
  const issues = [];

  if (!rawText.trim()) issues.push("No OCR text found");
  if (!fullName) issues.push("Name not confidently detected");
  if (!companyName) issues.push("Company not confidently detected");
  if (!email) issues.push("Email not found");
  if (!phone) issues.push("Phone not found");

  return {
    full_name: fullName,
    company_name: companyName,
    designation,
    mobile_number: phone,
    alternate_phone: "",
    email,
    website,
    industry: inferIndustry(lines, companyName),
    services,
    notes: inferNotes(lines),
    address,
    raw_text: rawText.trim(),
    field_confidence: {
      full_name: fullName ? 0.82 : 0.15,
      company_name: companyName ? 0.8 : 0.15,
      mobile_number: phone ? 0.9 : 0.1,
      email: email ? 0.96 : 0.1
    },
    needs_review: true,
    issues
  };
}

export function normalizeExtractorPayload(payload = {}) {
  return {
    full_name: stringValue(payload.full_name),
    company_name: stringValue(payload.company_name),
    designation: stringValue(payload.designation),
    department: stringValue(payload.department),
    mobile_number: stringValue(payload.mobile_number),
    alternate_phone: stringValue(payload.alternate_phone),
    email: stringValue(payload.email),
    alternate_email: stringValue(payload.alternate_email),
    website: stringValue(payload.website),
    linkedin_url: stringValue(payload.linkedin_url),
    industry: stringValue(payload.industry),
    services: Array.isArray(payload.services) ? payload.services.map(stringValue).filter(Boolean) : [],
    notes: stringValue(payload.notes),
    address: {
      line_1: stringValue(payload.address?.line_1),
      line_2: stringValue(payload.address?.line_2),
      city: stringValue(payload.address?.city),
      state: stringValue(payload.address?.state),
      postal_code: stringValue(payload.address?.postal_code),
      country: stringValue(payload.address?.country)
    },
    raw_text: stringValue(payload.raw_text),
    field_confidence: {
      full_name: numberValue(payload.field_confidence?.full_name, payload.full_name ? 0.85 : 0.1),
      company_name: numberValue(payload.field_confidence?.company_name, payload.company_name ? 0.85 : 0.1),
      mobile_number: numberValue(payload.field_confidence?.mobile_number, payload.mobile_number ? 0.9 : 0.1),
      email: numberValue(payload.field_confidence?.email, payload.email ? 0.95 : 0.1)
    },
    needs_review: payload.needs_review !== false,
    issues: Array.isArray(payload.issues) ? payload.issues.map(stringValue).filter(Boolean) : []
  };
}

function imageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);

    image.onload = () => {
      URL.revokeObjectURL(url);
      const maxSide = 1400;
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image file"));
    };

    image.src = url;
  });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read image file"));
    reader.readAsDataURL(file);
  });
}

function emptyExtraction(issue) {
  return {
    full_name: "",
    company_name: "",
    designation: "",
    mobile_number: "",
    alternate_phone: "",
    email: "",
    website: "",
    address: {
      line_1: "",
      line_2: "",
      city: "",
      state: "",
      postal_code: "",
      country: ""
    },
    raw_text: "",
    field_confidence: {
      full_name: 0,
      company_name: 0,
      mobile_number: 0,
      email: 0
    },
    needs_review: true,
    issues: [issue]
  };
}

function cleanLines(text) {
  return String(text)
    .replace(/[|]+/g, "\n")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function firstMatch(text, pattern) {
  return text.match(pattern)?.[0] || "";
}

function firstWebsite(lines, email) {
  const websiteLine = lines.find((line) => /website\s*:/i.test(line)) || "";
  const explicit = firstMatch(websiteLine, /(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+[^\s,;)]*/i);
  if (explicit) return explicit.replace(/^website\s*:\s*/i, "");

  const any = firstMatch(lines.join(" "), /(https?:\/\/)?www\.[a-z0-9-]+(\.[a-z0-9-]+)+[^\s,;)]*/i);
  if (any) return any;

  const domain = email.split("@")[1] || "";
  return domain ? `www.${domain}` : "";
}

function firstPhone(lines) {
  const phoneLine = lines.find((line) => /phone|mobile|cell|tel/i.test(line)) || lines.join(" ");
  const phone = firstMatch(phoneLine, /(\+?\(?\d[\d\s().-]{7,}\d)/);
  return phone.replace(/^(phone|mobile|cell|tel)\s*:\s*/i, "").trim();
}

function inferCompanyName(lines, email, website) {
  const ignored = /^(phone|mobile|cell|tel|email|website|address|services|book appointment)\b/i;
  const candidates = lines.filter((line) => !ignored.test(line) && !line.includes("@") && !/\d{3,}/.test(line));

  const skincareLine = candidates.find((line, index) => /skincare|skin care|clinic|studio|salon|dermatology/i.test(`${line} ${candidates[index + 1] || ""}`));
  if (skincareLine) {
    const index = candidates.indexOf(skincareLine);
    const next = candidates[index + 1] || "";
    if (/^(skincare|skin care)$/i.test(next)) return titleCase(`${skincareLine} ${next}`);
    if (/^(skincare|skin care)$/i.test(skincareLine) && candidates[index - 1]) return titleCase(`${candidates[index - 1]} ${skincareLine}`);
    return titleCase(skincareLine);
  }

  const domain = (website || email.split("@")[1] || "")
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .split(".")[0]
    .replace(/[-_]+/g, " ");
  if (domain) return titleCase(domain);

  return titleCase(candidates[0] || "");
}

function inferPersonName(lines, companyName) {
  const bad = /phone|email|website|address|services|appointment|certified|msc|dermatology|specialist|founder|aesthetician|suite|avenue|natural beauty/i;
  const companyTokens = compact(companyName);
  const candidate = lines.find((line) => {
    const compactLine = compact(line);
    return /^[A-Z][A-Z .'-]{4,}$/i.test(line)
      && !bad.test(line)
      && compactLine !== companyTokens
      && !companyTokens.includes(compactLine)
      && line.split(/\s+/).length <= 5;
  });
  return titleCase(candidate || "");
}

function inferDesignationFromText(lines, fullName) {
  const nameIndex = lines.findIndex((line) => compact(line) === compact(fullName));
  const titlePattern = /(founder|co-founder|owner|director|manager|aesthetician|esthetician|consultant|specialist|designer|engineer|sales|marketing|partner|ceo|cto|cfo)/i;
  if (nameIndex >= 0) {
    const nearby = lines.slice(nameIndex + 1, nameIndex + 4).find((line) => titlePattern.test(line));
    if (nearby) return nearby;
  }
  return lines.find((line) => titlePattern.test(line)) || "";
}

function inferAddress(lines) {
  const addressIndex = lines.findIndex((line) => /^address\s*:/i.test(line));
  const addressLines = [];
  if (addressIndex >= 0) {
    addressLines.push(lines[addressIndex].replace(/^address\s*:\s*/i, ""));
    if (lines[addressIndex + 1] && !/phone|email|website|services|appointment/i.test(lines[addressIndex + 1])) {
      addressLines.push(lines[addressIndex + 1]);
    }
  }

  const combined = addressLines.join(" ").trim();
  const postal = firstMatch(combined, /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i);
  const city = firstMatch(combined, /\b(London|Mumbai|Delhi|Pune|Chennai|Bengaluru|Bangalore|Hyderabad|Ahmedabad|Kolkata)\b/i);

  return {
    line_1: addressLines[0] || "",
    line_2: addressLines.slice(1).join(", "),
    city: titleCase(city),
    state: "",
    postal_code: postal.toUpperCase(),
    country: city.toLowerCase() === "london" ? "United Kingdom" : ""
  };
}

function inferServices(lines) {
  const servicesIndex = lines.findIndex((line) => /^services\s*:?$/i.test(line) || /^services\s*:/i.test(line));
  if (servicesIndex < 0) return [];
  const collected = [];
  for (const line of lines.slice(servicesIndex, servicesIndex + 5)) {
    if (/book appointment|qr|phone|email|website|address/i.test(line)) break;
    collected.push(line.replace(/^services\s*:?\s*/i, ""));
  }
  return collected
    .join(" | ")
    .split(/\s*\|\s*/)
    .map((service) => service.trim())
    .filter(Boolean);
}

function inferIndustry(lines, companyName) {
  const text = `${companyName} ${lines.join(" ")}`.toLowerCase();
  if (/skin|aesthetic|dermatology|facial|skincare|beauty/.test(text)) return "Skincare / Beauty";
  if (/real estate|property/.test(text)) return "Real Estate";
  if (/software|technology|it services/.test(text)) return "Technology";
  return "";
}

function inferNotes(lines) {
  const tagline = lines.find((line) => /empowering|beauty|quality|trusted|solutions/i.test(line));
  return tagline || "";
}

function stringValue(value) {
  return value == null ? "" : String(value).trim();
}

function numberValue(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function compact(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function titleCase(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/\bJ\b/g, "J");
}

function parseNameFromFilename(filename) {
  const base = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b(card|visiting|business|scan|front|back|copy|img|image|pdf)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = base.split(/\s+/).filter(Boolean);
  const titleCase = (value) => value.replace(/\w\S*/g, (part) => part[0].toUpperCase() + part.slice(1).toLowerCase());

  const companyMarkers = ["technologies", "solutions", "exports", "industries", "consulting", "labs", "systems", "enterprises"];
  const companyIndex = words.findIndex((word) => companyMarkers.includes(word.toLowerCase()));
  const companyWords = companyIndex >= 0 ? words.slice(Math.max(0, companyIndex - 1), companyIndex + 1) : words.slice(-2);
  const personWords = companyIndex > 1 ? words.slice(0, companyIndex - 1) : words.slice(0, 2);

  const fullName = personWords.length ? titleCase(personWords.join(" ")) : "";
  const companyName = companyWords.length ? titleCase(companyWords.join(" ")) : "";
  const emailDomain = companyName ? companyName.toLowerCase().replace(/[^a-z0-9]+/g, "") : "example";
  const emailName = fullName ? fullName.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/\.+/g, ".") : "contact";

  return {
    fullName,
    companyName,
    designation: inferDesignation(words),
    phone: inferPhone(filename),
    email: fullName || companyName ? `${emailName}@${emailDomain}.com` : "",
    website: companyName ? `www.${emailDomain}.com` : "",
    addressLine: "",
    city: inferCity(words),
    country: "India",
    signal: words.length
  };
}

function inferDesignation(words) {
  const joined = words.join(" ").toLowerCase();
  if (joined.includes("sales")) return "Sales Manager";
  if (joined.includes("director")) return "Director";
  if (joined.includes("founder")) return "Founder";
  if (joined.includes("manager")) return "Manager";
  return "";
}

function inferPhone(filename) {
  const digits = filename.replace(/[^\d]/g, "");
  if (digits.length >= 10) return `+${digits.slice(-12)}`;
  return "";
}

function inferCity(words) {
  const known = ["mumbai", "delhi", "pune", "chennai", "bengaluru", "bangalore", "hyderabad", "ahmedabad"];
  const match = words.find((word) => known.includes(word.toLowerCase()));
  return match ? match[0].toUpperCase() + match.slice(1).toLowerCase() : "";
}
