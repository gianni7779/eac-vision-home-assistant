"""Private music server: Home Assistant Ingress plus direct access from the home network only."""

from __future__ import annotations

import hashlib
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, urlsplit

from mutagen import File as MutagenFile


ROOT = Path(os.environ.get("EAC_MUSIC_DIR", "/media/eac_cast_music"))
WEB = Path(__file__).with_name("web")
PORT = int(os.environ.get("EAC_PORT", "8099"))
DEV = os.environ.get("EAC_DEV") == "1"
EXTENSIONS = {".mp3", ".m4a", ".m4b", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".wav", ".flac", ".webm", ".weba"}
MAX_UPLOAD = 250 * 1024 * 1024
MAX_ZIP = 8 * 1024 * 1024 * 1024
MIME_EXT = {"audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a",
            "audio/m4a": ".m4a", "audio/aac": ".aac", "audio/x-aac": ".aac", "audio/ogg": ".ogg",
            "audio/opus": ".opus", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav",
            "audio/flac": ".flac", "audio/x-flac": ".flac", "audio/webm": ".webm"}
BAD_CHARS = re.compile(r'[\x00-\x1f<>:"|?*]')
lock = threading.RLock()
tracks: dict[str, Path] = {}
metadata_cache: dict[Path, tuple[int, int, dict]] = {}


def allowed_peer(address: str) -> bool:
    """Ingress proxy of Home Assistant or any device on the home network (never internet)."""
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_private or ip.is_loopback or ip.is_link_local


def safe_relative(raw: str) -> Path:
    """Clean a client path: keep folders, replace characters that are not allowed."""
    raw = raw.replace("\\", "/")[:1024]
    parts = []
    for part in PurePosixPath(raw).parts:
        part = BAD_CHARS.sub("_", part).strip().strip(".").strip()
        if part and part not in ("/", "..") and not part.startswith("."):
            parts.append(part[:200])
    return Path(*parts) if parts else Path("brano")


def sniff(path: Path) -> str:
    """Detect the real file type from its first bytes (phones may send names without extension)."""
    with path.open("rb") as handle:
        head = handle.read(16)
    if head.startswith(b"PK\x03\x04"):
        return ".zip"
    if head.startswith(b"ID3") or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and head[1] & 0x06):
        return ".mp3"
    if head.startswith(b"fLaC"):
        return ".flac"
    if head.startswith(b"OggS"):
        return ".ogg"
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return ".wav"
    if head[4:8] == b"ftyp":
        return ".m4a"
    if head.startswith(b"\x1aE\xdf\xa3"):
        return ".webm"
    if len(head) > 1 and head[0] == 0xFF and head[1] & 0xF6 == 0xF0:
        return ".aac"
    return ""


def final_name(relative: Path, detected: str, mime: str) -> Path:
    if relative.suffix.lower() in EXTENSIONS:
        return relative
    extension = detected or MIME_EXT.get(mime.split(";")[0].strip().lower(), "")
    if extension not in EXTENSIONS:
        raise ValueError(f"{relative.name}: non è un file audio supportato (MP3, M4A, AAC, OGG, OPUS, WAV, FLAC) né uno ZIP")
    return relative.with_name(relative.name + extension)


def extract_zip(archive: Path, prefix: Path | None, label: str) -> int:
    saved = 0
    root = ROOT.resolve()
    with zipfile.ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            if entry.is_dir() or "__MACOSX" in entry.filename:
                continue
            relative = safe_relative(entry.filename)
            if relative.suffix.lower() not in EXTENSIONS:
                continue
            destination = ROOT / (prefix / relative if prefix else relative)
            destination.parent.mkdir(parents=True, exist_ok=True)
            if not destination.resolve().is_relative_to(root):
                continue
            temporary = destination.with_name(destination.name + ".uploading")
            try:
                with bundle.open(entry) as source, temporary.open("wb") as target:
                    shutil.copyfileobj(source, target, 1024 * 1024)
                temporary.replace(destination)
            finally:
                temporary.unlink(missing_ok=True)
            with lock:
                metadata_cache.pop(destination, None)
            saved += 1
    if not saved:
        raise ValueError(f"{label}: lo ZIP non contiene file audio supportati")
    return saved


def first_tag(tags, name: str) -> str:
    try:
        value = tags.get(name)
        if isinstance(value, (list, tuple)):
            value = value[0] if value else ""
        return str(value or "").strip()
    except Exception:
        return ""


