"""Read-only synthetic inventory. No user selector; identity comes only from the signed grant."""

import os
import secrets

import jwt
from fastapi import FastAPI, HTTPException, Request

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
DEVICES = {
    "employee-101": [
        {"asset": "LAP-10482", "name": "MacBook Pro 14″", "warranty": "2028-03-14"},
        {"asset": "MOB-20641", "name": "iPhone", "warranty": "2027-11-04"},
    ],
    "employee-202": [
        {"asset": "LAP-35109", "name": "ThinkPad X1", "warranty": "2029-05-23"}
    ],
}


@app.get("/devices")
async def devices(req: Request):
    if not secrets.compare_digest(
        req.headers.get("authorization", ""), "Bearer " + os.environ["BUSINESS_KEY"]
    ):
        raise HTTPException(401)
    try:
        claims = jwt.decode(
            req.headers.get("x-inventory-assertion", ""),
            os.environ["VERIFY_KEY"],
            algorithms=["RS256"],
            issuer="aio-chat:waypoint",
            audience="waypoint-inventory",
            options={"require": ["sub", "exp", "iat", "scope", "run"]},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(403) from None
    if (
        claims["scope"] != "devices:read:self"
        or claims["run"] != req.headers.get("x-run")
        or claims["sub"] not in DEVICES
        or req.query_params
    ):
        raise HTTPException(403)
    return {"devices": DEVICES[claims["sub"]]}
