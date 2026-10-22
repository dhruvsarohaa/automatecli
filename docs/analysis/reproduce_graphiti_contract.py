"""Offline regression test of the INSTALLED Graphiti API; no database/provider connection.

Run with patchrecall/.engines/graphiti/Scripts/python.exe on Windows.
Tests that add_episode with a designated UUID creates a new episode without raising NodeNotFoundError.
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
from graphiti_core.nodes import EpisodeType
from graphiti_core.driver.driver import GraphProvider


class EmptyDatabase:
    graph_operations_interface = None
    provider = GraphProvider.NEO4J

    def __init__(self):
        self.queries = []

    async def execute_query(self, query, **kwargs):
        self.queries.append(query)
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
    async def test_f01_new_episode_uuid_contract(self):
        """F01 Regression Test: add_episode with a designated UUID must successfully
        create a new episode and return it without raising NodeNotFoundError.
        """
        driver = EmptyDatabase()
        graph = object.__new__(Graphiti)
        graph.tracer = Tracer()
        graph._resolve_request_scope = lambda group_id: (group_id, driver, None)

        async def previous(*args, **kwargs):
            return []

        graph.retrieve_episodes = previous

        episode = await graph.add_episode(
            name="Offline contract audit",
            episode_body="{}",
            source_description="Audit fixture",
            reference_time=datetime.now(timezone.utc),
            source=EpisodeType.json,
            group_id="audit_fixture",
            uuid="11111111-1111-5111-a111-111111111111",
        )
        self.assertIsNotNone(episode, "add_episode must return an episode object")
        self.assertEqual(getattr(episode, "uuid", None), "11111111-1111-5111-a111-111111111111")


if __name__ == "__main__":
    unittest.main()
