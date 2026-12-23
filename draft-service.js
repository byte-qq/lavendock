import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export function createDraftStore(home) {
  const directory = join(home, 'lezi-drafts');

  function filename(threadId) {
    if (typeof threadId !== 'string' || !threadId || threadId.length > 200) {
      throw new Error('Invalid draft key');
    }
    return join(directory, createHash('sha256').update(threadId).digest('hex') + '.json');
  }

  function read(threadId) {
    try {
      return JSON.parse(readFileSync(filename(threadId), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {revision: 0, text: '', images: []};
    }
  }

  function save(threadId, {revision, text, images}) {
    if (!Number.isSafeInteger(revision) || revision < 0 || typeof text !== 'string' ||
        text.length > 50_000 || !Array.isArray(images) || images.length > 32 ||
        images.some(path => typeof path !== 'string' || !path || path.length > 4096)) {
      throw new Error('Invalid draft');
    }
    const current = read(threadId);
    if (current.revision !== revision) return {conflict: true, draft: current};
    const draft = {revision: revision + 1, text, images};
    const target = filename(threadId);
    const temporary = target + '.' + randomUUID();
    mkdirSync(directory, {recursive: true, mode: 0o700});
    try {
      writeFileSync(temporary, JSON.stringify(draft), {mode: 0o600, flag: 'wx', flush: true});
      renameSync(temporary, target);
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return {conflict: false, draft};
  }

  return {read, save};
}
