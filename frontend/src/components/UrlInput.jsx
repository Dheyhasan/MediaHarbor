import { useState } from "react";

function getFilenameFromContentDisposition(header) {
  if (!header) return null;
  // Content-Disposition: attachment; filename="video.mp4"
  const match = header.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return null;
}

export default function UrlInput() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null); // index der Option
  const [progress, setProgress] = useState({}); // { index: 0..100 }
  const [meta, setMeta] = useState(null);
  const [options, setOptions] = useState([]);

  const analyze = async () => {
    const v = url.trim();
    if (!v) return alert("Please enter a YouTube URL");
    setLoading(true);
    setMeta(null);
    setOptions([]);
    setDownloadingId(null);
    setProgress({});

    try {
      const r = await fetch("http://localhost:8000/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: v }),
      });
      if (!r.ok) throw new Error("Analyze failed");
      const data = await r.json();

      if (Array.isArray(data)) {
        setMeta(null);
        setOptions(data);
      } else {
        setMeta(data.meta || null);
        setOptions(Array.isArray(data.options) ? data.options : []);
      }
    } catch (e) {
      console.error(e);
      alert("Failed to fetch formats.");
    } finally {
      setLoading(false);
    }
  };

  const startDownload = async (opt, idx) => {
    setDownloadingId(idx);
    setProgress((p) => ({ ...p, [idx]: 0 }));

    try {
      const urlObj = new URL(opt.download_url);
      // Optional: QuickTime-kompatibel erzwingen
      // urlObj.searchParams.set("qt", "1");

      const res = await fetch(urlObj.toString(), {
        method: "GET",
        mode: "cors",
      });

      if (!res.ok) {
        throw new Error(`Download failed: ${res.status}`);
      }

      const total = parseInt(res.headers.get("Content-Length") || "0", 10);
      const cd = res.headers.get("Content-Disposition");
      const suggestedName =
        getFilenameFromContentDisposition(cd) ||
        (opt.label?.replace(/\s+/g, "_") || "download") + ".mp4";

      // Falls Browser kein Streaming unterstützt
      if (!res.body || typeof res.body.getReader !== "function" || !total) {
        // Fallback: komplette Datei als Blob holen (keine Prozent möglich)
        const blob = await res.blob();
        saveBlob(blob, suggestedName);
        setProgress((p) => ({ ...p, [idx]: 100 }));
        setTimeout(() => {
          setDownloadingId(null);
          setProgress((p) => {
            const cp = { ...p };
            delete cp[idx];
            return cp;
          });
        }, 400);
        return;
      }

      // Streaming mit Prozent
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        if (total) {
          const pct = Math.max(
            1,
            Math.min(99, Math.floor((loaded / total) * 100))
          );
          setProgress((p) => ({ ...p, [idx]: pct }));
        }
      }

      const blob = new Blob(chunks, { type: "video/mp4" });
      saveBlob(blob, suggestedName);

      setProgress((p) => ({ ...p, [idx]: 100 }));
      setTimeout(() => {
        setDownloadingId(null);
        setProgress((p) => {
          const cp = { ...p };
          delete cp[idx];
          return cp;
        });
      }, 400);
    } catch (err) {
      console.error(err);
      alert("Download failed. Please try another option.");
      setDownloadingId(null);
      setProgress((p) => {
        const cp = { ...p };
        delete cp[idx];
        return cp;
      });
    }
  };

  function saveBlob(blob, filename) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename || "download.mp4";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6 w-full">
      <div className="flex gap-3">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && analyze()}
          placeholder="Paste YouTube URL here…"
          className="flex-1 px-5 py-4 text-lg rounded bg-gray-800 border border-gray-700 focus:outline-none focus:ring-2 focus:ring-red-500 text-white"
        />
        <button
          onClick={analyze}
          disabled={loading}
          className={`px-6 py-4 text-lg font-semibold rounded text-white ${
            loading
              ? "bg-gray-600 cursor-not-allowed"
              : "bg-red-600 hover:bg-red-700"
          }`}
        >
          {loading ? "Fetching…" : "Get Formats"}
        </button>
      </div>

      {/* Video-Meta */}
      {meta && (
        <div className="flex gap-4 items-center bg-gray-900 rounded-xl p-4 border border-gray-800">
          {meta.thumbnail && (
            <img
              src={meta.thumbnail}
              alt={meta.title || "thumbnail"}
              className="w-32 h-20 object-cover rounded-lg"
            />
          )}
          <div className="text-left">
            <p className="font-semibold text-white">
              {meta.title || "Untitled video"}
            </p>
            {meta.channel && (
              <p className="text-sm text-gray-400 mt-1">{meta.channel}</p>
            )}
          </div>
        </div>
      )}

      {/* Optionen */}
      {options.length > 0 && (
        <div>
          <p className="text-2xl font-bold mb-3 text-center">
            Available Downloads
          </p>
          <ul className="divide-y divide-gray-800 rounded-lg overflow-hidden bg-gray-900">
            {options.map((opt, i) => {
              const isDownloading = downloadingId === i;
              const pct = progress[i] ?? 0;
              const isAudio = opt.label.toLowerCase().includes("audio");

              return (
                <li key={i} className="px-4 py-3">
                  <button
                    onClick={() => startDownload(opt, i)}
                    disabled={isDownloading}
                    className={`w-full flex items-center justify-between text-left px-3 py-2 rounded ${
                      isDownloading
                        ? "bg-gray-700 text-gray-300 cursor-wait"
                        : "bg-gray-800 hover:bg-gray-700 text-white"
                    }`}
                  >
                    <div>
                      <p className="font-medium">{opt.label}</p>
                      <p className="text-sm text-gray-400">{opt.info}</p>
                    </div>
                    <span
                      className={`text-xs px-2 py-1 rounded border ${
                        isAudio
                          ? "border-yellow-500 text-yellow-400"
                          : "border-green-500 text-green-400"
                      }`}
                    >
                      {isAudio ? "AUDIO" : "MP4"}
                    </span>
                  </button>

                  {/* Fortschrittsbalken mit Prozent */}
                  {isDownloading && (
                    <div className="mt-3">
                      <div className="w-full h-2 bg-gray-800 rounded">
                        <div
                          className="h-2 bg-red-500 rounded transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-1 text-right text-xs text-gray-400">
                        {pct}%
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
