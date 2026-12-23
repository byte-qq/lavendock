const equalImages = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function createDraftSync({readLocal, writeLocal, activeKey, render, onConflict}) {
  const running = new Set();
  const timers = new Map();

  function readMeta(key) {
    try { return JSON.parse(localStorage.getItem('lezi:draft-sync:' + key)) || {}; }
    catch { return {}; }
  }

  function writeMeta(key, meta) {
    try { localStorage.setItem('lezi:draft-sync:' + key, JSON.stringify(meta)); }
    catch {}
  }

  function queue(key, delay = 400) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      void sync(key);
    }, delay));
  }

  function changed(key) {
    const meta = readMeta(key);
    writeMeta(key, {...meta, pending: true, generation: (meta.generation || 0) + 1});
    queue(key);
  }

  async function sync(key) {
    if (running.has(key)) return;
    running.add(key);
    const url = '/api/drafts?' + new URLSearchParams({threadId: key});
    try {
      const local = readLocal(key);
      const meta = readMeta(key);
      const pending = meta.pending || (meta.revision === undefined && (local.text || local.images.length));
      const response = await fetch(url, pending ? {
        method: 'PUT',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({revision: meta.revision || 0, ...local}),
      } : {cache: 'no-store'});
      const conflict = response.status === 409;
      if (!response.ok && !conflict) throw new Error('Draft sync failed');
      const remote = await response.json();
      const latest = readMeta(key);
      const current = readLocal(key);
      if (latest.generation !== meta.generation ||
          (conflict && (current.text !== remote.text || !equalImages(current.images, remote.images)))) {
        if (conflict) {
          const merged = {
            text: current.text && remote.text && current.text !== remote.text
              ? current.text + '\n\n' + remote.text : current.text || remote.text,
            images: [...new Set([...current.images, ...remote.images])],
          };
          writeLocal(key, merged);
          if (key === activeKey()) {
            render();
            onConflict();
          }
        }
        writeMeta(key, {...latest, revision: pending ? remote.revision : meta.revision, pending: true});
        queue(key, 0);
        return;
      }
      writeMeta(key, {...latest, revision: remote.revision, pending: false});
      if (current.text !== remote.text || !equalImages(current.images, remote.images)) {
        writeLocal(key, remote);
        if (key === activeKey()) render();
      }
    } catch {
      const meta = readMeta(key);
      if (meta.pending || (meta.revision === undefined && (readLocal(key).text || readLocal(key).images.length))) {
        queue(key, 5000);
      }
    } finally {
      running.delete(key);
    }
  }

  return {changed, refresh: key => queue(key, readMeta(key).pending ? 400 : 0)};
}
