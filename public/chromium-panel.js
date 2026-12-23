export function createChromiumPanel(panel, t) {
  const image = panel.querySelector("img");
  const status = panel.querySelector("[role=status]");
  let controller;
  let timer;
  let imageUrl;

  function clearImage() {
    image.removeAttribute("src");
    image.hidden = true;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = undefined;
  }

  function showStatus(text) {
    const message = t(text);
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !text;
  }

  async function poll(signal) {
    let delay = 500;
    try {
      const frame = await fetch("/api/chromium/frame", { cache: "no-store", signal });
      if (frame.status === 204) {
        if (signal.aborted) return;
        clearImage();
        showStatus("Waiting for Chromium to open a page…");
      } else {
        if (!frame.ok || frame.headers.get("content-type") !== "image/jpeg") throw new Error("Frame unavailable");
        const blob = await frame.blob();
        if (signal.aborted) return;
        const next = URL.createObjectURL(blob);
        image.src = next;
        image.hidden = false;
        showStatus("");
        if (imageUrl) URL.revokeObjectURL(imageUrl);
        imageUrl = next;
      }
    } catch {
      if (signal.aborted) return;
      clearImage();
      showStatus("Chromium unavailable. Reconnecting…");
      delay = 2000;
    }
    if (!signal.aborted) timer = setTimeout(() => void poll(signal), delay);
  }

  function stop() {
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    clearImage();
  }

  function setVisible(visible) {
    if (!visible || document.hidden) {
      stop();
    } else if (!controller) {
      controller = new AbortController();
      showStatus("Connecting to Chromium…");
      void poll(controller.signal);
    }
  }

  return { setVisible };
}
