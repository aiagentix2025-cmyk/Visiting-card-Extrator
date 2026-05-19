import { detectDuplicates } from "./duplicates.js";
import { getExtractorAdapter } from "./extraction.js";
import { downloadBlob, downloadText, toCsv, toXlsxBlob } from "./export.js";
import { normalizeExtraction } from "./normalization.js";
import { splitCardsFromImage } from "./segmentation.js";
import { EDITABLE_FIELDS, REVIEW_STATUSES } from "./schema.js";
import { expandInputFiles } from "./zip.js";

const state = {
  leads: [],
  filesByLeadId: new Map(),
  objectUrls: new Set(),
  duplicateMatches: new Map(),
  selectedLeadId: "",
  filter: "all"
};

const elements = {
  fileInput: document.querySelector("#fileInput"),
  batchIdInput: document.querySelector("#batchIdInput"),
  extractorSelect: document.querySelector("#extractorSelect"),
  engineStatus: document.querySelector("#engineStatus"),
  statusText: document.querySelector("#statusText"),
  leadTableHead: document.querySelector("#leadTableHead"),
  leadTableBody: document.querySelector("#leadTableBody"),
  previewSurface: document.querySelector("#previewSurface"),
  selectedMeta: document.querySelector("#selectedMeta"),
  selectedBadge: document.querySelector("#selectedBadge"),
  totalCount: document.querySelector("#totalCount"),
  approvedCount: document.querySelector("#approvedCount"),
  reviewCount: document.querySelector("#reviewCount"),
  duplicateCount: document.querySelector("#duplicateCount"),
  approveAllButton: document.querySelector("#approveAllButton"),
  exportCsvButton: document.querySelector("#exportCsvButton"),
  exportExcelButton: document.querySelector("#exportExcelButton"),
  clearButton: document.querySelector("#clearButton")
};

elements.batchIdInput.value = `batch-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 6)}`;
const runtime = { health: null };

initializeRuntime();

elements.fileInput.addEventListener("change", async (event) => {
  await processFiles([...event.target.files]);
  elements.fileInput.value = "";
});

document.querySelectorAll(".filter").forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    document.querySelectorAll(".filter").forEach((item) => item.classList.toggle("active", item === button));
    render();
  });
});

elements.approveAllButton.addEventListener("click", () => {
  const changed = [];
  state.leads = state.leads.map((lead) => {
    if (lead.review_status === "pending" && !state.duplicateMatches.get(lead.lead_id)?.length) {
      const next = { ...lead, review_status: "approved", reviewed_at: new Date().toISOString() };
      changed.push(next);
      return next;
    }
    return lead;
  });
  changed.forEach((lead) => persistLeadUpdate(lead));
  render();
});

elements.exportCsvButton.addEventListener("click", () => exportLeads("csv"));
elements.exportExcelButton.addEventListener("click", () => exportLeads("excel"));
elements.clearButton.addEventListener("click", () => {
  revokeAssetUrls();
  state.leads = [];
  state.filesByLeadId.clear();
  state.duplicateMatches.clear();
  state.selectedLeadId = "";
  setStatus("Batch cleared.");
  render();
});

