from __future__ import annotations

import asyncio
from email.parser import BytesHeaderParser

import httpx
import pytest
from fastmcp import FastMCP

import mcpjam
from conftest import runner_config
from mcpjam.in_process import serve_in_process
from modes import eventually


async def test_cancelled_prompt_disconnects_before_late_tool_call(fixtures: dict[str, str]) -> None:
    requested = asyncio.Event()
    provider_outcome: asyncio.Future[str] = asyncio.get_running_loop().create_future()
    tool_calls = 0
    mcp = FastMCP("cancellation-fixture")

    @mcp.tool
    def guarded_count() -> int:
        nonlocal tool_calls
        tool_calls += 1
        return tool_calls

    async with httpx.AsyncClient(trust_env=False) as client:

        async def serve_model(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            try:
                request_line = await reader.readline()
                if not request_line:
                    return
                assert request_line.startswith(b"POST ")
                headers = BytesHeaderParser().parsebytes(await reader.readuntil(b"\r\n\r\n"))
                body = await reader.readexactly(int(headers["content-length"]))
                is_cancelled_prompt = b"cancel this count" in body
                if is_cancelled_prompt:
                    requested.set()
                    try:
                        if await asyncio.wait_for(reader.read(1), timeout=2) == b"":
                            if not provider_outcome.done():
                                provider_outcome.set_result("disconnected")
                            return
                    except TimeoutError:
                        # A client that stays connected gets a valid, late tool call.
                        pass
                response = await client.post(fixtures["llm"] + "/chat/completions", content=body)
                response.raise_for_status()
                writer.write(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: "
                    + str(len(response.content)).encode()
                    + b"\r\n\r\n"
                    + response.content
                )
                await writer.drain()
                if is_cancelled_prompt and not provider_outcome.done():
                    provider_outcome.set_result("answered")
            finally:
                writer.close()
                await writer.wait_closed()

        proxy = await asyncio.start_server(serve_model, "127.0.0.1", 0)
        port = proxy.sockets[0].getsockname()[1]
        async with proxy, serve_in_process(mcp) as server:
            manager = mcpjam.MCPClientManager()
            try:
                await manager.connect_to_server("local", server.config)
                runner = mcpjam.HostRunner(
                    runner_config({"llm": f"http://127.0.0.1:{port}/v1"}, await manager.get_tools(), manager)
                )
                prompt = asyncio.create_task(runner.run("cancel this count"))
                try:
                    await asyncio.wait_for(requested.wait(), timeout=5)
                finally:
                    prompt.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await prompt

                outcome = await asyncio.wait_for(provider_outcome, timeout=5)
                if outcome == "answered":
                    await eventually(lambda: tool_calls > 0)
                assert (outcome, tool_calls) == ("disconnected", 0)

                result = await runner.run("please count")
                assert (result.text, result.tools_called(), tool_calls) == ("counted", ["guarded_count"], 1)
            finally:
                await manager.disconnect_all_servers()
