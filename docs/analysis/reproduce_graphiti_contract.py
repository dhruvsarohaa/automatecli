"""Offline regression test of the INSTALLED Graphiti API; no database/provider connection.

Run with patchrecall/.engines/graphiti/Scripts/python.exe on Windows.
Tests Graphiti episode creation and replay contracts.
"""
import asyncio
import contextlib
import importlib.metadata
import json
import os
import unittest
from pathlib import Path
from datetime import datetime, timezone

os.environ["GRAPHITI_TELEMETRY_ENABLED"] = "false"
from graphiti_core import Graphiti
from graphiti_core.nodes import EpisodeType, EpisodicNode
from graphiti_core.driver.driver import GraphProvider
from graphiti_core.errors import NodeNotFoundError


class MockDatabase:
    graph_operations_interface = None
    provider = GraphProvider.NEO4J

    def __init__(self):
        self.queries = []
        self.nodes = {}

    async def execute_query(self, query, **kwargs):
        self.queries.append((query, kwargs))
        if "uuid" in kwargs and ("MERGE (n:Episodic" in query or "SET" in query):
            self.nodes[kwargs["uuid"]] = kwargs
            return [{"uuid": kwargs["uuid"]}], None, None
        if "uuid" in kwargs and kwargs["uuid"] in self.nodes:
            d = self.nodes[kwargs["uuid"]]
            mock_record = {
                "uuid": d["uuid"],
                "name": d.get("name", "Mock Node"),
                "group_id": d.get("group_id", "test_group"),
                "source": d["source"].value if hasattr(d.get("source"), "value") else str(d.get("source", "json")),
                "source_description": d.get("source_description", "Mock description"),
                "content": d.get("content", "{}"),
                "created_at": d.get("created_at", datetime.now(timezone.utc)).isoformat() if hasattr(d.get("created_at"), "isoformat") else str(d.get("created_at", "")),
                "valid_at": d.get("valid_at", datetime.now(timezone.utc)).isoformat() if hasattr(d.get("valid_at"), "isoformat") else str(d.get("valid_at", "")),
                "entity_edges": d.get("entity_edges", []),
            }
            return [mock_record], None, None
        return [], None, None


class Span:
    def set_status(self, *a): pass
    def record_exception(self, *a): pass
    def add_attributes(self, *a, **k): pass


class Tracer:
    def start_span(self, *a):
        return contextlib.nullcontext(Span())


class TestGraphitiContract(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.driver = MockDatabase()
        self.graph = object.__new__(Graphiti)
        self.graph.tracer = Tracer()
        self.graph._resolve_request_scope = lambda group_id: (group_id, self.driver, None)
        async def ret_ep(*a, **k): return []
        self.graph.retrieve_episodes = ret_ep
        import graphiti_core.graphiti as g_mod
        async def mock_extract(*a, **k): return [], {}
        async def mock_resolve(*a, **k): return [], {}, {}
        async def mock_edges(*a, **k): return [], [], []
        async def mock_attr(*a, **k): return []
        async def mock_process(ep, *a, **k): return [], ep
        g_mod.extract_nodes = mock_extract
        g_mod.resolve_extracted_nodes = mock_resolve
        self.graph._extract_and_resolve_edges = mock_edges
        g_mod.extract_attributes_from_nodes = mock_attr
        self.graph._process_episode_data = mock_process
        self.graph.max_coroutines = 1

    async def test_f01_nonexistent_uuid_fails_without_precreation(self):
        """F01: Passing an uncreated UUID to add_episode directly raises NodeNotFoundError
        because Graphiti 0.31.1 interprets uuid as 'reprocess an existing episode'.
        """
        uuid = "nonexistent-uuid-1111-2222-333344445555"
        with self.assertRaises(NodeNotFoundError):
            await self.graph.add_episode(
                name="Test", episode_body="{}", source_description="desc",
                reference_time=datetime.now(timezone.utc), source=EpisodeType.json,
                group_id="grp", uuid=uuid
            )

    async def test_f01_first_insert_with_precreated_node(self):
        """F01: Pre-creating an EpisodicNode with designated stable ID before add_episode
        allows first-insert to succeed and retains the stable UUID.
        """
        stable_id = "11111111-1111-5111-a111-111111111111"
        now = datetime.now(timezone.utc)
        initial_node = EpisodicNode(
            uuid=stable_id,
            name="First Insert",
            group_id="grp",
            labels=[],
            source=EpisodeType.json,
            content="{}",
            source_description="desc",
            valid_at=now,
        )
        await initial_node.save(self.driver)

        result = await self.graph.add_episode(
            name="First Insert", episode_body="{}", source_description="desc",
            reference_time=now, source=EpisodeType.json,
            group_id="grp", uuid=stable_id
        )
        self.assertEqual(result.episode.uuid, stable_id)

    async def test_f01_replay_existing_episode(self):
        """F01: Replaying an already-existing episode with its UUID succeeds
        without duplicating nodes or raising errors.
        """
        stable_id = "22222222-2222-5222-a222-222222222222"
        now = datetime.now(timezone.utc)
        initial_node = EpisodicNode(
            uuid=stable_id,
            name="Replay Episode",
            group_id="grp",
            labels=[],
            source=EpisodeType.json,
            content="{}",
            source_description="desc",
            valid_at=now,
        )
        await initial_node.save(self.driver)

        # First run
        first = await self.graph.add_episode(
            name="Replay Episode", episode_body="{}", source_description="desc",
            reference_time=now, source=EpisodeType.json,
            group_id="grp", uuid=stable_id
        )
        self.assertEqual(first.episode.uuid, stable_id)

        # Replay run
        replay = await self.graph.add_episode(
            name="Replay Episode", episode_body="{}", source_description="desc",
            reference_time=now, source=EpisodeType.json,
            group_id="grp", uuid=stable_id
        )
        self.assertEqual(replay.episode.uuid, stable_id)

    async def test_f01_absent_uuid_first_create(self):
        """F01: Absent UUID generates a new episode node as standard Graphiti behavior."""
        now = datetime.now(timezone.utc)
        result = await self.graph.add_episode(
            name="Absent UUID", episode_body="{}", source_description="desc",
            reference_time=now, source=EpisodeType.json,
            group_id="grp"
        )
        self.assertIsNotNone(result.episode.uuid)


if __name__ == "__main__":
    unittest.main()
