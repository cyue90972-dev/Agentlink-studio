/* Browser/Edge-app bridge: window.studio API over localhost HTTP + SSE. */
(function () {
  if (window.studio) return; // an embedding shell may already provide its own bridge.

  const jsonPost = async (path, body) => {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return response.json();
  };

  window.studio = {
    call: (method, payload) => jsonPost('/api/studio/call', { method, payload }),
    pickFolder: (options) => jsonPost('/api/studio/pick-folder', options || {}),
    async copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(String(text));
          return true;
        }
      } catch { /* fall through to execCommand */ }
      const ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    },
    startLocalHub: () => jsonPost('/api/studio/start-local-hub', {}),
    async showItemInFolder(path) {
      const r = await jsonPost('/api/studio/show-path', { path });
      return r;
    },
    async appInfo() {
      const response = await fetch('/api/studio/info');
      return response.json();
    },
    onEvent(callback) {
      const source = new EventSource('/api/studio/events');
      source.onmessage = (event) => {
        try { callback(JSON.parse(event.data)); } catch { /* ignore malformed */ }
      };
      return () => source.close();
    },
  };
})();
