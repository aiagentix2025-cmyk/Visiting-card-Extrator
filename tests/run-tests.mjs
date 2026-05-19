import assert from "node:assert/strict";
import { detectDuplicates, scoreDuplicate, similarity } from "../src/duplicates.js";
import { MockExtractor, normalizeExtractorPayload, parseBusinessCardText } from "../src/extraction.js";
import { csvEscape, toCsv, toXlsxBlob } from "../src/export.js";
import { normalizeExtraction, normalizePhone, normalizeWebsite, splitName } from "../src/normalization.js";
import { isSegmentableImage } from "../src/segmentation.js";

assert.equal(normalizePhone("+91 98765-43210"), "+919876543210");
assert.equal(normalizeWebsite("https://www.Example.com/"), "example.com");
assert.deepEqual(splitName("Priya Shah"), { first_name: "Priya", last_name: "Shah" });

const extraction = {
  full_name: "Priya Shah",
  company_name: "Acme Solutions",
  designation: "Director",
  mobile_number: "+91 98765 43210",
  alternate_phone: "",
  email: "PRIYA@ACME.COM",
  website: "https://www.acme.com/",
  address: { line_1: "1 Market Road", city: "Pune", country: "India" },
  raw_text: "Priya Shah Acme Solutions",
  field_confidence: { full_name: 0.9, company_name: 0.88, mobile_number: 0.86, email: 0.92 },
  needs_review: false,
  issues: []
};

const lead = normalizeExtraction({
  extraction,
  sourceFileName: "priya-card.jpg",
  sourceBatchId: "batch-test",
  leadId: "lead-1",
  sourceFileId: "file-1",
  sourceImageUrl: "https://storage.example/card-images/client/batch/priya-card.jpg",
  cropIndex: 1,
  cropCount: 1,
  createdAt: "2026-05-19T00:00:00.000Z"
});

assert.equal(lead.first_name, "Priya");
assert.equal(lead.email, "priya@acme.com");
assert.equal(lead.website, "acme.com");
assert.equal(lead.source_file_id, "file-1");
assert.equal(lead.source_image_url, "https://storage.example/card-images/client/batch/priya-card.jpg");
assert.equal(lead.crop_index, "1");
assert.ok(lead.field_confidence_json.includes("full_name"));
assert.equal(lead.review_status, "pending");

assert.ok(similarity("Acme Solutions", "Acme Solution Pvt Ltd") > 0.25);
const duplicateScore = scoreDuplicate(lead, { ...lead, lead_id: "lead-2" });
assert.ok(duplicateScore.score >= 0.9);
const duplicateMap = detectDuplicates([lead, { ...lead, lead_id: "lead-2" }]);
assert.equal(duplicateMap.get("lead-1").length, 1);

assert.equal(csvEscape('A "quoted", value'), '"A ""quoted"", value"');
const csv = toCsv([lead]);
assert.ok(csv.includes("source_file_name"));
assert.ok(csv.includes("priya-card.jpg"));
assert.ok(csv.includes("source_image_url"));

const xlsxBytes = new Uint8Array(await toXlsxBlob([lead]).arrayBuffer());
assert.equal(String.fromCharCode(xlsxBytes[0], xlsxBytes[1]), "PK");

const mock = new MockExtractor();
const mockResult = await mock.extract(new File([""], "rajesh-sales-mumbai-9876543210-acme-solutions.jpg", { type: "image/jpeg" }));
assert.equal(mockResult.address.city, "Mumbai");
assert.ok(mockResult.email.includes("@"));
assert.equal(isSegmentableImage(new File([""], "collage-of-cards.jpg", { type: "image/jpeg" })), true);
assert.equal(isSegmentableImage(new File([""], "cards.pdf", { type: "application/pdf" })), false);

const radiantGlowText = `
RADIANT GLOW
SKINCARE
SARAH J. ANDERSON
Founder & Aesthetician
MSc in Dermatology
Certified Skincare Specialist
PHONE: (123) 456-7890
EMAIL: sarah@radiantglow.com
WEBSITE: www.radiantglowskincare.com
ADDRESS: 45 Skin Health Avenue,
Suite 101, London, W1F 8PQ
Empowering Your Natural Beauty
`;
const parsedCard = parseBusinessCardText(radiantGlowText);
assert.equal(parsedCard.full_name, "Sarah J. Anderson");
assert.equal(parsedCard.company_name, "Radiant Glow Skincare");
assert.equal(parsedCard.designation, "Founder & Aesthetician");
assert.equal(parsedCard.mobile_number, "(123) 456-7890");
assert.equal(parsedCard.email, "sarah@radiantglow.com");
assert.equal(parsedCard.website, "www.radiantglowskincare.com");
assert.equal(parsedCard.address.city, "London");
assert.equal(parsedCard.address.postal_code, "W1F 8PQ");
assert.equal(parsedCard.industry, "Skincare / Beauty");
assert.ok(parsedCard.notes.includes("Beauty"));

const groqLikePayload = normalizeExtractorPayload({
  full_name: "Sarah J. Anderson",
  company_name: "Radiant Glow Skincare",
  designation: "Founder & Aesthetician",
  mobile_number: "(123) 456-7890",
  email: "sarah@radiantglow.com",
  website: "www.radiantglowskincare.com",
  industry: "Skincare / Beauty",
  services: ["Customized Facials", "Chemical Peels", "Anti-Aging Treatments"],
  notes: "Book appointment QR code visible",
  address: {
    line_1: "45 Skin Health Avenue",
    line_2: "Suite 101",
    city: "London",
    postal_code: "W1F 8PQ",
    country: "United Kingdom"
  },
  field_confidence: {
    full_name: 0.95,
    company_name: 0.96,
    mobile_number: 0.97,
    email: 0.98
  },
  needs_review: true,
  issues: []
});

const richLead = normalizeExtraction({
  extraction: groqLikePayload,
  sourceFileName: "radiant-glow.png",
  sourceBatchId: "batch-rich",
  leadId: "lead-rich",
  createdAt: "2026-05-19T00:00:00.000Z"
});
assert.equal(richLead.full_name, "Sarah J. Anderson");
assert.equal(richLead.company_name, "Radiant Glow Skincare");
assert.equal(richLead.industry, "Skincare / Beauty");
assert.ok(richLead.notes.includes("Customized Facials"));

console.log("All tests passed.");
