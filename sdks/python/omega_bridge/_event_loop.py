"""Shared long-lived asyncio event loop for the Omega Python bridge process.

Running every adapter coroutine on one persistent loop thread guarantees that
loop-bound SDK clients (such as httpx.AsyncClient owned by Pydantic AI providers)
never fail with "Event loop is closed" or "bound to a different event loop" when
multiple HTTP requests overlap on ThreadingHTTPServer worker threads.
"""
import asyncio
import threading

_LOOP_LOCK = threading.Lock()
_BRIDGE_LOOP = None
_BRIDGE_LOOP_THREAD = None


def get_bridge_loop():
    """Return the process-wide long-lived event loop, starting its daemon thread once."""
    global _BRIDGE_LOOP, _BRIDGE_LOOP_THREAD
    with _LOOP_LOCK:
        if _BRIDGE_LOOP is not None and not _BRIDGE_LOOP.is_closed():
            return _BRIDGE_LOOP
        ready = threading.Event()
        holder = []

        def _loop_runner():
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            holder.append(loop)
            ready.set()
            loop.run_forever()

        thread = threading.Thread(target=_loop_runner, name="omega-bridge-event-loop", daemon=True)
        thread.start()
        ready.wait()
        _BRIDGE_LOOP = holder[0]
        _BRIDGE_LOOP_THREAD = thread
        return _BRIDGE_LOOP


def run_on_bridge_loop(coro):
    """Submit a coroutine to the shared bridge event loop and block until it completes."""
    loop = get_bridge_loop()
    future = asyncio.run_coroutine_threadsafe(coro, loop)
    return future.result()
