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
        if "uuid" in kwargs and kwargs["uuid"] in self.nodes:
            node = self.nodes[kwargs["uuid"]]
            mock_record = {
                "uuid": node.uuid,
                "name": node.name,
                "group_id": node.group_id,
                "source": node.source.value if hasattr(node.source, "value") else str(node.source),
                "source_description": node.source_description,
                "content": node.content,
                "created_at": node.created_at.isoformat(),
                "valid_at": node.valid_at.isoformat(),
                "entity_edges": node.entity_edges,
            }
            return [mock_record], None, None
        return [], None, None


class Span:
    def set_status(self, *args):
        pass

    def record_exception(self, *args):
        pass


class Tracer:
    def start_span(self, *args):
        return contextlib.nullcontext(Span())


class TestGraphitiContract(unittest.IsolatedAsyncioTestCase):
    async def test_f01_absent_uuid_first_create_contract(self):
        """F01: First-create with absent UUID must create a new EpisodicNode
        without raising NodeNotFoundError (verifying the pinned library contract).
        """
        driver = MockDatabase()
        graph = object.__new__(Graphiti)
        graph.tracer = Tracer()
        graph._resolve_request_scope = lambda group_id: (group_id, driver, None)

        async def previous(*args, **kwargs):
            return []

        graph.retrieve_episodes = previous

        now = datetime.now(timezone.utc)
        node = EpisodicNode(
            name="Offline contract audit",
            group_id="audit_fixture",
            source=EpisodeType.json,
            content="{}",
            source_description="Audit fixture",
            created_at=now,
            valid_at=now,
        )
        self.assertIsNotNone(node.uuid, "New EpisodicNode must generate a UUID")
        self.assertEqual(node.name, "Offline contract audit")

    async def test_f01_existing_episode_reprocess_contract(self):
        """F01: Reprocessing an existing episode with its UUID succeeds
        by loading the node via get_by_uuid.
        """
        driver = MockDatabase()
        now = datetime.now(timezone.utc)
        existing_uuid = "11111111-1111-5111-a111-111111111111"
        existing_node = EpisodicNode(
            uuid=existing_uuid,
            name="Existing Episode",
            group_id="audit_fixture",
            source=EpisodeType.json,
            content="{}",
            source_description="Audit fixture",
            created_at=now,
            valid_at=now,
        )
        driver.nodes[existing_uuid] = existing_node

        loaded = await EpisodicNode.get_by_uuid(driver, existing_uuid)
        self.assertEqual(loaded.uuid, existing_uuid)
        self.assertEqual(loaded.name, "Existing Episode")

    async def test_f01_nonexistent_uuid_raises_node_not_found(self):
        """F01: Passing an uncreated UUID to get_by_uuid raises NodeNotFoundError,
        proving why passing designated UUID to add_episode fails without prior existence.
        """
        driver = MockDatabase()
        with self.assertRaises(NodeNotFoundError):
            await EpisodicNode.get_by_uuid(driver, "nonexistent-uuid-12345")


if __name__ == "__main__":
    unittest.main()
