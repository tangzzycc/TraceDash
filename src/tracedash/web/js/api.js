export async function apiJson(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      detail = err.detail || detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function apiUpload(path, file, label = "") {
  const form = new FormData();
  form.append("file", file);
  const qs = label ? `?label=${encodeURIComponent(label)}` : "";
  const res = await fetch(`${path}${qs}`, { method: "POST", body: form });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function streamSsePost(path, body, handlers) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let eventName = "message";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trimEnd();
      if (!line) {
        eventName = "message";
        continue;
      }
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        const data = JSON.parse(line.slice(5).trim());
        if (eventName === "token" && handlers.onToken) handlers.onToken(data);
        if (eventName === "summary" && handlers.onSummary) handlers.onSummary(data);
        if (eventName === "error" && handlers.onError) handlers.onError(data);
      }
    }
  }
}

export function connectLiveStream(onTick, onStatus) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let ws = null;
  let stopped = false;

  function open() {
    if (stopped) return;
    onStatus("connecting");
    ws = new WebSocket(`${proto}://${location.host}/ws/stream`);
    ws.onopen = () => onStatus("open");
    ws.onmessage = (ev) => {
      try {
        onTick(JSON.parse(ev.data));
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      onStatus("closed");
      if (!stopped) setTimeout(open, 2000);
    };
    ws.onerror = () => ws.close();
  }

  open();
  return () => {
    stopped = true;
    if (ws) ws.close();
  };
}
