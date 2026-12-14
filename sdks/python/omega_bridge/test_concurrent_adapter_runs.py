"""Regression tests for concurrent overlapping adapter runs on the shared bridge event loop."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path

from omega_bridge._event_loop import run_on_bridge_loop
from omega_bridge.adapters import pydantic_ai as pydantic_ai_adapter
from omega_bridge.adapters import strands as strands_adapter


class ConcurrentAdapterRunsTests(unittest.TestCase):
    def test_shared_bridge_loop_handles_16_overlapping_loop_bound_pydantic_ai_runs(self):
        bound_loop = []

        class FakeResult:
            def __init__(self, text):
                self.output = text

            def all_messages_json(self):
                return json.dumps([{"kind": "response", "text": self.output}]).encode("utf-8")

        class LoopBoundFakeAgent:
            def __init__(self):
                self._event = None

            async def run(self, prompt, message_history=None):
                current = asyncio.get_running_loop()
                if not bound_loop:
                    bound_loop.append(current)
                    self._event = asyncio.Event()
                    self._event.set()
                elif bound_loop[0] is not current:
                    raise RuntimeError("asyncio.locks.Event is bound to a different event loop")
                if current.is_closed():
                    raise RuntimeError("Event loop is closed")
                await self._event.wait()
                await asyncio.sleep(0.01)
                return FakeResult(f"reply:{prompt}")

        fake_pydantic_ai = types.ModuleType("pydantic_ai")
        fake_pydantic_ai_messages = types.ModuleType("pydantic_ai.messages")
        fake_pydantic_ai_messages.ModelMessagesTypeAdapter = types.SimpleNamespace(
            validate_json=lambda raw: json.loads(raw)
        )
        fake_pydantic_core = types.ModuleType("pydantic_core")
        fake_pydantic_core.to_jsonable_python = lambda value, **kwargs: value

        saved = {
            k: sys.modules.get(k)
            for k in ("pydantic_ai", "pydantic_ai.messages", "pydantic_core")
        }
        sys.modules["pydantic_ai"] = fake_pydantic_ai
        sys.modules["pydantic_ai.messages"] = fake_pydantic_ai_messages
        sys.modules["pydantic_core"] = fake_pydantic_core
        try:
            agent = LoopBoundFakeAgent()

            async def _run_one(i):
                events = []
                async for ev in pydantic_ai_adapter.run(
                    agent, f"req-{i}", {"previous": None, "traceparent": ""}
                ):
                    events.append(ev)
                return events

            with ThreadPoolExecutor(max_workers=16) as pool:
                futures = [pool.submit(run_on_bridge_loop, _run_one(i)) for i in range(16)]
                results = [f.result(timeout=15) for f in futures]

            self.assertEqual(len(results), 16)
            for i, events in enumerate(results):
                self.assertEqual(events[-1]["kind"], "final")
                self.assertEqual(events[-1]["output"], f"reply:req-{i}")
        finally:
            for k, prev in saved.items():
                if prev is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = prev

    def test_strands_adapter_queues_16_overlapping_runs_without_already_in_use_errors(self):
        class FakeAfterInvocationEvent:
            def __init__(self, agent, invocation_state):
                self.agent = agent
                self.invocation_state = invocation_state

        class FakeHooks:
            def get_callbacks_for(self, _event):
                return []

        class FakeAgentResult:
            def __init__(self, text):
                self.text = text
                self.interrupts = []
                self.stop_reason = "end_turn"

            def to_dict(self):
                return {"text": self.text}

        class FakeSnapshotSessionManager:
            def __init__(self, _name, storage=None):
                self.storage = storage

            async def restore_snapshot(self, _agent):
                return None

            async def save_snapshot(self, _agent, is_latest=True):
                return None

        class FakeLocalFileStorage:
            def __init__(self, path):
                self.path = path

        class NonReentrantFakeStrandsAgent:
            def __init__(self):
                self.agent_id = "strands-agent-1"
                self.hooks = FakeHooks()
                self._session_manager = None
                self.model = types.SimpleNamespace(stateful=False)
                self.aux_model = types.SimpleNamespace(stateful=False)
                self.context_manager = None
                self.memory_manager = None
                self.storage = None
                self._in_use = False
                self._snapshot = {"messages": []}

            def take_snapshot(self, preset=None, include=None):
                return dict(self._snapshot)

            def load_snapshot(self, snap):
                self._snapshot = dict(snap)

            async def stream_async(self, prompt):
                if self._in_use:
                    raise RuntimeError("Strands agent is already in use")
                self._in_use = True
                try:
                    await asyncio.sleep(0.005)
                    yield {"data": f"chunk:{prompt}"}
                    yield {"result": FakeAgentResult(f"done:{prompt}")}
                finally:
                    self._in_use = False

        fake_strands = types.ModuleType("strands")
        fake_strands.Agent = NonReentrantFakeStrandsAgent
        fake_strands_hooks = types.ModuleType("strands.hooks")
        fake_strands_hooks.AfterInvocationEvent = FakeAfterInvocationEvent
        fake_strands_session = types.ModuleType("strands.session")
        fake_strands_session.SnapshotSessionManager = FakeSnapshotSessionManager
        fake_strands_storage = types.ModuleType("strands.storage")
        fake_strands_storage.LocalFileStorage = FakeLocalFileStorage
        fake_strands_agent = types.ModuleType("strands.agent")
        fake_strands_agent_result = types.ModuleType("strands.agent.agent_result")
        fake_strands_agent_result.AgentResult = FakeAgentResult

        stub_names = (
            "strands",
            "strands.hooks",
            "strands.session",
            "strands.storage",
            "strands.agent",
            "strands.agent.agent_result",
        )
        saved = {k: sys.modules.get(k) for k in stub_names}
        sys.modules["strands"] = fake_strands
        sys.modules["strands.hooks"] = fake_strands_hooks
        sys.modules["strands.session"] = fake_strands_session
        sys.modules["strands.storage"] = fake_strands_storage
        sys.modules["strands.agent"] = fake_strands_agent
        sys.modules["strands.agent.agent_result"] = fake_strands_agent_result
        try:
            agent = NonReentrantFakeStrandsAgent()
            with tempfile.TemporaryDirectory() as tmpdir:
                async def _run_one(i):
                    tdir = Path(tmpdir) / f"t{i}"
                    tdir.mkdir(parents=True, exist_ok=True)
                    events = []
                    async for ev in strands_adapter.run(
                        agent, f"task-{i}", {"resume": None, "dataDir": str(tdir)}
                    ):
                        events.append(ev)
                    return events

                with ThreadPoolExecutor(max_workers=16) as pool:
                    futures = [pool.submit(run_on_bridge_loop, _run_one(i)) for i in range(16)]
                    results = [f.result(timeout=15) for f in futures]

                self.assertEqual(len(results), 16)
                for i, events in enumerate(results):
                    self.assertEqual(events[0], {"kind": "message", "text": f"chunk:task-{i}"})
                    self.assertEqual(events[-1], {"kind": "final", "output": {"text": f"done:task-{i}"}})
        finally:
            for k, prev in saved.items():
                if prev is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = prev


if __name__ == "__main__":
    unittest.main()
