import {spawnSync} from 'node:child_process';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readSync, realpathSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {resolveBrowsePath} from './folder-service.js';

import {
  isWorkspaceMetadata, workspaceTransferBytes, workspaceTransferEntries, workspaceTrashName, workspaceUploadPrefix,
} from './public/workspace-entries.js';

function validName(name) {
  return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' &&
    !/[\\/\u0000-\u001f\u007f]/.test(name) && Buffer.byteLength(name) <= 255 && !isWorkspaceMetadata(name);
}

export class WorkspaceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function workspaceRoot(input, allowedRoots) {
  if (typeof input !== 'string' || !isAbsolute(input)) throw new Error('Project required');
  const root = resolveBrowsePath(input, allowedRoots);
  const parts = root.split(sep);
  const canonical = realpathSync(root);
  if (parts.some(isWorkspaceMetadata) || canonical !== root || !lstatSync(root).isDirectory()) {
    throw new Error('Invalid project folder');
  }
  return root;
}

function entry(root, path, {directory = false, missing = false, allowRoot = false} = {}) {
  if (typeof path !== 'string' || !path) throw new Error('Path required');
  const child = relative(root, resolve(root, path));
  const parts = child ? child.split(sep) : [];
  if ((!allowRoot && !parts.length) || !parts.every(validName)) throw new Error('Invalid project path');

  let current = root;
  let info = lstatSync(root);
  if (!info.isDirectory()) throw new Error('Invalid project folder');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    info = lstatSync(current, {throwIfNoEntry: false});
    const last = index === parts.length - 1;
    if (last && !info && missing) return {path: current};
    if (!info || (directory || !last ? !info.isDirectory() : !(info.isFile() || info.isDirectory()))) {
      throw new Error('Project entry unavailable');
    }
  }
  return {path: current, info};
}

function assertFree(path) {
  if (lstatSync(path, {throwIfNoEntry: false})) throw new WorkspaceError(409, 'A file or folder already exists there');
}

function moveEntry(source, destination) {
  assertFree(destination);
  if (lstatSync(dirname(source)).dev !== lstatSync(dirname(destination)).dev) {
    throw new Error('Cannot move between filesystems');
  }
  // GNU mv uses a no-replace rename on Linux. Check the source because -n can skip successfully.
  const result = spawnSync('mv', ['-n', '-T', '--', source, destination], {stdio: 'ignore'});
  if (result.status !== 0 || lstatSync(source, {throwIfNoEntry: false})) {
    if (lstatSync(destination, {throwIfNoEntry: false})) throw new WorkspaceError(409, 'A file or folder already exists there');
    throw new Error('Could not move project entry');
  }
}

