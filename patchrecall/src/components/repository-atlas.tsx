"use client";
import { useMemo, useState } from "react";
import { GitBranch, ArrowUpRight } from "@phosphor-icons/react";

type Edge = { from: string; to: string };
export function RepositoryAtlas({ edges, pending = false }: { edges: Edge[]; pending?: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const graph = useMemo(() => {
    const degree = new Map<string, number>();
    for (const edge of edges) if (edge.from !== edge.to) for (const file of [edge.from, edge.to]) degree.set(file, (degree.get(file) || 0) + 1);
    const files = [...degree.keys()].sort((a, b) => degree.get(b)! - degree.get(a)! || a.localeCompare(b)).slice(0, 8);
    const links = edges.filter(edge => edge.from !== edge.to && files.includes(edge.from) && files.includes(edge.to)).slice(0, 14);
    const nodes = files.map((file, index) => ({ file, x: index === 0 ? 330 : 330 + Math.cos((index - 1) / Math.max(1, files.length - 1) * Math.PI * 2 - Math.PI / 2) * 235, y: index === 0 ? 165 : 165 + Math.sin((index - 1) / Math.max(1, files.length - 1) * Math.PI * 2 - Math.PI / 2) * 115 }));
    return { nodes, links };
  }, [edges]);
  if (!graph.nodes.length) return <div className="repository-atlas atlas-empty"><GitBranch size={24} weight="regular" /><h3>Source connections</h3><p>{pending ? "Source inspection is in progress. Connections will appear when inspected evidence is available." : "No import relationships were found in the inspected files. The structure remains available below."}</p></div>;
  return <section className="repository-atlas" aria-label="Inspected source connections"><div className="atlas-heading"><span><GitBranch size={16} weight="regular" />Source connections</span><small>{graph.links.length} shown · {edges.length} inspected</small></div><div className="atlas-viewport" tabIndex={0} role="region" aria-label="Source map; scroll horizontally to inspect all files"><svg viewBox="0 0 660 330" role="group" aria-label="Select a file to highlight its inspected imports"><defs><marker id="atlas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--control-border)" /></marker><marker id="atlas-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)" /></marker></defs>{graph.links.map((edge, index) => {
    const from = graph.nodes.find(node => node.file === edge.from)!, to = graph.nodes.find(node => node.file === edge.to)!;
    const active = selected === edge.from || selected === edge.to;
    return <path key={index} className={`atlas-edge${active ? " atlas-edge-active" : ""}`} d={`M ${from.x} ${from.y} Q ${(from.x + to.x) / 2} ${Math.min(from.y, to.y) - 35} ${to.x} ${to.y}`} markerEnd={active ? "url(#atlas-arrow-active)" : "url(#atlas-arrow)"} />;
  })}{graph.nodes.map(node => {
    const filename = node.file.split("/").at(-1)!;
    return <g key={node.file} role="button" tabIndex={0} aria-label={`Inspect ${node.file}`} aria-pressed={selected === node.file} className={`atlas-node${selected === node.file ? " atlas-node-selected" : ""}`} transform={`translate(${node.x},${node.y})`} onClick={() => setSelected(node.file)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelected(node.file); } }}><title>{node.file}</title><rect x="-72" y="-22" width="144" height="44" rx="8" /><circle cx="-55" cy="0" r="3" /><text x="-44" y="4">{filename.length > 14 ? filename.slice(0, 12) + "…" : filename}</text></g>;
  })}</svg></div><div className="atlas-caption"><ArrowUpRight size={16} weight="regular" /><span>{selected ? selected : "Select a file to trace its connections"}</span>{selected && <button onClick={() => setSelected(null)}>Clear</button>}</div><p className="atlas-scope">Sample of inspected imports, not the complete dependency graph.</p></section>;
}