async function processFiles(inputFiles) {
  if (!inputFiles.length) return;
  setStatus("Preparing upload batch...");
  await ensureExtractorReady();

  const files = await expandInputFiles(inputFiles);
  if (!files.length) {
    setStatus("No supported card files found. Use JPG, PNG, WebP, PDF, or ZIP containing those files.");
    return;
  }

  const extractor = getExtractorAdapter(elements.extractorSelect.value);
  const batch = await createBatch(elements.batchIdInput.value.trim() || `Batch ${new Date().toISOString().slice(0, 10)}`);
  const sourceBatchId = batch.id;
  elements.batchIdInput.value = batch.name;
  const assets = [];

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    setStatus(`Inspecting ${index + 1} of ${files.length}: ${file.name}`);
    try {
      assets.push(...await splitCardsFromImage(file));
    } catch (error) {
      assets.push({ file, parentFile: file, cropIndex: 1, cropCount: 1, cropBounds: null, wasSegmented: false, segmentationError: error.message });
    }
  }

  const uploadedParents = new WeakMap();
  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    const file = asset.file;
    const parentUpload = await uploadParentIfNeeded(asset, sourceBatchId, uploadedParents);
    const upload = await uploadCardFile({
      file,
      batchId: sourceBatchId,
      parentFileId: parentUpload?.id || "",
      cropIndex: asset.cropIndex,
      cropCount: asset.cropCount,
      cropBounds: asset.cropBounds,
      isCroppedCard: Boolean(asset.wasSegmented)
    });
    const sourceFileId = upload.id;
    const sourceImageUrl = upload.source_image_url;
    const parentImageUrl = parentUpload?.source_image_url || sourceImageUrl;
    setStatus(`Extracting ${index + 1} of ${assets.length}: ${file.name}`);
    try {
      const extraction = await extractor.extract(file);
      const lead = normalizeExtraction({
        extraction,
        sourceFileName: file.name,
        sourceBatchId,
        leadId: crypto.randomUUID(),
        sourceFileId,
        sourceImageUrl,
        parentImageUrl,
        cropIndex: asset.cropIndex,
        cropCount: asset.cropCount,
        cropBounds: asset.cropBounds
      });
      if (asset.segmentationError) lead.notes = [lead.notes, `Segmentation warning: ${asset.segmentationError}`].filter(Boolean).join("; ");
      state.leads.push(lead);
      state.filesByLeadId.set(lead.lead_id, file);
      state.selectedLeadId = lead.lead_id;
      await saveLead(lead);
    } catch (error) {
      const lead = normalizeExtraction({
        extraction: {
          full_name: "",
          company_name: "",
          designation: "",
          mobile_number: "",
          alternate_phone: "",
          email: "",
          website: "",
          address: {},
          raw_text: "",
          field_confidence: {},
          needs_review: true,
          issues: [`Extraction failed: ${error.message || "Unknown error"}`]
        },
        sourceFileName: file.name,
        sourceBatchId,
        leadId: crypto.randomUUID(),
        sourceFileId,
        sourceImageUrl,
        parentImageUrl,
        cropIndex: asset.cropIndex,
        cropCount: asset.cropCount,
        cropBounds: asset.cropBounds
      });
      state.leads.push(lead);
      state.filesByLeadId.set(lead.lead_id, file);
      await saveLead(lead);
    }
  }

  refreshDuplicates();
  const splitCount = assets.length - files.length;
  const failedCount = state.leads.filter((lead) => lead.source_batch_id === sourceBatchId && /Extraction failed|OCR engine|Groq Vision|GROQ_API_KEY/i.test(lead.notes)).length;
  setStatus(`Processed ${assets.length} card${assets.length === 1 ? "" : "s"} from ${files.length} upload${files.length === 1 ? "" : "s"}${splitCount > 0 ? `, including ${splitCount} cropped card${splitCount === 1 ? "" : "s"}` : ""}${failedCount ? `. ${failedCount} extraction failure${failedCount === 1 ? "" : "s"} need engine setup.` : ""}. Review low-confidence and duplicate rows before export.`);
  render();
}

async function initializeRuntime() {
  try {
    runtime.health = await apiJson("/api/health");
    if (runtime.health.groq_enabled) {
      elements.engineStatus.textContent = "Production vision extractor is ready.";
      elements.engineStatus.className = "engine-status ready";
      return;
    }
    if (elements.extractorSelect.value === "groq") elements.extractorSelect.value = "ocr";
    elements.engineStatus.textContent = "No server vision key detected. Switched to local OCR fallback.";
    elements.engineStatus.className = "engine-status warning";
  } catch (error) {
    elements.extractorSelect.value = "ocr";
    elements.engineStatus.textContent = `Backend readiness check failed: ${error.message}`;
    elements.engineStatus.className = "engine-status warning";
  }
}

async function ensureExtractorReady() {
  if (!runtime.health) {
    try {
      runtime.health = await apiJson("/api/health");
    } catch {
      runtime.health = { groq_enabled: false };
    }
  }
  if (elements.extractorSelect.value === "groq" && !runtime.health.groq_enabled) {
    elements.extractorSelect.value = "ocr";
    setStatus("Production vision extractor needs GROQ_API_KEY. Using local OCR fallback for this batch.");
  }
}

