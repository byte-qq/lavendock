// LAN deployments over HTTP lack crypto.randomUUID.
function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b,i) => ([4,6,8,10].includes(i) ? '-' : '') + b.toString(16).padStart(2,'0')).join('');
}

export function createDotsPanel(t, onDockChange) {
  const dialog = document.querySelector('#dotsDialog');
  const get = selector => dialog.querySelector(selector);
  const title = get('h2'), list = get('section'), status = get('[role=status]');
  const back = get('.dots-back'), retry = get('.dots-retry');
  const form = get('form'), input = get('textarea'), send = form.querySelector('button:not(.dots-attach)');
  const attach = get('.dots-attach'), picker = get('input[type=file]'), files = get('.dots-files');
  const settings = get('.dots-settings'), controls = get('.dots-controls'), state = get('.dots-state');
  const toggle = get('.dots-toggle'), cycle = get('.dots-cycle'), warning = controls.querySelector('small');
  const drafts = new Map();
  const badge = document.querySelector('#dotsUnread');
  const menu = document.querySelector('#toggleSidebar');
  const buttons = new Map();
  let view, timer, poll, generation = 0, ownerId;
  const counts = new Map();

  const dock = get('.dots-dock');
  const wide = matchMedia('(min-width: 1080px) and (pointer: fine)');
  const docked = () => dialog.classList.contains('dots-docked');
  function updateDock() {
    dock.hidden = !wide.matches || document.documentElement.classList.contains('mobile-device');
    dock.title = t(docked()?'Expand Dot chat':'Dock beside Codex');
    dock.setAttribute('aria-label',dock.title);
    if (dock.hidden && docked() && dialog.open) setDocked(false);
  }
  function setDocked(side) {
    const bottom = list.scrollHeight-list.clientHeight-list.scrollTop < 60;
    const top = list.scrollTop;
    dialog.close();
    dialog.classList.toggle('dots-docked',side);
    if (side) dialog.show();
    else dialog.showModal();
    onDockChange();
    updateDock();
    if (view?.draft) syncInput();
    list.scrollTop = bottom ? list.scrollHeight : top;
    (form.hidden ? dock : input).focus({preventScroll:true});
  }
  dock.onclick = () => setDocked(!docked());
  wide.addEventListener('change',updateDock);

  function showCount(node, n) {
    node.hidden = !n;
    node.textContent = n ? n > 99 ? '99+' : String(n) : '';
    node.setAttribute('aria-label', t('Unread messages') + ': ' + n);
  }
  function updateBadges() {
    const total = [...counts.values()].reduce((a,b) => a+b,0);
    showCount(badge,total);
    menu?.classList.toggle('dots-pending',total>0);
    for (const [id,node] of buttons) showCount(node,counts.get(id)||0);
  }
  async function refreshCounts(panel) {
    clearTimeout(poll);
    const current = ++generation;
    let delay = 30000;
    try {
      const {owner,dots} = await call({},'list');
      if (current !== generation) return;
      const previous = owner === ownerId ? new Map(counts) : new Map();
      ownerId = owner;
      counts.clear();
      for (const dot of dots) counts.set(dot.id,dot.unread ?? previous.get(dot.id) ?? 0);
      updateBadges();
      if (panel && view === panel) return {owner,dots};
      if (view?.key) acknowledge(view);
    } catch (error) {
      delay = 90000;
      if ([401,403].includes(error)) { counts.clear(); updateBadges(); }
      if (panel) throw error;
    } finally {
      if (current === generation) poll = setTimeout(() => {
        if (!document.hidden) refreshCounts();
      },delay);
    }
  }

  function acknowledge(v) {
    if (v !== view || !v?.latest || v.blocked || v.reading || v.read === v.latest ||
        !dialog.open || document.hidden || !document.hasFocus() ||
        list.scrollHeight - list.scrollTop - list.clientHeight > 12) return;
    const id = v.latest;
    v.reading = true;
    call(v,'read',{id}).then(() => {
      v.read = id;
      if (ownerId === v.owner && v.latest === id) {
        counts.set(v.dot.id,0);
        updateBadges();
      }
    }).catch(() => {}).finally(() => { v.reading = false; });
  }

  function begin(data) {
    clearTimeout(timer);
    view = data;
    files.hidden = controls.hidden = settings.hidden = true;
    settings.setAttribute('aria-expanded','false');
    state.textContent = warning.textContent = '';
    files.replaceChildren();
    buttons.clear();
    dialog.classList.toggle('dots-room',!!data.dot);
    title.textContent = data.dot?.name || 'Dots';
    back.hidden = !data.dot;
    retry.hidden = form.hidden = true;
    list.replaceChildren();
    status.textContent = t('Loading…');
    return data;
  }

  async function call(v, action, params = {}) {
    const response = await fetch('/api/dots', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({action, owner:v.owner, key:v.key, ...params}),
    });
    if (!response.ok) throw response.status;
    return response.json();
  }

  function failed(v, code) {
    if (v !== view) return;
    clearTimeout(timer);
    state.textContent = '';
    status.textContent = t(code === 401 ? 'Sign in to Codex with ChatGPT to use Dots.' :
      code === 409 ? 'Reopen Dots to refresh your session.' :
      code === 403 ? 'Dot access denied.' : 'Could not sync Dots. Check your connection.');
    retry.hidden = false;
    retry.onclick = () => {
      if (v.dot && code !== 409) openRoom(v.owner,v.dot);
      else directory(false);
    };
    if (code === 401 || code === 409 || code === 403) {
      v.blocked = true;
      list.replaceChildren();
      form.hidden = settings.hidden = controls.hidden = files.hidden = true;
    }
  }

  async function directory(primary) {
    const v = begin({});
    try {
      const result = await refreshCounts(v);
      if (view !== v || !result) return;
      const {owner,dots} = result;
      if (primary && dots.some(d => d.primary)) return openRoom(owner,dots.find(d => d.primary));
      status.textContent = dots.length ? '' : t('You have no Dots yet.');
      for (const dot of dots) {
        const button = document.createElement('button');
        button.type = 'button';
        const avatar = document.createElement('span');
        avatar.className = 'dots-orb';
        const info = document.createElement('span');
        const name = document.createElement('strong');
        name.textContent = dot.name;
        const count = document.createElement('span');
        count.className = 'dots-count';
        buttons.set(dot.id,count);
        showCount(count,counts.get(dot.id));
        const label = document.createElement('small');
        label.textContent = t(dot.primary ? 'Primary Dot' : dot.shared ? 'Shared Dot' : 'Personal Dot');
        info.append(name,label);
        button.append(avatar,info,count);
        button.onclick = () => openRoom(owner,dot);
        list.append(button);
      }
    } catch (error) { failed(v,error); }
  }

  async function openRoom(owner,dot) {
    const id = owner + '/' + dot.id;
    const draft = drafts.get(id) || {text:'',files:[]};
    drafts.set(id,draft);
    const v = begin({owner,dot,draft,rows:new Map(),cursors:new Set()});
    try {
      const {key,personal,paused} = await call(v,'open',{id:dot.id});
      if (view !== v) return;
      v.key = key;
      settings.hidden = !personal;
      v.paused = paused;
      showState(v);
      input.value = draft.text;
      form.hidden = false;
      syncInput();
      await history(v);
    } catch (error) { failed(v,error); }
  }

  function appendMessageText(row, text) {
    // Keep message content as text and construct only HTTP(S) links.
    const links = /\[([^\]\n]+)\]\((https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)\)|(?<![\w:])https?:\/\/[^\s<>"']+/giu;
    let offset = 0;
    for (const match of text.matchAll(links)) {
      const [source, label, destination] = match;
      let href = destination ?? source.replace(/[.,!?;:…\]}]+$/u, '');
      if (!destination) {
        while (href.endsWith(')') && href.split(')').length > href.split('(').length) {
          href = href.slice(0, -1).replace(/[.,!?;:…]+$/u, '');
        }
      }
      const url = URL.canParse(href) ? new URL(href) : null;
      if (!url || !['https:', 'http:'].includes(url.protocol)) continue;
      row.append(text.slice(offset, match.index));
      const link = document.createElement('a');
      link.href = url.href;
      link.textContent = label ?? href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(link);
      if (!destination) row.append(source.slice(href.length));
      offset = match.index + source.length;
    }
    row.append(text.slice(offset));
  }

  function render(v, messages, prepend = false) {
    const height = list.scrollHeight;
    const follow = height - list.scrollTop - list.clientHeight < 60;
    const fragment = document.createDocumentFragment();
    for (const m of messages) {
      const old = v.rows.get(m.id);
      if (m.deleted) {
        old?.remove();
        v.rows.delete(m.id);
        continue;
      }
      const attachment = m.names?.length ? m.names.map(name=>'📎 '+name).join('\n') : m.files && t('Attachment');
      const text = [m.text,attachment].filter(Boolean).join('\n');
      if (!text || old?.dataset.messageText === text) continue;
      const row = old || document.createElement('p');
      row.className = m.mine ? 'dots-mine' : '';
      row.dataset.messageText = text;
      row.replaceChildren();
      if (m.text) appendMessageText(row, m.text);
      if (attachment) row.append((m.text ? '\n' : '') + attachment);
      if (Date.parse(m.createdAt)) {
        const date = new Date(m.createdAt);
        row.dataset.time = date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});
        row.title = date.toLocaleString();
      }
      if (!old) fragment.append(row);
      v.rows.set(m.id,row);
    }
    if (prepend) {
      list.prepend(fragment);
      list.scrollTop += list.scrollHeight - height;
    } else {
      list.append(fragment);
      if (follow) list.scrollTop = list.scrollHeight;
    }
  }

  function loadEarlier() {
    const v = view;
    if (!v?.before || v.loading || v.blocked || document.hidden || !retry.hidden ||
        !dialog.open || list.scrollTop > 120) return;
    void history(v,v.before);
  }

  async function history(v, before = null) {
    if (view !== v || v.loading || v.blocked) return;
    clearTimeout(timer);
    v.loading = true;
    try {
      const page = await call(v,'history',{before,live:!document.hidden});
      if (view !== v || v.blocked) return;
      render(v,page.messages,!!before);
      if (!v.loaded || before) {
        if (before) v.cursors.add(before);
        v.before = v.cursors.has(page.before) ? null : page.before;
      }
      if (!before) {
        v.activity = page.activity;
        showState(v);
        v.latest = page.messages.findLast(m => !m.mine && !m.deleted && (m.text || m.files))?.id;
        requestAnimationFrame(() => acknowledge(v));
      }
      v.loaded = true;
      status.textContent = v.rows.size ? '' : t('No messages yet.');
      timer = setTimeout(() => { if (!document.hidden) history(v); },5000);
    } catch (error) { failed(v,error); }
    finally {
      v.loading = false;
      if (view === v) {
        syncInput();
        if (v.before && retry.hidden) requestAnimationFrame(loadEarlier);
      }
    }
  }

  function showState(v) {
    if (view!==v) return;
    const label = v.paused ? 'Paused' : ({working:'Working…',idle:'Idle',waiting:'Waiting for you',failed:'Task failed'})[v.activity];
    state.textContent = label ? t(label) : '';
    state.classList.toggle('busy',!v.paused && v.activity==='working');
  }
  async function runtime(operation) {
    const v = view;
    if (v.changing) return;
    if (operation==='cycle' && !confirm(t('Pause this Dot and resume it? Active work may be interrupted.'))) return;
    v.changing = true;
    toggle.disabled = cycle.disabled = true;
    warning.textContent = t('Loading…');
    try {
      const result = await call(v,'runtime',{operation});
      if (view!==v) return;
      v.paused = result.paused;
      v.locked = result.locked;
      v.activity = null;
      showState(v);
      warning.textContent = result.locked ? t('Dot access denied.') : '';
    } catch {
      if (view!==v) return;
      warning.textContent = t('Action unconfirmed. Reopen controls to check the Dot.');
      v.locked = true;
    } finally {
      v.changing = false;
      if (view===v) {
        toggle.disabled = cycle.disabled = !!v.locked;
        toggle.textContent = t(v.paused?'Resume Dot':'Pause Dot');
        cycle.hidden = !!v.paused;
      }
    }
  }
  settings.onclick = () => {
    controls.hidden = !controls.hidden;
    settings.setAttribute('aria-expanded',String(!controls.hidden));
    if (!controls.hidden) {
      cycle.textContent = t('Pause and resume');
      toggle.textContent = t(view.paused?'Resume Dot':'Pause Dot');
      cycle.hidden = !!view.paused;
      runtime('status');
    }
  };
  toggle.onclick = () => runtime(view.paused?'resume':'pause');
  cycle.onclick = () => runtime('cycle');

  function renderFiles(draft) {
    files.replaceChildren();
    for (const item of draft.files) {
      const button = document.createElement('button');
      button.disabled = !!draft.sending;
      button.title = t('Remove file')+' · '+item.file.name;
      button.textContent = item.file.name+' ×';
      button.onclick = () => {
        draft.files.splice(draft.files.indexOf(item),1);
        draft.requestId = null;
        draft.note = '';
        syncInput();
      };
      files.append(button);
    }
    if (draft.note) {
      const note = document.createElement('small');
      note.textContent = draft.note;
      files.append(note);
    }
    files.hidden = !files.childElementCount;
  }
  function addFiles(selected) {
    if (!view?.key || view.blocked || view.draft.sending) return;
    const draft = view.draft;
    if (draft.files.length+selected.length>10 || selected.some(f=>!f.size || f.size>20*1024*1024)) {
      draft.note = t('Choose up to 10 non-empty files, 20 MiB each.');
    } else {
      draft.files.push(...selected.map(file=>({file})));
      draft.note = '';
      draft.requestId = null;
    }
    syncInput();
  }
  attach.onclick = () => picker.click();
  picker.onchange = () => { addFiles([...picker.files]); picker.value = ''; };
  input.addEventListener('paste',event=>{
    if (event.clipboardData?.files.length) {
      event.preventDefault();
      addFiles([...event.clipboardData.files]);
    }
  });
  dialog.ondragover = event => { if (view?.key) event.preventDefault(); };
  dialog.ondrop = event => {
    event.preventDefault();
    if (event.dataTransfer.files.length) addFiles([...event.dataTransfer.files]);
  };
  async function upload(v,item) {
    if (item.key===v.key && item.token) return item.token;
    const {file} = item;
    const meta = {owner:v.owner,key:v.key,name:file.name,type:file.type};
    const response = await fetch('/api/dots/upload',{method:'POST',body:file,headers:{
      'content-type':'application/octet-stream','x-dot-file':encodeURIComponent(JSON.stringify(meta)),
    }});
    if (!response.ok) throw response.status;
    item.token = (await response.json()).token;
    item.key = v.key;
    return item.token;
  }

  function syncInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight,144) + 'px';
    input.disabled = !!view.draft.sending;
    attach.disabled = input.disabled;
    send.disabled = !view.loaded || input.disabled || (!input.value.trim() && !view.draft.files.length);
    renderFiles(view.draft);
  }
  input.oninput = () => {
    view.draft.text = input.value;
    view.draft.requestId = null;
    syncInput();
  };
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    const v = view, draft = v.draft;
    draft.sending = true;
    syncInput();
    try {
      draft.requestId ||= requestId();
      const tokens = [];
      for (const item of draft.files) {
        draft.note = t('Uploading…')+' '+(tokens.length+1)+' / '+draft.files.length;
        if (view?.draft===draft) renderFiles(draft);
        tokens.push(await upload(v,item));
      }
      const {message} = await call(v,'send',{text:draft.text,requestId:draft.requestId,tokens});
      draft.files = [];
      draft.note = '';
      draft.text = '';
      draft.requestId = null;
      if (view === v && !v.blocked) {
        retry.hidden = true;
        render(v,[message]);
        if (!v.loading) history(v);
        list.scrollTop = list.scrollHeight;
        status.textContent = '';
      }
    } catch (error) {
      draft.note = draft.files.length ? t('Could not send files. Check the files and retry.') : '';
      failed(v,error);
    }
    finally {
      draft.sending = false;
      if (view?.draft === draft) {
        input.value = draft.text;
        syncInput();
        input.focus();
      }
    }
  };
  back.onclick = () => directory(false);
  get('.dots-close').onclick = () => dialog.close();
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (docked() && event.key==='Escape' && !event.isComposing) dialog.close();
  });
  dialog.onclose = () => {
    if (dialog.open) return;
    if (docked()) {
      dialog.classList.remove('dots-docked');
      onDockChange();
    }
    clearTimeout(timer);
    view = null;
    list.replaceChildren();
    input.value = '';
  };
  list.addEventListener('scroll', () => {
    acknowledge(view);
    loadEarlier();
  });
  new ResizeObserver(loadEarlier).observe(list);
  window.addEventListener('focus', () => acknowledge(view));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { state.textContent = ''; return; }
    if (view?.key && retry.hidden) history(view);
    if (!view || view.key) refreshCounts();
  });
  poll = setTimeout(() => { if (!document.hidden && !view) refreshCounts(); },1500);
  return function open(primary = false) {
    if (!dialog.open) {
      dialog.classList.remove('dots-docked');
      updateDock();
      dialog.showModal();
    }
    directory(primary);
  };
}