def describe(path: Path) -> dict:
    stat = path.stat()
    cached = metadata_cache.get(path)
    if cached and cached[0:2] == (stat.st_size, stat.st_mtime_ns):
        return cached[2]
    relative = path.relative_to(ROOT).as_posix()
    result = {
        "id": hashlib.sha256(relative.encode("utf-8")).hexdigest()[:20],
        "title": path.stem,
        "artist": path.parent.parent.name if len(path.relative_to(ROOT).parts) >= 3 else "",
        "album": path.parent.name if len(path.relative_to(ROOT).parts) >= 2 else "",
        "duration": 0,
        "path": relative,
    }
    try:
        audio = MutagenFile(path, easy=True)
        if audio:
            result["title"] = first_tag(audio, "title") or result["title"]
            result["artist"] = first_tag(audio, "artist") or result["artist"]
            result["album"] = first_tag(audio, "album") or result["album"]
            result["duration"] = round(audio.info.length) if audio.info else 0
    except Exception:
        pass
    metadata_cache[path] = (stat.st_size, stat.st_mtime_ns, result)
    return result


def scan() -> list[dict]:
    with lock:
        ROOT.mkdir(parents=True, exist_ok=True)
        items = []
        new_index = {}
        for path in ROOT.rglob("*"):
            if (not path.is_file() or path.suffix.lower() not in EXTENSIONS or path.is_symlink()
                    or any(part.startswith(".") for part in path.relative_to(ROOT).parts)):
                continue
            try:
                item = describe(path)
            except OSError:
                continue
            items.append(item)
            new_index[item["id"]] = path
        items.sort(key=lambda item: (item["artist"].casefold(), item["title"].casefold()))
        tracks.clear()
        tracks.update(new_index)
        return items


