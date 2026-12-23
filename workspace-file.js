import {createHash, randomUUID} from 'node:crypto';
import {closeSync, fstatSync, linkSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';
import {resolveBrowsePath} from './folder-service.js';
import {resolveSafeRegularFile} from './server-security.js';
import {isWorkspaceMetadata} from './public/workspace-entries.js';

const maxBytes = 512 * 1024;

function readText(file) {
  const descriptor = openSync(file, 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Unsupported file');
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(descriptor, buffer, offset, buffer.length - offset, null);
      if (!count) break;
      offset += count;
    }
    const bytes = buffer.subarray(0, offset);
    if (offset > maxBytes || bytes.includes(0)) throw new Error('Unsupported file');
    return {
      text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes),
      revision: createHash('sha256').update(bytes).digest('hex'),
      mode: stat.mode & 0o777,
    };
  } finally {
    closeSync(descriptor);
  }
}

export function workspaceFile(root, path, roots, update, {create = false, validate} = {}) {
  if (!root || !path) throw new Error('Project and file are required');
  const workspace = resolveBrowsePath(root, roots);
  const target = resolve(workspace, path);
  const child = relative(workspace, target);
  if (child.split(sep).some(isWorkspaceMetadata)) {
    throw new Error('Unavailable file');
  }
  const file = resolveSafeRegularFile(workspace, child);
  if (!file) {
    // Only the two settings editors can create a direct child with a fixed name.
    if (!create || dirname(target) !== workspace) throw new Error('Unavailable file');
    try {
      lstatSync(target);
      throw new Error('Unavailable file');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const {text, revision, mode} = file ? readText(file) : {text: '', revision: 'missing', mode: 0o600};
  if (update === undefined) return {text, revision};
  if (typeof update?.text !== 'string' || Buffer.byteLength(update.text) > maxBytes ||
      update.text.includes('\0') || typeof update.revision !== 'string') {
    throw new Error('Invalid edit');
  }
  if (update.revision !== revision) return {conflict: true};
  const newline = text.includes('\r\n') && !text.replaceAll('\r\n', '').includes('\n') ? '\r\n' : '\n';
  const next = update.text.replaceAll('\r\n', '\n').replaceAll('\n', newline);
  if (Buffer.byteLength(next) > maxBytes) throw new Error('Invalid edit');
  validate?.(next);
  const destination = file || target;
  const temporary = join(dirname(destination), '.' + basename(destination) + '.' + randomUUID());
  try {
    writeFileSync(temporary, next, {mode, flag: 'wx', flush: true});
    if (file) {
      if (resolveSafeRegularFile(workspace, child) !== file || readText(file).revision !== revision) {
        return {conflict: true};
      }
      renameSync(temporary, file);
    } else {
      try { linkSync(temporary, target); }
      catch (error) {
        if (error.code === 'EEXIST') return {conflict: true};
        throw error;
      }
    }
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return {text: next, revision: createHash('sha256').update(next).digest('hex')};
}
