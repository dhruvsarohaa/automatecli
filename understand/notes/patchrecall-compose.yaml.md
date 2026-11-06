# Docker Compose for Neo4j (`patchrecall/compose.yaml`)

## Purpose
Defines local Neo4j 5.26 Community database service in Docker for local offline Graphiti knowledge graph storage.

## Services & Ports
- `services.neo4j`:
  - `image`: `neo4j:5.26-community`
  - `ports`: `127.0.0.1:7474:7474` (HTTP browser), `127.0.0.1:7687:7687` (Bolt protocol)
  - `environment`: `NEO4J_AUTH: "neo4j/${NEO4J_PASSWORD:?Set NEO4J_PASSWORD in .env.local}"`
  - `volumes`: `graphiti-data:/data`
  - `healthcheck`: `wget -q --spider http://localhost:7474 || exit 1` every 10s.

## Security
- Binds ports strictly to loopback (`127.0.0.1`).
