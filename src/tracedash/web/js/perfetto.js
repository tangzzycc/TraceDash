const PERFETTO_ORIGIN = "https://ui.perfetto.dev";

export async function openTraceInPerfetto(rawUrl, title, fileName) {
  const res = await fetch(rawUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch trace file (${res.status})`);
  }
  const buffer = await res.arrayBuffer();
  const win = window.open(PERFETTO_ORIGIN, "_blank");
  if (!win) {
    throw new Error("Pop-up blocked. Please allow pop-ups or download the raw trace file.");
  }

  const timer = setInterval(() => {
    try {
      win.postMessage("PING", PERFETTO_ORIGIN);
    } catch {
      clearInterval(timer);
    }
  }, 150);

  const onMessage = (evt) => {
    if (evt.data !== "PONG" || evt.source !== win) return;
    window.removeEventListener("message", onMessage);
    clearInterval(timer);
    win.postMessage(
      {
        perfetto: {
          buffer,
          title,
          fileName,
        },
      },
      PERFETTO_ORIGIN
    );
  };

  window.addEventListener("message", onMessage);
  setTimeout(() => {
    window.removeEventListener("message", onMessage);
    clearInterval(timer);
  }, 15000);
}
