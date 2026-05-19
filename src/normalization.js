import { LEAD_FIELDS } from "./schema.js";

export function normalizeEmail(value = "") {
  const email = String(value).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : email;
}

export function normalizeWebsite(value = "") {
  let website = String(value).trim().toLowerCase();
  if (!website) return "";
  website = website.replace(/^https?:\/\//, "").replace(/^www\./, "");
  return website.replace(/\/+$/, "");
}

export function normalizePhone(value = "") {
  const raw = String(value).trim();
  if (!raw) return "";
  const plus = raw.startsWith("+") ? "+" : "";
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return "";
  return `${plus}${digits}`;
}

export function splitName(fullName = "") {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first_name: "", last_name: "" };
  if (parts.length === 1) return { first_name: parts[0], last_name: "" };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

export function averageConfidence(fieldConfidence = {}) {
  const values = Object.values(fieldConfidence)
    .map(Number)
    .filter((value) => Number.isFinite(value));
  if (!values.length) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

export function validateLead(lead) {
  const issues = [];
  if (!lead.full_name && !lead.company_name) issues.push("Missing both name and company");
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) issues.push("Invalid email syntax");
  if (lead.mobile_number && lead.mobile_number.replace(/[^\d]/g, "").length < 7) issues.push("Phone number is too short");
  if (lead.extraction_confidence < 0.72) issues.push("Low extraction confidence");
  return issues;
}

export function normalizeExtraction({
  extraction,
  sourceFileName,
  sourceBatchId,
  leadId,
  clientId = "",
  sourceFileId = "",
  sourceImageUrl = "",
  parentImageUrl = "",
  cropIndex = 1,
  cropCount = 1,
  cropBounds = null,
  reviewedBy = "",
  reviewedAt = "",
  createdAt = new Date().toISOString()
}) {
  const fullName = String(extraction.full_name || "").trim();
  const nameParts = splitName(fullName);
  const confidence = averageConfidence(extraction.field_confidence);
  const payload = {
    ...extraction,
    source_file_name: sourceFileName,
    source_image_url: sourceImageUrl,
    parent_image_url: parentImageUrl,
    crop_index: cropIndex,
    crop_count: cropCount,
    crop_bounds: cropBounds
  };
  const notes = [
    extraction.notes,
    Array.isArray(extraction.services) && extraction.services.length ? `Services: ${extraction.services.join(" | ")}` : "",
    Array.isArray(extraction.issues) ? extraction.issues.join("; ") : ""
  ].filter(Boolean).join("; ");

  const lead = {
    lead_id: leadId,
    client_id: clientId,
    source_batch_id: sourceBatchId,
    source_file_id: sourceFileId,
    source_file_name: sourceFileName,
    source_image_url: sourceImageUrl,
    parent_image_url: parentImageUrl,
    crop_index: String(cropIndex || 1),
    crop_count: String(cropCount || 1),
    crop_bounds_json: cropBounds ? JSON.stringify(cropBounds) : "",
    full_name: fullName,
    first_name: nameParts.first_name,
    last_name: nameParts.last_name,
    company_name: String(extraction.company_name || "").trim(),
    designation: String(extraction.designation || "").trim(),
    department: String(extraction.department || "").trim(),
    mobile_number: normalizePhone(extraction.mobile_number),
    alternate_phone: normalizePhone(extraction.alternate_phone),
    email: normalizeEmail(extraction.email),
    alternate_email: normalizeEmail(extraction.alternate_email),
    website: normalizeWebsite(extraction.website),
    linkedin_url: String(extraction.linkedin_url || "").trim(),
    address_line_1: String(extraction.address?.line_1 || "").trim(),
    address_line_2: String(extraction.address?.line_2 || "").trim(),
    city: String(extraction.address?.city || "").trim(),
    state: String(extraction.address?.state || "").trim(),
    postal_code: String(extraction.address?.postal_code || "").trim(),
    country: String(extraction.address?.country || "").trim(),
    industry: String(extraction.industry || "").trim(),
    notes,
    raw_extracted_text: String(extraction.raw_text || "").trim(),
    extraction_confidence: confidence,
    field_confidence_json: JSON.stringify(extraction.field_confidence || {}),
    extraction_payload_json: JSON.stringify(payload),
    review_status: extraction.needs_review || confidence < 0.86 ? "needs_correction" : "pending",
    reviewed_by: reviewedBy,
    reviewed_at: reviewedAt,
    created_at: createdAt
  };

  const issues = validateLead(lead);
  if (issues.length) {
    lead.review_status = "needs_correction";
    lead.notes = [lead.notes, ...issues].filter(Boolean).join("; ");
  }

  return LEAD_FIELDS.reduce((record, field) => {
    record[field] = lead[field] ?? "";
    return record;
  }, {});
}