export function updateWorkspaceTree(input, allowedRoots, change) {
  const root = workspaceRoot(input, allowedRoots);
  const {action, path, destination, name} = change ?? {};
  if (action === 'create-file' || action === 'create-folder') {
    const parent = entry(root, path, {directory: true, allowRoot: true}).path;
    if (!validName(name)) throw new WorkspaceError(400, 'Invalid file or folder name');
    const target = join(parent, name);
    assertFree(target);
    try {
      if (action === 'create-folder') mkdirSync(target);
      else writeFileSync(target, '', {flag: 'wx'});
    } catch (error) {
      if (error.code === 'EEXIST') throw new WorkspaceError(409, 'A file or folder already exists there');
      throw error;
    }
    return;
  }
  if (action !== 'move' && action !== 'trash') throw new Error('Unknown file operation');

  const source = entry(root, path).path;
  if (action === 'move') {
    const target = entry(root, destination, {missing: true}).path;
    if (source === target) return;
    if (target.startsWith(source + sep)) throw new WorkspaceError(400, 'Cannot move a folder into itself');
    moveEntry(source, target);
    return;
  }

  const trash = join(root, workspaceTrashName);
  try { mkdirSync(trash, {mode: 0o700}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!lstatSync(trash).isDirectory()) throw new Error('Project trash unavailable');
  const slot = mkdtempSync(join(trash, 'item-'));
  try { moveEntry(source, join(slot, basename(source))); }
  catch (error) {
    try { rmdirSync(slot); } catch { /* Leave the trash entry if it contains data. */ }
    throw error;
  }
}

export async function uploadWorkspaceEntries(input, path, allowedRoots, form) {
  const root = workspaceRoot(input, allowedRoots);
  const parent = entry(root, path, {directory: true, allowRoot: true}).path;
  const paths = JSON.parse(form.get('paths'));
  const directories = JSON.parse(form.get('directories') ?? '[]');
  const files = form.getAll('file');
  const directory = form.get('kind') === 'folder';
  if (!Array.isArray(paths) || !Array.isArray(directories) || (!paths.length && !directories.length) ||
      paths.length !== files.length || files.some(file => !(file instanceof File)) ||
      (!directory && (paths.length !== 1 || directories.length))) {
    throw new Error('Invalid project upload');
  }
  if (paths.length + directories.length > workspaceTransferEntries) {
    throw new WorkspaceError(413, 'Project transfer exceeds 2,000 entries');
  }

  let name;
  const manifestEntries = new Set();
  function uploadPath(path, isDirectory) {
    const parts = typeof path === 'string' ? path.split('/') : [];
    if (!parts.length || parts.length > 64 || !parts.every(validName) ||
        (directory ? !isDirectory && parts.length < 2 : parts.length !== 1)) {
      throw new WorkspaceError(400, 'Invalid file or folder name');
    }
    name ??= parts[0];
    if (parts[0] !== name) throw new Error('Upload must have a single root');
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part;
      manifestEntries.add(prefix);
    }
    if (manifestEntries.size > workspaceTransferEntries) {
      throw new WorkspaceError(413, 'Project transfer exceeds 2,000 entries');
    }
    return parts;
  }

  let total = 0;
  const folders = directories.map(path => uploadPath(path, true));
  const entries = paths.map((path, index) => {
    const file = files[index];
    total += file.size;
    return {parts: uploadPath(path, false), file};
  });
  if (total > workspaceTransferBytes) throw new WorkspaceError(413, 'Project transfer exceeds 50 MiB');
  const destination = join(parent, name);
  assertFree(destination);
  const staging = mkdtempSync(join(parent, workspaceUploadPrefix));
  const original = lstatSync(staging);
  const ownsStaging = () => {
    const current = lstatSync(staging, {throwIfNoEntry: false});
    return current?.dev === original.dev && current.ino === original.ino && current.isDirectory();
  };
  try {
    for (const parts of folders) mkdirSync(join(staging, ...parts), {recursive: true});
    for (const {parts, file} of entries) {
      const content = Buffer.from(await file.arrayBuffer());
      if (!ownsStaging()) throw new Error('Upload folder moved');
      const target = join(staging, ...parts);
      mkdirSync(dirname(target), {recursive: true});
      writeFileSync(target, content, {flag: 'wx'});
    }
    // Recheck the project path after the asynchronous reads.
    entry(root, parent, {directory: true, allowRoot: true});
    moveEntry(join(staging, name), destination);
  } finally {
    if (ownsStaging()) rmSync(staging, {recursive: true, force: true});
  }
}

export async function archiveWorkspaceFolder(input, path, allowedRoots) {
  const root = workspaceRoot(input, allowedRoots);
  const directory = entry(root, path, {directory: true, allowRoot: true}).path;
  const name = basename(directory);
  const filename = validName(name) ? name : 'workspace';
  const staging = mkdtempSync(join(tmpdir(), 'lezi-archive-'));
  let entries = 0;
  let bytes = 0;

  function collect(path, snapshotPath) {
    if (++entries > workspaceTransferEntries) throw new WorkspaceError(413, 'Project transfer exceeds 2,000 entries');
    const {info} = entry(root, path, {allowRoot: true});
    if (info.isDirectory()) {
      mkdirSync(snapshotPath, {mode: 0o755});
      for (const child of readdirSync(path, {withFileTypes: true})) {
        if (isWorkspaceMetadata(child.name) || !(child.isDirectory() || child.isFile())) continue;
        if (!validName(child.name)) throw new WorkspaceError(400, 'Invalid file or folder name');
        collect(join(path, child.name), join(snapshotPath, child.name));
      }
      return;
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) throw new Error('File changed during archive');
      if (bytes + opened.size > workspaceTransferBytes) throw new WorkspaceError(413, 'Project transfer exceeds 50 MiB');
      const data = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < data.length) {
        const size = readSync(fd, data, offset, data.length - offset, null);
        if (!size) throw new Error('File changed during archive');
        offset += size;
      }
      bytes += data.length;
      writeFileSync(snapshotPath, data, {flag: 'wx', mode: opened.mode & 0o777});
    } finally {
      closeSync(fd);
    }
  }

  try {
    collect(directory, join(staging, filename));
    const archive = Bun.spawn(['tar', '-czf', '-', '-C', staging, '--', filename], {
      stdout: 'pipe', stderr: 'ignore',
    });
    const [bytes, exit] = await Promise.all([new Response(archive.stdout).bytes(), archive.exited]);
    if (exit !== 0) throw new Error('Could not archive project');
    return {filename: filename + '.tar.gz', bytes};
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}