function refreshDuplicates() {
  state.duplicateMatches = detectDuplicates(state.leads);
  state.leads = state.leads.map((lead) => {
    const hasDuplicate = state.duplicateMatches.get(lead.lead_id)?.length;
    if (hasDuplicate && lead.review_status !== "approved" && lead.review_status !== "rejected") {
      return { ...lead, review_status: "duplicate" };
    }
    if (!hasDuplicate && lead.review_status === "duplicate") {
      return { ...lead, review_status: "needs_correction" };
    }
    return lead;
  });
}

function render() {
  renderHeader();
  renderCounts();
  renderTable();
  renderPreview();
}

function renderHeader() {
  const labels = ["Source", ...EDITABLE_FIELDS.map(labelForField), "Confidence", "Status", "Duplicate"];
  elements.leadTableHead.innerHTML = labels.map((label) => `<th>${escapeHtml(label)}</th>`).join("");
}

function renderCounts() {
  elements.totalCount.textContent = state.leads.length;
  elements.approvedCount.textContent = state.leads.filter((lead) => lead.review_status === "approved").length;
  elements.reviewCount.textContent = state.leads.filter((lead) => ["pending", "needs_correction"].includes(lead.review_status)).length;
  elements.duplicateCount.textContent = [...state.duplicateMatches.values()].filter((matches) => matches.length).length;
}

function renderTable() {
  const visible = state.leads.filter((lead) => {
    if (state.filter === "all") return true;
    if (state.filter === "needs_review") return ["pending", "needs_correction"].includes(lead.review_status);
    return lead.review_status === state.filter;
  });

  if (!visible.length) {
    elements.leadTableBody.innerHTML = `<tr><td colspan="${EDITABLE_FIELDS.length + 4}" class="empty-row">No rows match this view.</td></tr>`;
    return;
  }

  elements.leadTableBody.innerHTML = visible.map((lead) => rowHtml(lead)).join("");
  elements.leadTableBody.querySelectorAll("tr[data-lead-id]").forEach((row) => {
    row.addEventListener("click", () => {
      state.selectedLeadId = row.dataset.leadId;
      render();
    });
  });

  elements.leadTableBody.querySelectorAll("input[data-field]").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("input", () => updateLead(input.dataset.leadId, input.dataset.field, input.value));
  });

  elements.leadTableBody.querySelectorAll("select[data-field='review_status']").forEach((select) => {
    select.addEventListener("click", (event) => event.stopPropagation());
    select.addEventListener("change", () => updateLead(select.dataset.leadId, "review_status", select.value));
  });
}

function rowHtml(lead) {
  const duplicateText = state.duplicateMatches.get(lead.lead_id)?.map((match) => `${Math.round(match.score * 100)}% ${match.reasons.join(", ")}`).join("; ") || "";
  const statusClass = `status-${lead.review_status.replace("_", "-")}`;
  return `<tr data-lead-id="${lead.lead_id}" class="${state.selectedLeadId === lead.lead_id ? "selected" : ""}">
    <td><button type="button" class="source-button">${escapeHtml(lead.source_file_name)}</button></td>
    ${EDITABLE_FIELDS.map((field) => `<td><input data-lead-id="${lead.lead_id}" data-field="${field}" value="${escapeAttribute(lead[field])}" /></td>`).join("")}
    <td><span class="confidence">${Math.round(Number(lead.extraction_confidence || 0) * 100)}%</span></td>
    <td>
      <select data-lead-id="${lead.lead_id}" data-field="review_status" class="${statusClass}">
        ${REVIEW_STATUSES.map((status) => `<option value="${status}" ${status === lead.review_status ? "selected" : ""}>${status.replace("_", " ")}</option>`).join("")}
      </select>
    </td>
    <td><span class="duplicate-note">${escapeHtml(duplicateText)}</span></td>
  </tr>`;
}

function updateLead(leadId, field, value) {
  let changedLead = null;
  state.leads = state.leads.map((lead) => {
    if (lead.lead_id !== leadId) return lead;
    const next = { ...lead, [field]: value };
    if (field !== "review_status" && next.review_status === "approved") next.review_status = "pending";
    if (field === "review_status" && value === "approved") next.reviewed_at = new Date().toISOString();
    changedLead = next;
    return next;
  });
  refreshDuplicates();
  renderCounts();
  renderPreview();
  if (changedLead) persistLeadUpdate(changedLead);
}

