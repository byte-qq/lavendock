export function createPreviewPanel(panel, {ports, t}) {
  const form = panel.querySelector('#previewForm');
  const select = panel.querySelector('#previewPort');
  const status = panel.querySelector('#previewStatus');
  const frame = panel.querySelector('#previewFrame');
  const shell = panel.querySelector('#previewFrameShell');
  const external = panel.querySelector('#previewExternal');
  let expectedOrigin, timeout;

  function setStatus(message) {
    status.textContent = t(message);
  }

  window.addEventListener('message', event => {
    if (!expectedOrigin || event.origin !== expectedOrigin || event.source !== frame.contentWindow ||
        event.data?.type !== 'lezi-preview-open') return;
    clearTimeout(timeout);
    external.href = expectedOrigin;
    external.hidden = false;
    setStatus('Preview connected');
  });

  function show() {
    const allowed = ports();
    if (select.options.length !== allowed.length) select.replaceChildren(...allowed.map(port => new Option(String(port))));
    form.hidden = !allowed.length;
    if (!allowed.length) setStatus('Preview needs a separate hostname on the gateway');
    else if (!expectedOrigin) setStatus('Choose the port used by the Linux application');
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const port = Number(select.value);
    const button = form.querySelector('button');
    if (!ports().includes(port) || button.disabled) return;
    button.disabled = true;
    clearTimeout(timeout);
    expectedOrigin = null;
    external.hidden = true;
    shell.hidden = true;
    setStatus('Opening preview…');
    try {
      const response = await fetch('/api/workspace/preview', {
        method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({port}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const url = new URL(result.url);
      if (url.protocol !== location.protocol || url.hostname === location.hostname || url.origin !== result.origin) {
        throw new Error('Preview needs a separate hostname on the gateway');
      }
      expectedOrigin = result.origin;
      frame.src = url.href;
      shell.hidden = false;
      timeout = setTimeout(() => setStatus('Preview did not connect. Check the preview address and gateway.'), 8000);
    } catch (error) {
      setStatus(error.message || 'Could not open preview');
    } finally {
      button.disabled = false;
    }
  };

  return {show};
}
