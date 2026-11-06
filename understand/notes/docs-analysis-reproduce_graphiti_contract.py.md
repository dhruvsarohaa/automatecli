# Graphiti Contract Reproduction Script (`docs/analysis/reproduce_graphiti_contract.py`)

## Purpose
Unit test suite verifying Graphiti 0.31.1 library contract behaviors:
1. `test_client_supplied_uuid_not_found_on_raw_driver`: Reproduces `NodeNotFoundError` on custom UUID episode creation.
2. `test_empty_uuid_allows_library_generation`: Confirms omitting `uuid` lets Graphiti generate internal valid UUIDs.
3. `test_idempotent_replay`: Verifies episode replay semantics.
4. `test_namespace_isolation`: Verifies `group_id` query isolation.


## Internal Classes & Test Symbols
- `MockDatabase`: Mock Neo4j driver.
- `Span`: Tracing mock span.
- `Tracer`: Tracing mock tracer.
- `TestGraphitiContract`: Unittest test case class.
