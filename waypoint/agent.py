"""Customer-owned AG-UI agent; the model chooses intent, never a person or an API URL."""

import os
import secrets
from datetime import UTC, datetime
from uuid import uuid4

import httpx
from ag_ui.core import (
    ActivitySnapshotEvent,
    RunAgentInput,
    RunErrorEvent,
    RunFinishedEvent,
    RunStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
)
from ag_ui.encoder import EventEncoder
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


async def intent(client, text):
    if os.environ.get("LOCAL_MODEL") != "1":
        return any(
            word in text.lower()
            for word in ("device", "warranty", "laptop", "equipment")
        )
    result = await client.post(
        "http://127.0.0.1:4186/v1/chat/completions",
        headers={"Authorization": "Bearer " + os.environ["MODEL_KEY"]},
        json={
            "model": "waypoint",
            "temperature": 0,
            "max_tokens": 8,
            "messages": [
                {
                    "role": "system",
                    "content": "Classify intent. Reply equipment for questions about assigned devices, inventory, computers, phones or warranties. Reply other for anything else.",
                },
                {"role": "user", "content": text},
            ],
            "grammar": 'root ::= "equipment" | "other"',
        },
    )
    result.raise_for_status()
    return result.json()["choices"][0]["message"]["content"].strip() == "equipment"


@app.post("/agent")
async def run(req: Request, body: RunAgentInput):
    if not secrets.compare_digest(
        req.headers.get("authorization", ""), "Bearer " + os.environ["AGENT_KEY"]
    ) or not req.headers.get("x-inventory-assertion"):
        raise HTTPException(401)
    if (
        len(body.messages) != 1
        or body.messages[0].role != "user"
        or not isinstance(body.messages[0].content, str)
        or body.tools
        or body.context
        or body.state
        or body.forwarded_props
    ):
        raise HTTPException(400)
    ids = {"thread_id": body.thread_id, "run_id": body.run_id}

    def encode(event):
        return EventEncoder().encode(event)

    async def events():
        yield encode(RunStartedEvent(**ids, protocol_version="1.0"))
        try:
            inventory = None
            async with httpx.AsyncClient(trust_env=False, timeout=5) as client:
                if await intent(client, body.messages[0].content):
                    response = await client.get(
                        "http://127.0.0.1:4183/devices",
                        headers={
                            "Authorization": "Bearer " + os.environ["BUSINESS_KEY"],
                            "X-Inventory-Assertion": req.headers[
                                "x-inventory-assertion"
                            ],
                            "X-Run": body.run_id,
                        },
                    )
                    response.raise_for_status()
                    inventory = {
                        "devices": response.json()["devices"],
                        "asOf": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                    }
        except (httpx.HTTPError, KeyError, ValueError, IndexError):
            yield encode(RunErrorEvent(message="Unable to check equipment."))
            return
        msg = str(uuid4())
        text = (
            "Here is the equipment assigned to your account."
            if inventory
            else "I can only check your own devices and their warranties."
        )
        yield encode(TextMessageStartEvent(message_id=msg, role="assistant"))
        yield encode(TextMessageContentEvent(message_id=msg, delta=text))
        yield encode(TextMessageEndEvent(message_id=msg))
        if inventory:
            yield encode(
                ActivitySnapshotEvent(
                    message_id=str(uuid4()),
                    activity_type="device.inventory.v1",
                    content=inventory,
                )
            )
        yield encode(RunFinishedEvent(**ids))

    return StreamingResponse(events(), media_type="text/event-stream")
