"""Small stdin/stdout adapter to Graphiti. All memory extraction and retrieval is upstream."""
import asyncio
import json
import os
import sys
from datetime import datetime, timezone

os.environ["GRAPHITI_TELEMETRY_ENABLED"] = "false"


def required(name):
    value = os.getenv(name)
    if not value:
        raise ValueError(f"Set {name} in .env.local and restart PatchRecall.")
    return value


async def main(request):
    from graphiti_core import Graphiti
    from graphiti_core.llm_client.config import LLMConfig
    from neo4j import AsyncGraphDatabase

    settings = request["settings"]
    uri = required("NEO4J_URI")
    user = os.getenv("NEO4J_USER", "neo4j")
    password = required("NEO4J_PASSWORD")
    # None lets Neo4j select the authenticated user's home database. An Aura
    # hostname identifies an instance, not necessarily a database within it.
    database = os.getenv("NEO4J_DATABASE") or None
    provider = settings["memoryProvider"]
    api_key = required("GOOGLE_API_KEY" if provider == "gemini" else "OPENAI_API_KEY")
    for field in ("memoryModel", "embeddingModel", "rerankerModel"):
        if not settings.get(field):
            raise ValueError(f"Configure {field} in Engines before using memory.")
    if request["operation"] == "health":
        async with AsyncGraphDatabase.driver(uri, auth=(user, password), connection_timeout=5) as driver:
            await driver.verify_connectivity()
            async with driver.session(database=database) as session:
                result = await session.run("RETURN 1 AS ready")
                await result.consume()
                if request.get("probeWrite"):
                    probe_id = "readiness_probe_" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")
                    result = await session.run("CREATE (n:ReadinessProbe {id: $id, created_at: datetime()}) DELETE n", {"id": probe_id})
                    await result.consume()
        detail = "Graphiti imports, provider configuration, and selected Neo4j database connectivity verified."
        if request.get("probeWrite"):
            detail += " Graph write verified."
        return {"detail": detail + " Provider extraction, embedding, and semantic retrieval have not been tested by this health check."}

    config = LLMConfig(api_key=api_key, model=settings["memoryModel"], small_model=settings["memoryModel"], base_url=settings.get("memoryBaseUrl") or None)
    rerank_config = LLMConfig(api_key=api_key, model=settings["rerankerModel"], base_url=settings.get("memoryBaseUrl") or None)
    if provider == "gemini":
        from graphiti_core.llm_client.gemini_client import GeminiClient
        from graphiti_core.embedder.gemini import GeminiEmbedder, GeminiEmbedderConfig
        from graphiti_core.cross_encoder.gemini_reranker_client import GeminiRerankerClient
        from google import genai
        from gemini_scoring import GeminiScoringClient
        llm = GeminiClient(config=config)
        embedder = GeminiEmbedder(config=GeminiEmbedderConfig(api_key=api_key, embedding_model=settings["embeddingModel"], embedding_dim=768))
        reranker = GeminiRerankerClient(config=rerank_config, client=GeminiScoringClient(genai.Client(api_key=api_key)))
    else:
        from graphiti_core.llm_client.openai_client import OpenAIClient
        from graphiti_core.llm_client.openai_generic_client import OpenAIGenericClient
        from graphiti_core.embedder.openai import OpenAIEmbedder, OpenAIEmbedderConfig
        from graphiti_core.cross_encoder.openai_reranker_client import OpenAIRerankerClient
        llm = OpenAIGenericClient(config=config) if provider == "compatible" else OpenAIClient(config=config)
        embedder = OpenAIEmbedder(config=OpenAIEmbedderConfig(api_key=api_key, embedding_model=settings["embeddingModel"], base_url=settings.get("embeddingBaseUrl") or None))
        reranker = OpenAIRerankerClient(config=rerank_config)
    from graphiti_core.driver.neo4j_driver import Neo4jDriver
    graph_driver = Neo4jDriver(uri, user, password, database=database)
    graph = Graphiti(graph_driver=graph_driver, llm_client=llm, embedder=embedder, cross_encoder=reranker, max_coroutines=2)
    try:
        await graph.build_indices_and_constraints()
        namespace = request.get("namespace")
        if not namespace:
            raise ValueError("A repository namespace is required.")
        match request["operation"]:
            case "search":
                scope = namespace + "__diagnostics" if request.get("scope") == "diagnostics" else namespace
                tombstones = set(request.get("tombstones") or [])
                try:
                    async with AsyncGraphDatabase.driver(uri, auth=(user, password), connection_timeout=5) as driver:
                        async with driver.session(database=database) as session:
                            res = await session.run("MATCH (t:FactTombstone {namespace: $namespace}) RETURN t.uuid AS uuid", {"namespace": namespace})
                            recs = await res.data()
                            for r in recs:
                                if "uuid" in r:
                                    tombstones.add(r["uuid"])
                except Exception:
                    pass
                facts = await graph.search(request["query"], group_ids=[scope], num_results=12)
                filtered = [fact for fact in facts if fact.invalid_at is None and fact.uuid not in tombstones]
                return [{
                    "uuid": fact.uuid,
                    "fact": fact.fact,
                    "source": fact.episodes or [],
                    "validAt": str(fact.valid_at or ""),
                    "invalidAt": str(fact.invalid_at or ""),
                    "kind": "accepted" if any("accepted" in str(ep).lower() for ep in (fact.episodes or [])) else "checked",
                    "acceptance": "explicit_user_acceptance" if any("accepted" in str(ep).lower() for ep in (fact.episodes or [])) else "automatic_candidate_check",
                } for fact in filtered[:8]]
            case "remember":
                from graphiti_core.nodes import EpisodeType, EpisodicNode
                from graphiti_core.errors import NodeNotFoundError
                episode_id = request.get("episodeId")
                if episode_id:
                    try:
                        await EpisodicNode.get_by_uuid(graph.driver, episode_id)
                    except NodeNotFoundError:
                        initial_node = EpisodicNode(
                            uuid=episode_id,
                            name=request["name"],
                            group_id=namespace,
                            labels=[],
                            source=EpisodeType.json,
                            content=json.dumps(request["episode"]),
                            source_description=request["source"],
                            valid_at=datetime.now(timezone.utc),
                        )
                        await initial_node.save(graph.driver)
                result = await graph.add_episode(name=request["name"], episode_body=json.dumps(request["episode"]), source=EpisodeType.json,
                    source_description=request["source"], reference_time=datetime.now(timezone.utc), group_id=namespace,
                    uuid=episode_id,
                    custom_extraction_instructions="Preserve the exact observed outcome, verification status, acceptance status, commit, and provenance. Baseline checks occurred before coding; candidate checks occurred after coding. Keep their results and commits distinct. Extracted output locations are observations, not a proven root cause. A passing baseline is not an error and does not establish that a later feature works. Only explicit acceptedKnowledge expresses an approved convention. A checked candidate is not necessarily merged. Diagnostic failures and review suggestions are not verified solutions. Never generalize beyond the stated checks and repository.")
                return {"episodeId": result.episode.uuid, "facts": len(result.edges)}
            case "delete":
                from graphiti_core.edges import EntityEdge
                edge = await EntityEdge.get_by_uuid(graph.driver, request["uuid"])
                if edge.group_id not in (namespace, namespace + "__diagnostics"):
                    raise ValueError("That fact belongs to another repository.")
                await edge.delete(graph.driver)
                try:
                    async with AsyncGraphDatabase.driver(uri, auth=(user, password), connection_timeout=5) as driver:
                        async with driver.session(database=database) as session:
                            await session.run("MERGE (t:FactTombstone {uuid: $uuid}) SET t.namespace = $namespace, t.deleted_at = datetime()", {"uuid": request["uuid"], "namespace": namespace})
                except Exception:
                    pass
                return {"deleted": request["uuid"]}
            case _:
                raise ValueError("Unknown memory operation.")
    finally:
        await graph.close()


if __name__ == "__main__":
    try:
        result = asyncio.run(main(json.load(sys.stdin)))
        print("PATCHRECALL_RESULT=" + json.dumps({"ok": True, "data": result}))
    except Exception as error:
        print("PATCHRECALL_RESULT=" + json.dumps({"ok": False, "error": str(error) or type(error).__name__}))
        sys.exit(1)
