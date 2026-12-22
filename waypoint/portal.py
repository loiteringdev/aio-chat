"""The customer backend. It knows the bootstrap contract, not CopilotKit or AG-UI."""

import asyncio
import os
import secrets
import time
from dataclasses import dataclass, field

import httpx
from authlib.common.errors import AuthlibBaseError
from authlib.integrations.starlette_client import OAuth
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from joserfc.errors import JoseError
from starlette.middleware.sessions import SessionMiddleware

HOST = "http://waypoint.localhost:4180"
ISSUER = "http://127.0.0.1:4185"
AIO = "http://127.0.0.1:4184/v1"
NAMES = {"employee-101": "Alex Morgan", "employee-202": "Sam Rivera"}
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
# Only OIDC redirect state (PKCE, nonce) uses a signed transient cookie.
app.add_middleware(
    SessionMiddleware,
    secret_key=secrets.token_hex(32),
    session_cookie="wp_state",
    max_age=300,
)
oauth = OAuth()
oidc = oauth.register(
    "work",
    client_id="waypoint",
    client_secret=os.environ["OIDC_KEY"],
    server_metadata_url=ISSUER + "/.well-known/openid-configuration",
    client_kwargs={
        "scope": "openid",
        "code_challenge_method": "S256",
        "trust_env": False,
    },
)


@dataclass
class Login:
    subject: str
    expires: float
    reference: str | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


sessions: dict[str, Login] = {}


@app.middleware("http")
async def boundary(req: Request, call_next):
    if req.headers.get("host") != "waypoint.localhost:4180" or (
        req.method != "GET" and req.headers.get("origin") != HOST
    ):
        return Response(status_code=403)
    res = await call_next(req)
    res.headers["Cache-Control"] = "no-store"
    res.headers["Referrer-Policy"] = "no-referrer"
    res.headers["Content-Security-Policy"] = (
        "default-src 'self'; frame-src http://localhost:4181; script-src 'self' http://localhost:4181; frame-ancestors 'none'; base-uri 'none'"
    )
    return res


def login(req: Request):
    current = sessions.get(req.cookies.get("wp", ""))
    if not current or current.expires <= time.time():
        raise HTTPException(401)
    return current


@app.get("/login")
async def start(req: Request):
    if (
        req.cookies.get("wp") in sessions
        and sessions[req.cookies["wp"]].expires > time.time()
    ):
        return RedirectResponse("/")
    return await oidc.authorize_redirect(req, HOST + "/callback", prompt="login")


@app.get("/callback")
async def finish(req: Request):
    try:
        # Authlib checks state, nonce, issuer, client audience and ID-token signature via discovery.
        token = await oidc.authorize_access_token(req)
        claims = token["userinfo"]
        if claims["iss"] != ISSUER or claims["sub"] not in NAMES:
            raise ValueError()
    except (AuthlibBaseError, JoseError, httpx.HTTPError, KeyError, ValueError):
        raise HTTPException(401, "Restart sign in") from None
    for expired in [
        key for key, value in sessions.items() if value.expires <= time.time()
    ]:
        sessions.pop(expired)
    cookie = secrets.token_urlsafe(32)
    sessions[cookie] = Login(claims["sub"], min(time.time() + 3600, claims["exp"]))
    res = RedirectResponse("/")
    res.set_cookie("wp", cookie, httponly=True, samesite="lax")
    return res


@app.get("/me")
async def me(req: Request):
    return {"name": NAMES[login(req).subject]}


async def service(path, body):
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=4) as client:
            result = await client.post(
                AIO + path,
                json=body,
                headers={"Authorization": "Bearer " + os.environ["HOST_KEY"]},
            )
            result.raise_for_status()
            return result
    except httpx.HTTPError:
        raise HTTPException(503, "Chat service unavailable") from None


@app.post("/chat/session")
async def bootstrap(req: Request):
    member = login(req)
    async with member.lock:
        login(req)
        body = {
            "placement": "devices-sandbox",
            "origin": HOST,
            "subject": member.subject,
            "expires": int(member.expires * 1000),
        }
        if member.reference:
            body["previous"] = member.reference
        grant = (await service("/sessions", body)).json()
        member.reference = grant["reference"]
        return {"code": grant["code"]}


@app.post("/logout")
async def logout(req: Request):
    member = login(req)
    async with member.lock:
        if member.reference:
            await service("/logout", {"reference": member.reference})
        sessions.pop(req.cookies["wp"], None)
    res = Response(status_code=204)
    res.delete_cookie("wp")
    return res


@app.get("/")
async def home():
    return FileResponse("portal.html")


@app.get("/portal.js")
async def script():
    return FileResponse("portal.js", media_type="text/javascript")


@app.get("/portal.css")
async def style():
    return FileResponse("portal.css")


@app.get("/support")
async def support():
    return {
        "desk": "Waypoint service desk · extension 3100",
        "shared": "No conversation was sent.",
    }
