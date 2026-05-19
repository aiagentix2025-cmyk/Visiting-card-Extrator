const IMAGE_OR_DOC = /\.(jpe?g|png|webp|pdf)$/i;

export async function expandInputFiles(fileList) {
  const expanded = [];
  for (const file of fileList) {
    if (/\.zip$/i.test(file.name)) {
      const zipped = await extractZipEntries(file);
      expanded.push(...zipped);
    } else {
      expanded.push(file);
    }
  }
  return expanded.filter((file) => IMAGE_OR_DOC.test(file.name));
}

async function extractZipEntries(file) {
  if (!("DecompressionStream" in globalThis)) {
    return [];
  }

  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const entries = [];
  let offset = 0;

  while (offset + 30 < view.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    const compression = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const uncompressedSize = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const nameBytes = new Uint8Array(buffer, nameStart, nameLength);
    const name = new TextDecoder().decode(nameBytes);
    const data = buffer.slice(dataStart, dataStart + compressedSize);

    if (!name.endsWith("/") && IMAGE_OR_DOC.test(name)) {
      const bytes = compression === 0
        ? new Uint8Array(data)
        : compression === 8
          ? await inflateRaw(data)
          : null;
      if (bytes && (!uncompressedSize || bytes.byteLength === uncompressedSize)) {
        entries.push(new File([bytes], name.split(/[\\/]/).pop(), { type: inferType(name) }));
      }
    }

    offset = dataStart + compressedSize;
  }

  return entries;
}

async function inflateRaw(buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function inferType(name) {
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  return "image/jpeg";
}