function renderPreview() {
  const lead = state.leads.find((item) => item.lead_id === state.selectedLeadId);
  if (!lead) {
    elements.selectedMeta.textContent = "Upload a batch to begin.";
    elements.selectedBadge.textContent = "No card";
    elements.previewSurface.innerHTML = `<div class="empty-state">Original card preview appears here.</div>`;
    return;
  }

  const file = state.filesByLeadId.get(lead.lead_id);
  elements.selectedMeta.textContent = `${lead.source_file_name} • ${lead.review_status.replace("_", " ")} • crop ${lead.crop_index || 1}/${lead.crop_count || 1}`;
  elements.selectedBadge.textContent = `${Math.round(Number(lead.extraction_confidence || 0) * 100)}% confidence`;

  if (!file && !lead.source_image_url) {
    elements.previewSurface.innerHTML = `<div class="empty-state">Preview unavailable for this row.</div>`;
    return;
  }

  const url = lead.source_image_url || URL.createObjectURL(file);
  if (file && (file.type === "application/pdf" || /\.pdf$/i.test(file.name))) {
    elements.previewSurface.innerHTML = `<iframe title="Card PDF preview" src="${url}"></iframe>`;
  } else {
    elements.previewSurface.innerHTML = `<img alt="Original visiting card" src="${url}" />`;
  }
}

function exportLeads(kind) {
  const approved = state.leads.filter((lead) => lead.review_status === "approved");
  if (!approved.length) {
    setStatus("Approve at least one lead before export.");
    return;
  }

  const stamp = new Date().toISOString().slice(0, 10);
  if (kind === "csv") {
    downloadText(`approved-leads-${stamp}.csv`, "text/csv;charset=utf-8", toCsv(approved));
  } else {
    downloadBlob(`approved-leads-${stamp}.xlsx`, toXlsxBlob(approved));
  }
  setStatus(`Exported ${approved.length} approved lead${approved.length === 1 ? "" : "s"}.`);
}

function revokeAssetUrls() {
  for (const url of state.objectUrls) URL.revokeObjectURL(url);
  state.objectUrls.clear();
}

async function createBatch(name) {
  const payload = await apiJson("/api/batches", {
    method: "POST",
    body: {
      name,
      extractor_provider: elements.extractorSelect.value,
      client_id: "local-client"
    }
  });
  return payload.batch;
}

async function uploadParentIfNeeded(asset, batchId, uploadedParents) {
  if (!asset.wasSegmented || !asset.parentFile || asset.parentFile === asset.file) return null;
  if (uploadedParents.has(asset.parentFile)) return uploadedParents.get(asset.parentFile);
  const upload = await uploadCardFile({
    file: asset.parentFile,
    batchId,
    parentFileId: "",
    cropIndex: 1,
    cropCount: asset.cropCount,
    cropBounds: null,
    isCroppedCard: false
  });
  uploadedParents.set(asset.parentFile, upload);
  return upload;
}

async function uploadCardFile({ file, batchId, parentFileId, cropIndex, cropCount, cropBounds, isCroppedCard }) {
  const payload = await apiJson("/api/card-files", {
    method: "POST",
    body: {
      client_id: "local-client",
      batch_id: batchId,
      parent_file_id: parentFileId,
      source_file_name: file.name,
      mime_type: file.type,
      data_url: await fileToDataUrl(file),
      crop_index: cropIndex,
      crop_count: cropCount,
      crop_bounds: cropBounds,
      is_cropped_card: isCroppedCard
    }
  });
  return payload.card_file;
}

async function saveLead(lead) {
  await apiJson("/api/leads", { method: "POST", body: { lead } });
}

function persistLeadUpdate(lead) {
  apiJson(`/api/leads/${encodeURIComponent(lead.lead_id)}`, {
    method: "PATCH",
    body: { lead }
  }).catch((error) => setStatus(`Saved locally in the table, but backend update failed: ${error.message}`));
}

async function apiJson(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed: ${response.status}`);
  return payload;
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function setStatus(message) {
  elements.statusText.textContent = message;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

function labelForField(field) {
  return field
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .replace(/\bUrl\b/g, "URL");
}

render();
