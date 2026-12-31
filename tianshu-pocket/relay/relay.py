#!/usr/bin/env python3
"""A bounded TCP forwarder, alive only for its owning SSH session.

TLS terminates at the paired Mac, never here. No persistence or request logs.
"""
import asyncio
import os
import signal
import sys

BIND_ADDRESS = os.environ.get("TIANSHU_BIND_ADDRESS", "0.0.0.0")
PORT = int(os.environ["TIANSHU_PUBLIC_PORT"])
UPSTREAM = ("127.0.0.1", int(os.environ["TIANSHU_UPSTREAM_PORT"]))
if not (1 <= PORT <= 65535 and 1 <= UPSTREAM[1] <= 65535 and PORT != UPSTREAM[1]):
    raise ValueError("请指定两个不同的有效端口")
CAPACITY = 48
CHUNK = 64 * 1024
CONNECT_TIMEOUT = 6
FIRST_BYTE_TIMEOUT = 12
WRITE_TIMEOUT = 30
IDLE_TIMEOUT = 300
MAX_LIFETIME = 6 * 60 * 60


async def forward(client, downstream):
    """Copy bytes in both directions with backpressure and TCP half-closes."""
    remote = None
    tasks = []
    clock = asyncio.get_running_loop().time
    last_activity = clock()

    async def pump(reader, writer):
        nonlocal last_activity
        while True:
            data = await reader.read(CHUNK)
            if not data:
                if writer.can_write_eof():
                    writer.write_eof()
                return
            last_activity = clock()
            writer.write(data)
            await asyncio.wait_for(writer.drain(), WRITE_TIMEOUT)

    async def expire_idle():
        while True:
            left = IDLE_TIMEOUT - (clock() - last_activity)
            if left <= 0:
                raise asyncio.TimeoutError()
            await asyncio.sleep(left)

    try:
        # Don't open an SSH channel for an idle client with no data.
        first = await asyncio.wait_for(client.read(CHUNK), FIRST_BYTE_TIMEOUT)
        if not first:
            return
        upstream, remote = await asyncio.wait_for(
            asyncio.open_connection(*UPSTREAM, limit=CHUNK), CONNECT_TIMEOUT
        )
        remote.write(first)
        await asyncio.wait_for(remote.drain(), WRITE_TIMEOUT)
        last_activity = clock()
        inbound = asyncio.create_task(pump(client, remote))
        outbound = asyncio.create_task(pump(upstream, downstream))
        pumps = asyncio.gather(inbound, outbound)
        watchdog = asyncio.create_task(expire_idle())
        tasks = [inbound, outbound, pumps, watchdog]
        done, _ = await asyncio.wait(
            [pumps, watchdog], timeout=MAX_LIFETIME, return_when=asyncio.FIRST_COMPLETED
        )
        for task in done:
            task.result()
    except (OSError, asyncio.TimeoutError, RuntimeError):
        pass
    finally:
        downstream.close()
        if remote is not None:
            remote.close()
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


async def serve(stdin_fd):
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    active = set()

    # A disconnected SSH client may leave the remote process holding the public port.
    lease = None

    def on_stdio():
        nonlocal lease
        try:
            if os.read(stdin_fd, 1) == b".":
                if lease is not None:
                    lease.cancel()
                lease = loop.call_later(55, stop.set)
                return
        except BlockingIOError:
            return
        except OSError:
            pass
        loop.remove_reader(stdin_fd)
        stop.set()

    def accept(reader, writer):
        if stop.is_set() or len(active) >= CAPACITY:
            writer.close()
            return
        task = asyncio.create_task(forward(reader, writer))
        active.add(task)
        task.add_done_callback(active.discard)

    loop.add_reader(stdin_fd, on_stdio)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    server = None
    try:
        server = await asyncio.start_server(
            accept, BIND_ADDRESS, PORT, limit=CHUNK, backlog=CAPACITY
        )
        print("LEASE_READY\nREADY", flush=True)
        await stop.wait()
    finally:
        if lease is not None:
            lease.cancel()
        stop.set()
        loop.remove_reader(stdin_fd)
        if server is not None:
            server.close()
        sessions = list(active)
        for task in sessions:
            task.cancel()
        if sessions:
            await asyncio.gather(*sessions, return_exceptions=True)
        if server is not None:
            await asyncio.wait_for(server.wait_closed(), 2)


if __name__ == "__main__":
    try:
        asyncio.run(serve(sys.stdin.fileno()))
    except (OSError, RuntimeError, ValueError):
        sys.exit("Relay unavailable")
