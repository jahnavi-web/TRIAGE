import { createHash } from "node:crypto";
import { extname } from "node:path";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

export const MAX_DOCUMENTS = 5;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_DOCUMENT_CHARS = 200000;
export class DocumentError extends Error {}

const types = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown"
};

function cleanName(name) {
  const base = String(name || "document").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "document").slice(0, 180);
}

async function extractText(extension, buffer) {
  if (extension === ".pdf") {
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new DocumentError("File is not a valid PDF");
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try { return (await parser.getText({ pageJoiner: "" })).text; }
    finally { await parser.destroy(); }
  }
  if (extension === ".docx") {
    if (buffer.readUInt32LE(0) !== 0x04034b50) throw new DocumentError("File is not a valid DOCX document");
    return (await mammoth.extractRawText({ buffer })).value;
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, ""); }
  catch { throw new DocumentError("Text documents must be UTF-8 encoded"); }
}

export async function parseDocument(file) {
  const name = cleanName(file.originalname);
  const extension = extname(name).toLowerCase();
  if (!types[extension]) throw new DocumentError(`${name}: supported types are PDF, DOCX, TXT and MD`);
  if (!file.buffer?.length) throw new DocumentError(`${name}: file is empty`);
  if (file.buffer.length > MAX_DOCUMENT_BYTES) throw new DocumentError(`${name}: exceeds 10 MB`);
  let raw;
  try { raw = await extractText(extension, file.buffer); }
  catch (error) {
    if (error instanceof DocumentError) throw new DocumentError(`${name}: ${error.message}`);
    throw new DocumentError(`${name}: document could not be read; it may be corrupt or password protected`);
  }
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").trim();
  if (!normalized) throw new DocumentError(`${name}: no extractable text (scanned images require OCR before upload)`);
  return {
    name,
    type: types[extension],
    size: file.buffer.length,
    sha256: createHash("sha256").update(file.buffer).digest("hex"),
    text: normalized.slice(0, MAX_DOCUMENT_CHARS),
    truncated: normalized.length > MAX_DOCUMENT_CHARS
  };
}

export async function parseDocuments(files = []) {
  if (files.length > MAX_DOCUMENTS) throw new DocumentError(`Upload at most ${MAX_DOCUMENTS} documents`);
  const documents = [];
  const seen = new Map();
  for (const file of files) {
    const document = await parseDocument(file);
    const count = (seen.get(document.name) || 0) + 1;
    seen.set(document.name, count);
    if (count > 1) document.name = `${document.name} (${count})`;
    documents.push(document);
  }
  return documents;
}