def cover(path: Path) -> tuple[bytes, str] | None:
    try:
        audio = MutagenFile(path)
        if not audio:
            return None
        data = None
        if getattr(audio, "pictures", None):
            data = audio.pictures[0].data
        elif audio.tags:
            for key, value in audio.tags.items():
                if key.startswith("APIC"):
                    data = value.data
                    break
                if key == "covr" and value:
                    data = bytes(value[0])
                    break
                if key == "metadata_block_picture" and value:
                    import base64
                    from mutagen.flac import Picture
                    data = Picture(base64.b64decode(value[0])).data
                    break
        if not data or len(data) > 4 * 1024 * 1024:
            return None
        kind = "image/png" if data.startswith(b"\x89PNG") else "image/jpeg"
        return data, kind
    except Exception:
        return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        print("%s %s" % (self.address_string(), fmt % args), flush=True)

    def answer(self, status: int, data: bytes = b"", kind: str = "application/json; charset=utf-8", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD" and data:
            self.wfile.write(data)

    def problem(self, status: int, message: str):
        self.answer(status, json.dumps({"error": message}, ensure_ascii=False).encode())

    def guard(self) -> bool:
        if not allowed_peer(self.client_address[0]):
            self.problem(403, "Accesso consentito solo dalla rete di casa")
            return False
        return True

    def do_GET(self):
        self._get()

    def do_HEAD(self):
        self._get()

    def _get(self):
        if not self.guard():
            return
        path = urlsplit(self.path).path
        if path == "/health":
            return self.answer(200, b"ok", "text/plain; charset=utf-8")
        if path == "/api/tracks":
            data = json.dumps({"tracks": scan()}, ensure_ascii=False).encode("utf-8")
            return self.answer(200, data)
        if path.startswith("/audio/") or path.startswith("/cover/"):
            identifier = path.rsplit("/", 1)[-1]
            with lock:
                song = tracks.get(identifier)
            if song is None or not song.is_file():
                scan()
                with lock:
                    song = tracks.get(identifier)
            if song is None or not song.is_file():
                return self.problem(404, "Brano non trovato")
            if path.startswith("/cover/"):
                picture = cover(song)
                if picture:
                    return self.answer(200, picture[0], picture[1], {"Cache-Control": "private, max-age=3600"})
                return self.problem(404, "Copertina non disponibile")
            return self.send_audio(song)
        pages = {"/": ("index.html", "text/html; charset=utf-8"),
                 "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                 "/style.css": ("style.css", "text/css; charset=utf-8")}
        if path not in pages:
            return self.problem(404, "Pagina non trovata")
        filename, kind = pages[path]
        return self.answer(200, (WEB / filename).read_bytes(), kind)

    def send_audio(self, song: Path):
        size = song.stat().st_size
        start, end = 0, size - 1
        requested = self.headers.get("Range", "")
        if requested:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested.strip())
            if not match or (not match[1] and not match[2]):
                return self.answer(416, b"", extra={"Content-Range": f"bytes */{size}"})
            if match[1]:
                start = int(match[1])
                end = int(match[2]) if match[2] else end
            else:
                start = max(0, size - int(match[2]))
            end = min(end, size - 1)
            if start > end or start >= size:
                return self.answer(416, b"", extra={"Content-Range": f"bytes */{size}"})
        mime = mimetypes.guess_type(song.name)[0] or "application/octet-stream"
        self.send_response(206 if requested else 200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if requested:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with song.open("rb") as source:
                source.seek(start)
                remaining = end - start + 1
                while remaining:
                    block = source.read(min(128 * 1024, remaining))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining -= len(block)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def read_exact(self, target, length: int) -> int:
        remaining = length
        while remaining:
            chunk = self.rfile.read(min(256 * 1024, remaining))
            if not chunk:
                raise OSError("Trasferimento interrotto")
            target.write(chunk)
            remaining -= len(chunk)
        return length

    def read_chunked(self, target) -> int:
        """Home Assistant Ingress streams uploads with Transfer-Encoding: chunked (no Content-Length)."""
        total = 0
        while True:
            line = self.rfile.readline(1024)
            if not line:
                raise OSError("Trasferimento interrotto")
            size = int(line.split(b";", 1)[0].strip() or b"0", 16)
            if size == 0:
                while self.rfile.readline(1024) not in (b"\r\n", b"\n", b""):
                    pass
                return total
            total += size
            if total > MAX_ZIP:
                self.close_connection = True
                raise ValueError("File troppo grande")
            self.read_exact(target, size)
            self.rfile.readline(16)

    def do_DELETE(self):
        if not self.guard():
            return
        path = urlsplit(self.path).path
        if not path.startswith("/api/tracks/"):
            return self.problem(404, "Pagina non trovata")
        identifier = path.rsplit("/", 1)[-1]
        scan()
        with lock:
            song = tracks.get(identifier)
        if song is None:
            return self.problem(404, "Brano non trovato")
        song.unlink(missing_ok=True)
        folder = song.parent
        while folder != ROOT and folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()
            folder = folder.parent
        scan()
        self.answer(200, b'{"deleted": true}')

    def do_POST(self):
        if not self.guard():
            return
        parsed = urlsplit(self.path)
        if parsed.path != "/api/upload":
            return self.problem(404, "Pagina non trovata")
        if self.headers.get("X-EAC-Upload") != "1":
            return self.problem(400, "Richiesta di caricamento non valida")
        query = parse_qs(parsed.query)
        temporary = None
        try:
            relative = safe_relative(query.get("path", [""])[0])
            mime = query.get("type", [""])[0]
            chunked = "chunked" in self.headers.get("Transfer-Encoding", "").lower()
            length = -1 if chunked else int(self.headers.get("Content-Length", "-1"))
            if not chunked and (length < 1 or length > MAX_ZIP):
                self.close_connection = True
                return self.problem(413, f"{relative.name}: dimensione non valida")
            staging = ROOT / ".uploads"
            staging.mkdir(parents=True, exist_ok=True)
            temporary = staging / f"{os.getpid()}-{threading.get_ident()}.part"
            with temporary.open("wb") as target:
                length = self.read_chunked(target) if chunked else self.read_exact(target, length)
            if length < 1:
                raise ValueError(f"{relative.name}: file vuoto")
            detected = sniff(temporary)
            if detected == ".zip" or relative.suffix.lower() == ".zip":
                parent = relative.parent if relative.parent != Path(".") else None
                count = extract_zip(temporary, parent, relative.name)
                return self.answer(201, json.dumps({"saved": count}).encode())
            if length > MAX_UPLOAD:
                return self.problem(413, f"{relative.name}: file troppo grande")
            relative = final_name(relative, detected, mime)
            destination = ROOT / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            if not destination.parent.resolve().is_relative_to(ROOT.resolve()):
                raise ValueError("Percorso non valido")
            shutil.move(str(temporary), destination)
            with lock:
                metadata_cache.pop(destination, None)
            self.answer(201, json.dumps({"saved": relative.as_posix()}, ensure_ascii=False).encode())
        except zipfile.BadZipFile:
            self.problem(400, "ZIP danneggiato o non leggibile")
        except (ValueError, OSError) as exc:
            self.problem(400, str(exc))
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


class Server(ThreadingHTTPServer):
    daemon_threads = True


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    print(f"EAC Cast Musica: {ROOT} on :{PORT}; Ingress + rete locale", flush=True)
    Server(("0.0.0.0", PORT), Handler).serve_forever()
