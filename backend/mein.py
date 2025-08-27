# main.py
import os, time, uuid, glob, mimetypes, shutil
from urllib.parse import quote, unquote  # statt quote_plus/unquote_plus


import yt_dlp
from fastapi import FastAPI
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from starlette.background import BackgroundTask
import subprocess

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_methods=["*"], allow_headers=["*"], expose_headers=["Content-Length", "Content-Disposition"],
)

BASE_URL = "http://localhost:8000"
CACHE, CACHE_TTL = {}, 1800  # 30 Min

class UrlInput(BaseModel):
    url: str

@app.get("/")
def root():
    return {"ok": True}

def ffmpeg_bin():
    return shutil.which("ffmpeg")   # exakte Binary


RES_LIST = [2160, 1440, 1080, 720, 480, 360, 240, 144]

def _clean(fid: str | None) -> str | None:
    return fid.split("-")[0] if fid else None  # z.B. "140-drc" -> "140"

@app.post("/analyze")
def analyze(input: UrlInput):
    url = input.url.strip()
    if not url:
        return []

    now = time.time()
    hit = CACHE.get(url)
    if hit and now - hit[0] < CACHE_TTL:
        return hit[1]

    ydl_opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
            formats = info.get("formats", [])
    except Exception as e:
        return {"error": f"yt-dlp error: {e}"}

    # verfügbare Video-Höhen (nur echte Videospuren)
    avail_heights = {
        int(f["height"]) for f in formats
        if f.get("height") and f.get("vcodec") not in (None, "none")
    }

    out = []
    # Nur MERGE-Optionen (bv+ba), keine progressive Einträge
    for h in [r for r in RES_LIST if r in avail_heights]:
        sel = (
            f"bestvideo[height<={h}][vcodec=avc1]+bestaudio[ext=m4a]/"
            f"bestvideo[height<={h}]+bestaudio/"
            f"b[height<={h}]"
        )
        out.append({
            "label": f"{h}p MP4",
            "info": "Video + Audio (merge)",
            "selector": sel,
            "download_url": f"{BASE_URL}/download?selector={quote(sel)}&url={quote(url)}",
        })

    # Fallback, falls keine Höhe erkannt
    if not out:
        sel = "bv+ba/b"
        out.append({
            "label": "Best MP4",
            "info": "Video + Audio (merge)",
            "selector": sel,
            "download_url": f"{BASE_URL}/download?selector={quote(sel)}&url={quote(url)}",
        })

    # Audio Only am Ende
    a_sel = "ba"
    out.append({
        "label": "AUDIO",
        "info": "Audio Only (best)",
        "selector": a_sel,
        "download_url": f"{BASE_URL}/download?selector={quote(a_sel)}&url={quote(url)}",
    })

    # ... in analyze(), direkt nach:
    info = ydl.extract_info(url, download=False)
    formats = info.get("formats", [])

    # ganz am Ende STATT "return out":
    result = {
    "meta": {
        "title": info.get("title"),
        "thumbnail": info.get("thumbnail"),
        "channel": info.get("uploader"),
        "duration": info.get("duration"),
    },
    "options": out
    }

    CACHE[url] = (now, result)
    return result


@app.get("/download")
def download(url: str, selector: str, qt: int = 0, ticket: str | None = None):

    url = unquote(url)
    selector = unquote(selector)

    uid = str(uuid.uuid4())
    outtmpl = f"{uid}.%(ext)s"

    ffbin = shutil.which("ffmpeg")

    # ---------- FAST: nur Mergen/Remux, kein Re-Encode ----------
    fast_opts = {
        "format": selector,                 # z.B. "bv*[height<=720]+ba/b[height<=720]" ODER itag+itag
        "outtmpl": outtmpl,
        "quiet": True,
        "prefer_ffmpeg": True,
        "merge_output_format": "mp4",       # Zielcontainer
        "postprocessors": [
            {"key": "FFmpegVideoRemuxer", "preferedformat": "mp4"}  # nur Remux
        ],
        # kleine Speed-Tweaks:
        "concurrent_fragment_downloads": 10,
        "retries": 2,
        "socket_timeout": 10,
        # "http_chunk_size": 10485760,  # 10MB – optional, kann bei manchen Verbindungen helfen
    }
    if ffbin:
        fast_opts["ffmpeg_location"] = ffbin

    try:
        with yt_dlp.YoutubeDL(fast_opts) as ydl:
            ydl.download([url])
    except Exception as e:
        return JSONResponse({"error": f"yt-dlp download error (fast): {e}"}, status_code=400)

    # Datei finden
    files = sorted(glob.glob(f"{uid}.*"))
    if not files:
        return JSONResponse({"error": "Downloaded file not found."}, status_code=500)

    mp4s = [p for p in files if p.endswith(".mp4")]
    fast_path = mp4s[0] if mp4s else files[0]

    # Wenn kein QuickTime-Zwang -> sofort zurückgeben (SCHNELL)
    if qt != 1:
        def cleanup_fast():
            for p in files:
                try: os.remove(p)
                except OSError: pass
        return FileResponse(
            path=fast_path,
            filename=os.path.basename(fast_path),
            media_type="video/mp4",
            background=BackgroundTask(cleanup_fast),
        )

    # ---------- SLOW (nur wenn qt=1): Re-Encode zu H.264/AAC ----------
    if not ffbin:
        # ohne ffmpeg kein Re-Encode möglich -> gib fast_path zurück
        def cleanup_no_ff():
            for p in files:
                try: os.remove(p)
                except OSError: pass
        return FileResponse(
            path=fast_path,
            filename=os.path.basename(fast_path),
            media_type="video/mp4",
            background=BackgroundTask(cleanup_no_ff),
        )

    fixed_path = f"{uid}_fixed.mp4"
    cmd = [
        ffbin, "-y",
        "-i", fast_path,
        "-c:v", "libx264",
        "-preset", "veryfast",   # schneller (bei Bedarf: superfast/ultrafast)
        "-crf", "23",            # 20–24 üblich; kleiner = bessere Qualität/langsamer
        "-c:a", "aac",
        "-b:a", "160k",
        "-movflags", "+faststart",
        fixed_path,
    ]
    try:
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError:
        # Re-Encode fehlgeschlagen -> liefere fast_path
        def cleanup_fail():
            for p in files:
                try: os.remove(p)
                except OSError: pass
        return FileResponse(
            path=fast_path,
            filename=os.path.basename(fast_path),
            media_type="video/mp4",
            background=BackgroundTask(cleanup_fail),
        )

    def cleanup_ok():
        try: os.remove(fast_path)
        except OSError: pass
        for p in files:
            if p != fast_path:
                try: os.remove(p)
                except OSError: pass
        try: os.remove(fixed_path)
        except OSError: pass

    resp = FileResponse(
    path=fast_path,
    filename=os.path.basename(fast_path),
    media_type="video/mp4",
    background=BackgroundTask(cleanup_fail),
    )
    if ticket:
       resp.set_cookie("dl", ticket, max_age=60, path="/", httponly=False)
    return resp
