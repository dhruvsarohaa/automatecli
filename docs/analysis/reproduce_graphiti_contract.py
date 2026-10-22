"""Offline check of the INSTALLED Graphiti API; no database/provider connection.

Run with patchrecall/.engines/graphiti/Scripts/python.exe on Windows.
Only the database response and tracing are replaced. add_episode and
EpisodicNode.get_by_uuid are the real installed implementations.
"""
import asyncio
import contextlib
import importlib.metadata
import json
import os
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


async def run():
    driver = EmptyDatabase()
    graph = object.__new__(Graphiti)
    graph.tracer = Tracer()
    graph._resolve_request_scope = lambda group_id: (group_id, driver, None)

    async def previous(*args, **kwargs):
        return []

    graph.retrieve_episodes = previous
    result = {"installed_version": importlib.metadata.version("graphiti-core"), "external_requests": 0}
    try:
        await graph.add_episode(
            name="Offline contract audit", episode_body="{}", source_description="Audit fixture",
            reference_time=datetime.now(timezone.utc), source=EpisodeType.json,
            group_id="audit_fixture", uuid="11111111-1111-5111-a111-111111111111",
        )
    except Exception as error:
        result.update(exception=type(error).__name__, message=str(error), database_queries=len(driver.queries))
    assert result.get("exception") == "NodeNotFoundError", result
    assert len(driver.queries) == 1 and "MATCH (e:Episodic" in driver.queries[0], result
    result["finding_reproduced"] = True
    Path(__file__).with_name("graphiti_contract_results.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


asyncio.run(run())
