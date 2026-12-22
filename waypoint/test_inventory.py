"""Verify the business service's authorization contract with an isolated test issuer."""

import os
import time
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from business import app


class InventoryTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        public = (
            self.key.public_key()
            .public_bytes(
                serialization.Encoding.PEM,
                serialization.PublicFormat.SubjectPublicKeyInfo,
            )
            .decode()
        )
        self.enterContext(
            patch.dict(os.environ, BUSINESS_KEY="fixture", VERIFY_KEY=public)
        )
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            )
        )

    async def read(self, query="", **changes):
        now = int(time.time())
        claims = {
            "iss": "aio-chat:waypoint",
            "aud": "waypoint-inventory",
            "scope": "devices:read:self",
            "run": "run-1",
            "sub": "employee-101",
            "exp": now + 30,
            "iat": now,
            **changes,
        }
        return await self.client.get(
            "/devices" + query,
            headers={
                "Authorization": "Bearer fixture",
                "X-Run": "run-1",
                "X-Inventory-Assertion": jwt.encode(
                    claims, self.key, algorithm="RS256"
                ),
            },
        )

    async def test_self_only(self):
        alex = await self.read()
        self.assertEqual(alex.status_code, 200)
        self.assertIn("LAP-10482", alex.text)
        self.assertNotIn("LAP-35109", alex.text)
        self.assertEqual((await self.read("?employee=employee-202")).status_code, 403)

    async def test_delegation(self):
        for change in [
            {"exp": 0},
            {"iss": "another"},
            {"scope": "other"},
            {"aud": "another"},
            {"run": "another"},
            {"sub": "unknown"},
        ]:
            with self.subTest(change=change):
                self.assertEqual((await self.read(**change)).status_code, 403)
