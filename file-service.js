import { openSync, readSync, closeSync, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const LOCAL_FILE_MAX_BYTES = 512 * 1024 * 1024;

const inside = (candidate, root) => candidate === root || candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

function canonicalRoots(roots) {
  const result = [];
  for (const root of roots || []) {
    try {
      const canonical = realpathSync(resolve(root));
      if (!result.includes(canonical)) result.push(canonical);
    } catch { /* Ignore unavailable roots. */ }
  }
  return result;
}

function decodePath(value) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function expandFilePath(value, home) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || input.includes("\0")) throw new Error("Invalid file path");
  if (/^file:/i.test(input)) return fileURLToPath(input);
  if (/^sandbox:/i.test(input)) return decodePath(input.replace(/^sandbox:/i, ""));
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return resolve(home, decodePath(input.slice(2)));
  return decodePath(input);
}

export function resolveLocalFile(input, {
  cwd = process.cwd(),
  home = process.env.HOME || process.cwd(),
  allowedRoots = [home],
  maxBytes = LOCAL_FILE_MAX_BYTES,
} = {}) {
  const expanded = expandFilePath(input, home);
  const candidate = resolve(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
  const roots = canonicalRoots(allowedRoots);
  if (!roots.length) throw new Error("No file roots are available");

  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error("File not found");
  const path = realpathSync(candidate);
  if (!roots.some(root => inside(path, root))) throw new Error("File is outside allowed roots");

  const size = statSync(path).size;
  if (size > maxBytes) throw new Error("File is too large");
  return { path, size, filename: basename(path) };
}

export function previewMime(file) {
  const fd = openSync(file.path, 'r');
  const bytes = Buffer.alloc(64);
  let head;
  try { head = bytes.toString('latin1', 0, readSync(fd, bytes, 0, bytes.length, 0)); }
  finally { closeSync(fd); }
  const ext = file.filename.split('.').pop().toLowerCase();
  if (ext === 'pdf' && /^%PDF-\d\.\d/.test(head)) return 'application/pdf';
  if (ext === 'wav' && /^RIFF[\s\S]{4}WAVE/.test(head)) return 'audio/wav';
  if (ext === 'mp3' && (head.startsWith('ID3') || (bytes[0]===255 && (bytes[1]&224)===224))) return 'audio/mpeg';
  if (ext === 'ogg' && head.startsWith('OggS')) return 'audio/ogg';
  if (ext === 'flac' && head.startsWith('fLaC')) return 'audio/flac';
  if (ext === 'webm' && head.startsWith('\x1aE\xdf\xa3') && head.includes('webm')) return 'video/webm';
  if (['m4a','mp4'].includes(ext) && head.slice(4,8)==='ftyp') return ext==='m4a'?'audio/mp4':'video/mp4';
  throw Error('Unsupported file');
}

export function byteRange(header, size) {
  if (header == null) return {start:0,end:size-1};
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
  return start <= end ? {start,end} : null;
}
