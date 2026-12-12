"""EAC Vision Home Assistant: ingress UI and EAC Vision LAN protocol."""
from __future__ import annotations

import asyncio
import os
import re
import secrets
import signal
from pathlib import Path
from urllib.parse import quote, urlencode

import aiohttp
from aiohttp import WSMsgType, web

from core import APP_NAME, APP_VERSION, FILE_RE, HA_REST, HA_WS, GO_API, MAX_CAMERAS, Vision
import controls

HERE = Path(__file__).resolve().parent
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
VISION_KEY = web.AppKey("vision", Vision)
WEB_SESSION_COOKIE = "eac_vision_web"
WEB_SESSIONS: set[str] = set()


def vision(request: web.Request) -> Vision:
    return request.app[VISION_KEY]


def cid_of(request: web.Request) -> str:
    cid = request.match_info.get("cid") or request.query.get("cam", "")
    if cid not in vision(request).config["cameras"]:
        raise web.HTTPNotFound(text="Telecamera non trovata")
    return cid


@web.middleware
async def ingress_only(request: web.Request, handler):
    ha_ingress = os.environ.get("EAC_DEV") == "1" or request.remote in {"172.30.32.2", "::ffff:172.30.32.2"}
    public = request.path == "/" or request.path.startswith("/web/") or request.path == "/api/login"
    session = request.cookies.get(WEB_SESSION_COOKIE, "")
    if not ha_ingress and not public and session not in WEB_SESSIONS:
        response = web.json_response({"error": "Accesso richiesto"}, status=401)
    elif not ha_ingress and request.path == "/" and session not in WEB_SESSIONS:
        response = web.FileResponse(HERE / "web" / "login.html")
    else:
        response = await handler(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@web.middleware
async def client_auth(request: web.Request, handler):
    if request.method == "OPTIONS":
        response = web.Response(status=204)
    elif request.path == "/eacnvr/info":
        response = await handler(request)
    else:
        key = request.query.get("key", "")
        if not secrets.compare_digest(key, vision(request).client_key):
            response = web.Response(status=403, text="Codice di accesso errato")
        else:
            try:
                response = await handler(request)
            except web.HTTPException as exc:
                response = exc
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


async def ezviz_list(request: web.Request) -> web.Response:
    v = vision(request)
    await v.controls.refresh_devices(force=request.query.get("force") == "1")
    cams = {}
    for cid, cam in v.config["cameras"].items():
        q = v.controls.quick(cid)
        cams[cid] = {"choice": cam.get("ezviz_device", ""), "device": v.controls.ezviz_device_for(cid),
                     "siren": bool(q["siren"]), "light": bool(q["light"]), "ptz": bool(q["ptz"]),
                     "talk": v.controls.talk_codec(cid) != "", "settings": len(v.controls.entities_for(cid))}
    return web.json_response({"devices": v.controls.ezviz_devices(), "cameras": cams})


async def index(_: web.Request) -> web.Response:
    return web.FileResponse(HERE / "web" / "index.html")


async def web_login(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except (TypeError, ValueError):
        body = {}
    key = str(body.get("key", "")).strip()
    if not secrets.compare_digest(key, vision(request).client_key):
        return web.json_response({"error": "Codice di accesso errato"}, status=401)
    token = secrets.token_urlsafe(32)
    WEB_SESSIONS.add(token)
    response = web.json_response({"ok": True})
    response.set_cookie(WEB_SESSION_COOKIE, token, max_age=30 * 24 * 3600,
                        httponly=True, samesite="Lax", path="/")
    return response


async def status(request: web.Request) -> web.Response:
    return web.json_response(vision(request).status(include_key=True))


async def motion_events(request: web.Request) -> web.Response:
    cid = cid_of(request)
    day = request.query.get("day", "")
    if not day:
        return web.json_response([])
    try:
        return web.json_response(vision(request).day_events(cid, day))
    except ValueError as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc


async def refresh(request: web.Request) -> web.Response:
    try:
        await vision(request).refresh_ha(registry=True)
    except Exception as exc:
        raise web.HTTPBadGateway(text=str(exc)) from exc
    return web.json_response(vision(request).status(include_key=True))


async def set_camera(request: web.Request) -> web.Response:
    cid = cid_of(request)
    v = vision(request)
    if not any(d["id"] == cid for d in v.discovered):
        raise web.HTTPBadRequest(text="Questa entità non è disponibile nell'integrazione ONVIF")
    body = await request.json()
    cam = v.config["cameras"][cid]
    if "source" in body or "clear_source" in body:
        raise web.HTTPBadRequest(text="Il flusso viene letto dall'integrazione ONVIF di Home Assistant")
    mode = body.get("mode", cam.get("mode", "continuous"))
    if mode not in {"off", "continuous", "motion"}:
        raise web.HTTPBadRequest(text="Modalità di registrazione non valida")
    motion_entity = str(body.get("motion_entity", cam.get("motion_entity", ""))).strip()
    if motion_entity:
        reg = next((e for e in v.registry if e.get("entity_id") == motion_entity and e.get("platform") == "onvif"
                    and motion_entity.startswith("binary_sensor.")), None)
        current = next((e for e in v.registry if e.get("entity_id") == cam["entity_id"]), None)
        if not reg or not current or reg.get("device_id") != current.get("device_id"):
            raise web.HTTPBadRequest(text="Scegli un sensore ONVIF della stessa telecamera")
    if mode == "motion" and not motion_entity:
        raise web.HTTPBadRequest(text="Per registrare al movimento serve un sensore ONVIF")
    motion_events_enabled = body.get("motion_events_enabled", cam.get("motion_events_enabled", False))
    if not isinstance(motion_events_enabled, bool):
        raise web.HTTPBadRequest(text="Stato movimenti ONVIF non valido")
    if motion_events_enabled and not motion_entity:
        raise web.HTTPBadRequest(text="Nessun sensore di movimento ONVIF per questa telecamera")
    if "ezviz_device" in body:
        choice = str(body.get("ezviz_device") or "")
        if choice and choice != "none" and choice not in {d["id"] for d in v.controls.ezviz_devices()}:
            raise web.HTTPBadRequest(text="Dispositivo EZVIZ non trovato")
        cam["ezviz_device"] = choice
    if "name" in body:
        cam["name"] = str(body["name"]).strip()[:80] or cam["name"]
    cam["mode"] = mode
    cam["motion_entity"] = motion_entity
    cam["motion_events_enabled"] = motion_events_enabled
    if "selected" in body:
        selected = v.config["selected"]
        if body["selected"] is True and cid not in selected:
            selected.append(cid)
        elif body["selected"] is False and cid in selected:
            selected.remove(cid)
    v.save()
    return web.json_response(v.public_camera(cid, cam))


async def set_storage(request: web.Request) -> web.Response:
    v = vision(request)
    body = await request.json()
    try:
        v.set_storage(str(body.get("path", "")), int(body.get("retention_days", 7)), int(body.get("max_gb", 0)))
    except (OSError, ValueError) as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc
    return web.json_response(v.storage_status())


async def set_client_key(request: web.Request) -> web.Response:
    body = await request.json()
    try:
        vision(request).set_client_key(str(body.get("key", "")).strip())
    except ValueError as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc
    return web.json_response({"client_key": vision(request).client_key})


async def set_view(request: web.Request) -> web.Response:
    body = await request.json()
    if not isinstance(body.get("show_names"), bool):
        raise web.HTTPBadRequest(text="Scelta della vista non valida")
    v = vision(request)
    v.config["show_names"] = body["show_names"]
    v.save()
    return web.json_response({"show_names": v.config["show_names"]})


async def set_view_order(request: web.Request) -> web.Response:
    v = vision(request)
    order = (await request.json()).get("order")
    selected = v.config["selected"]
    if (not isinstance(order, list) or len(order) != len(selected)
            or any(not isinstance(cid, str) for cid in order)
            or len(set(order)) != len(order) or set(order) != set(selected)):
        raise web.HTTPBadRequest(text="L'ordine deve contenere esattamente le telecamere della vista")
    v.config["selected"] = order
    v.save()
    return web.json_response({"selected_order": order})


async def snapshot(request: web.Request) -> web.Response:
    cid = cid_of(request)
    v = vision(request)
    entity = v.config["cameras"][cid]["entity_id"]
    if not v.token:
        raise web.HTTPBadGateway(text="Home Assistant non collegato")
    assert v.session
    try:
        async with v.session.get(HA_REST + "/camera_proxy/" + quote(entity, safe=""),
                                 headers={"Authorization": "Bearer " + v.token}) as upstream:
            if upstream.status != 200:
                raise web.HTTPBadGateway(text="Istantanea non disponibile")
            data = await upstream.read()
            if len(data) > 8 * 1024 * 1024:
                raise web.HTTPBadGateway(text="Istantanea troppo grande")
            return web.Response(body=data, content_type=upstream.content_type or "image/jpeg")
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        raise web.HTTPBadGateway(text="Home Assistant non risponde") from exc


async def relay_live(request: web.Request) -> web.WebSocketResponse:
    cid = cid_of(request) if "cid" in request.match_info else request.query.get("src", "")
    v = vision(request)
    if cid not in v.config["cameras"] or cid not in v.sources:
        raise web.HTTPNotFound(text="Stream non configurato")
    if not v.relay or v.relay.returncode is not None:
        raise web.HTTPBadGateway(text="Motore video non disponibile")
    assert v.session
    try:
        upstream = await v.session.ws_connect(GO_API.replace("http://", "ws://") + "/api/ws?src=" + quote(cid),
                                               heartbeat=25)
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        raise web.HTTPBadGateway(text="Stream non disponibile") from exc
    client = web.WebSocketResponse(heartbeat=25, max_msg_size=8 * 1024 * 1024)
    await client.prepare(request)

    async def pump(source, target):
        async for msg in source:
            if msg.type == WSMsgType.TEXT:
                await target.send_str(msg.data)
            elif msg.type == WSMsgType.BINARY:
                await target.send_bytes(msg.data)
            elif msg.type in {WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.ERROR}:
                break

    tasks = [asyncio.create_task(pump(client, upstream)), asyncio.create_task(pump(upstream, client))]
    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    for task in pending:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await upstream.close()
    await client.close()
    return client


async def recording_file(request: web.Request) -> web.FileResponse:
    cid = cid_of(request)
    filename = request.match_info.get("filename") or request.query.get("name", "")
    if not FILE_RE.fullmatch(filename):
        raise web.HTTPBadRequest(text="Nome registrazione non valido")
    v = vision(request)
    root = v.storage_root(require_space=False)
    if not root:
        raise web.HTTPServiceUnavailable(text="Disco/NAS non disponibile")
    path = root / cid / filename
    if not path.is_file() or path.is_symlink():
        raise web.HTTPNotFound(text="Registrazione non trovata")
    if path not in v.completed_recording_files(cid, filename[:10]):
        raise web.HTTPNotFound(text="Registrazione ancora in corso")
    # conversione H.264 a richiesta per i dispositivi che non decodificano il codec della camera
    conv = request.query.get("conv", "")
    if conv.isdigit():
        converted = await v.mp4_convert.converted_path(path, int(conv))
        if converted is not None:
            return web.FileResponse(converted, headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes"})
    compatible = await v.mp4_compat.compatible_path(path)
    return web.FileResponse(compatible, headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes"})


async def recordings(request: web.Request) -> web.Response:
    cid = cid_of(request)
    day = request.query.get("day", "")
    if day and not DAY_RE.fullmatch(day):
        raise web.HTTPBadRequest(text="Giorno non valido")
    return web.json_response(vision(request).segments(cid, day))


async def recording_days(request: web.Request) -> web.Response:
    return web.json_response(vision(request).days(cid_of(request)))


async def nvr_info(request: web.Request) -> web.Response:
    v = vision(request)
    return web.json_response({"app": "EAC Vision NVR", "name": APP_NAME, "port": 8766, "version": APP_VERSION, "hls": True,
                              "latency": int(v.config.get("latency", 0) or 0)})


def rewrite_hls_playlist(source: str, key: str) -> str:
    suffix = "&key=" + quote(key, safe="")
    source = re.sub(r'URI="([^"]+\?[^\"]+)"', lambda match: 'URI="' + match.group(1) + suffix + '"', source)
    return re.sub(r'(?m)^([^#\r\n][^\r\n]*\?[^\r\n]+)$', lambda match: match.group(1) + suffix, source)


async def hls(request: web.Request) -> web.Response:
    v = vision(request)
    if not v.relay or v.relay.returncode is not None:
        raise web.HTTPBadGateway(text="Motore video non disponibile")
    asset = request.match_info.get("asset", "")
    if asset:
        if asset not in {"playlist.m3u8", "segment.ts", "init.mp4", "segment.m4s"}:
            raise web.HTTPNotFound()
        session_id = request.query.get("id", "")
        if not re.fullmatch(r"[A-Za-z0-9]{8}", session_id):
            raise web.HTTPBadRequest(text="Sessione HLS non valida")
        query = {"id": session_id}
        if asset.startswith("segment") and request.query.get("n", "").isdigit():
            query["n"] = request.query["n"]
        upstream_path = "/api/hls/" + asset + "?" + urlencode(query)
    else:
        cid = request.query.get("src", "")
        if cid not in v.sources:
            raise web.HTTPNotFound(text="Telecamera non trovata")
        mode = request.query.get("mode", "mp4")
        if mode not in {"mp4", "ts"}:
            raise web.HTTPBadRequest(text="Formato HLS non valido")
        upstream_path = "/api/stream.m3u8?" + urlencode({"src": cid}) + ("&mp4" if mode == "mp4" else "")
    assert v.session
    attempts = 3 if asset.startswith("segment.") else 1
    for attempt in range(attempts):
        try:
            async with v.session.get(GO_API + upstream_path) as upstream:
                if upstream.status == 200:
                    data = await upstream.read()
                    if len(data) > 16 * 1024 * 1024:
                        raise web.HTTPBadGateway(text="Risposta HLS troppo grande")
                    if not asset or asset.endswith(".m3u8"):
                        data = rewrite_hls_playlist(data.decode("utf-8"), v.client_key).encode("utf-8")
                    return web.Response(body=data, headers={"Content-Type": upstream.headers.get("Content-Type", "application/octet-stream")})
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            if attempt + 1 == attempts:
                raise web.HTTPBadGateway(text="HLS non raggiungibile") from exc
        if attempt + 1 < attempts:
            await asyncio.sleep(0.3)
    raise web.HTTPBadGateway(text="HLS non disponibile")


async def nvr_cameras(request: web.Request) -> web.Response:
    v = vision(request)
    await v.controls.refresh_devices()
    asyncio.create_task(v.controls.probe_all([cid for cid, _ in v.configured()]))
    cams = [{"id": cid, "name": cam.get("name", cid), "sub": False, "snapshot": True, "mjpeg": False,
             "convert": False, "recorded": cam.get("mode") != "off" and bool(v.storage_root(require_space=False)),
             "recording": cid in v.recorders and v.recorders[cid].returncode is None,
             "recordedAudio": v.recorded_audio(cid), **v.controls.camera_flags(cid)}
            for cid, cam in v.configured()]
    return web.json_response({"name": APP_NAME, "cams": cams, "mosaic": False})


async def nvr_views(request: web.Request) -> web.Response:
    v = vision(request)
    available = {cid for cid, _ in v.configured()}
    selected = [cid for cid in v.config["selected"] if cid in available][:MAX_CAMERAS]
    layout = "L4" if len(selected) <= 4 else "L9" if len(selected) <= 9 else "L16"
    custom = []
    for view in v.config.get("views", []):
        slots = [cid if cid in available else None for cid in view.get("slots", [])]
        if any(slots):
            custom.append({"id": view["id"], "name": view["name"], "layout": view["layout"], "slots": slots})
    # Le viste create nel pannello vengono prima: le app aprono la prima della lista.
    return web.json_response(custom + [{"id": "principale", "name": "Principale", "layout": layout, "slots": selected}])


VIEW_LAYOUTS = {"L1": 1, "L2": 2, "L4": 4, "L6": 6, "L7": 7, "L8": 8, "L9": 9, "L10": 10, "L13": 13, "L16": 16}


async def set_views(request: web.Request) -> web.Response:
    """Viste multicamera condivise da tutte le app: [{id, name, layout, slots}]."""
    v = vision(request)
    body = await request.json()
    views = body.get("views") if isinstance(body, dict) else None
    if not isinstance(views, list) or len(views) > 20:
        raise web.HTTPBadRequest(text="Elenco viste non valido")
    clean = []
    for view in views:
        if not isinstance(view, dict):
            raise web.HTTPBadRequest(text="Vista non valida")
        vid = str(view.get("id", "")).strip()[:40]
        name = str(view.get("name", "")).strip()[:40]
        layout = str(view.get("layout", ""))
        slots = view.get("slots")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", vid) or not name or layout not in VIEW_LAYOUTS                 or not isinstance(slots, list) or len(slots) != VIEW_LAYOUTS[layout]                 or any(s is not None and (not isinstance(s, str) or s not in v.config["cameras"]) for s in slots):
            raise web.HTTPBadRequest(text="Vista non valida: " + (name or vid))
        clean.append({"id": vid, "name": name, "layout": layout, "slots": slots})
    v.config["views"] = clean
    v.save()
    return web.json_response({"views": clean})


async def nvr_days(request: web.Request) -> web.Response:
    return web.json_response(vision(request).days(cid_of(request)))


async def nvr_segments(request: web.Request) -> web.Response:
    return await recordings(request)


async def nvr_recent(request: web.Request) -> web.Response:
    cid = cid_of(request)
    items = vision(request).segments(cid)
    if not items:
        raise web.HTTPNotFound(text="Nessuna registrazione completata")
    item = items[-1]
    return web.json_response({"url": item["url"], "start": item["start"], "dur": item["dur"]})


async def nvr_state(request: web.Request) -> web.Response:
    if request.query.get("rev") == "1":
        try:
            await asyncio.sleep(min(25, max(0, int(request.query.get("wait", "0")))))
        except ValueError:
            pass
    return web.json_response({"rev": 1, "cams": {}})


async def notify_settings(request: web.Request) -> web.Response:
    v = vision(request)
    try:
        if request.method == "POST":
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError("Impostazioni notifiche non valide")
            await v.set_notify(body)
        return web.json_response({"targets": await v.notify_targets(), "labels": ["movimento"],
                                  "subscriptions": v.config["notify"]})
    except ValueError as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError) as exc:
        raise web.HTTPBadGateway(text="Dispositivi Home Assistant non disponibili") from exc


async def notify_test(request: web.Request) -> web.Response:
    v = vision(request)
    try:
        body = await request.json()
        await v.send_notify(str(body.get("target", "")), "EAC Vision · prova",
                            "Le notifiche sono collegate correttamente.")
        return web.json_response({"sent": True})
    except ValueError as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError) as exc:
        raise web.HTTPBadGateway(text="Notifica di prova non inviata") from exc


def make_ingress(v: Vision) -> web.Application:
    app = web.Application(middlewares=[ingress_only])
    app[VISION_KEY] = v
    if not hasattr(v, "controls"):
        v.controls = controls.Controls(v, HA_REST, HA_WS, GO_API)
    app.router.add_get("/", index)
    app.router.add_static("/web", HERE / "web", show_index=False)
    app.router.add_post("/api/login", web_login)
    app.router.add_get("/api/status", status)
    app.router.add_get("/api/events", motion_events)
    app.router.add_get("/api/notify", notify_settings)
    app.router.add_post("/api/notify", notify_settings)
    app.router.add_post("/api/notify-test", notify_test)
    app.router.add_post("/api/refresh", refresh)
    app.router.add_post("/api/cameras/{cid}", set_camera)
    app.router.add_get("/api/ezviz", ezviz_list)
    controls.add_routes(app, lambda r: vision(r).controls, cid_of, prefix="/api/cam")
    app.router.add_post("/api/storage", set_storage)
    app.router.add_post("/api/client-key", set_client_key)
    app.router.add_post("/api/view", set_view)
    app.router.add_post("/api/view/order", set_view_order)
    app.router.add_post("/api/views", set_views)
    app.router.add_get("/api/snapshot/{cid}", snapshot)
    app.router.add_get("/api/live/{cid}", relay_live)
    app.router.add_get("/api/recordings/{cid}", recordings)
    app.router.add_get("/api/days/{cid}", recording_days)
    app.router.add_get("/api/recording/{cid}/{filename}", recording_file)
    return app


def make_lan(v: Vision) -> web.Application:
    app = web.Application(middlewares=[client_auth])
    app[VISION_KEY] = v
    if not hasattr(v, "controls"):
        v.controls = controls.Controls(v, HA_REST, HA_WS, GO_API)
    app.router.add_get("/eacnvr/info", nvr_info)
    app.router.add_get("/eacnvr/cameras", nvr_cameras)
    app.router.add_get("/eacnvr/views", nvr_views)
    app.router.add_get("/eacnvr/events", motion_events)
    app.router.add_get("/eacnvr/notify", notify_settings)
    app.router.add_post("/eacnvr/notify", notify_settings)
    app.router.add_post("/eacnvr/notify-test", notify_test)
    app.router.add_get("/eacnvr/live", relay_live)
    app.router.add_get("/eacnvr/hls.m3u8", hls)
    app.router.add_get("/eacnvr/hls/{asset}", hls)
    app.router.add_get("/eacnvr/snapshot", snapshot)
    app.router.add_get("/eacnvr/days", nvr_days)
    app.router.add_get("/eacnvr/segments", nvr_segments)
    app.router.add_get("/eacnvr/recent", nvr_recent)
    app.router.add_get("/eacnvr/file", recording_file)
    app.router.add_get("/eacnvr/state", nvr_state)
    controls.add_routes(app, lambda r: vision(r).controls, cid_of)
    app.router.add_route("OPTIONS", "/{path:.*}", nvr_info)
    return app


async def main() -> None:
    v = Vision()
    await v.start()
    ingress_runner = web.AppRunner(make_ingress(v), access_log=None)
    lan_runner = web.AppRunner(make_lan(v), access_log=None)
    await ingress_runner.setup()
    await lan_runner.setup()
    try:
        await web.TCPSite(ingress_runner, "0.0.0.0", 8099).start()
        await web.TCPSite(lan_runner, "0.0.0.0", 8766).start()
        stopper = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                loop.add_signal_handler(sig, stopper.set)
            except NotImplementedError:
                pass
        print("EAC Vision Home Assistant avviato: ingress 8099, client locali 8766", flush=True)
        await stopper.wait()
    finally:
        await v.stop()
        await lan_runner.cleanup()
        await ingress_runner.cleanup()


if __name__ == "__main__":
    asyncio.run(main())
