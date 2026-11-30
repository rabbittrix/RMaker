import { appInvoke, pickFile as openDialogFile } from "../lib/tauriBridge";
import dagre from "@dagrejs/dagre";
import {
  AlertTriangle,
  Filter,
  GitBranch,
  Hash,
  LayoutGrid,
  Maximize2,
  Shield,
  Terminal,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useState } from "react";
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Edge,
  type Node,
  type NodeProps,
  ConnectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  ReactFlowProvider,
} from "reactflow";
import "reactflow/dist/style.css";
import {
  type BuildGraph as BuildGraphData,
  type BuildEdge,
  type BuildNode,
  SUSPICIOUS_COMPILER_FLAGS,
} from "../types/graph";

type Layer = "header" | "source" | "binary";
type LangFilter = "all" | "cpp" | "c" | "rust";
type RankDir = "TB" | "LR";

const ARTIFACT_ID = "__rmake_artifact__";
const NODE_W = 248;
const NODE_H = 116;

const SUSPICIOUS_FLAGS = [
  "-fno-stack-protector",
  "-O0",
  "-DDEBUG",
  "-DLEGACY_MODE",
  "-fno-pie",
  "-fno-pic",
  "-fno-PIE",
  "-Wno-error",
  "-Wno-unused",
  "-D_FORTIFY_SOURCE=0",
];

const SAFE_FLAGS = [
  "-fstack-protector-all",
  "-fstack-protector-strong",
  "-D_FORTIFY_SOURCE=2",
  "-fPIE",
  "-fPIC",
  "-O2",
  "-O3",
  "-Wall",
  "-Wextra",
  "-Werror",
];

const LANG_COLORS = {
  cpp: {
    bg: "from-cyan-500/20 to-cyan-700/20",
    border: "border-cyan-500",
    text: "text-cyan-400",
    glow: "shadow-[0_0_30px_rgba(6,182,212,0.45)]",
    stroke: "#06b6d4",
  },
  c: {
    bg: "from-blue-500/20 to-blue-700/20",
    border: "border-blue-500",
    text: "text-blue-400",
    glow: "shadow-[0_0_30px_rgba(59,130,246,0.45)]",
    stroke: "#3b82f6",
  },
  rust: {
    bg: "from-orange-500/20 to-orange-700/20",
    border: "border-orange-500",
    text: "text-orange-400",
    glow: "shadow-[0_0_30px_rgba(249,115,22,0.45)]",
    stroke: "#f97316",
  },
  unknown: {
    bg: "from-slate-500/20 to-slate-700/20",
    border: "border-slate-500",
    text: "text-slate-400",
    glow: "",
    stroke: "#94a3b8",
  },
} as const;

type FlowNodeData = {
  build: BuildNode;
  layer: Layer;
  suspiciousFlags: string[];
  flags: string[];
};

function countSuspiciousRegex(command: string): number {
  let n = 0;
  for (const pattern of SUSPICIOUS_COMPILER_FLAGS) {
    pattern.lastIndex = 0;
    if (pattern.test(command)) n += 1;
  }
  return n;
}

function tokenizeFlags(command: string): string[] {
  return command.split(/\s+/).filter((t) => t.startsWith("-"));
}

function extractSuspiciousFlags(command: string): string[] {
  const flags = tokenizeFlags(command);
  return flags.filter((f) =>
    SUSPICIOUS_FLAGS.some((s) => f === s || f.startsWith(s)),
  );
}

function inferLayer(node: BuildNode): Layer {
  const id = node.id.replace(/\\/g, "/").toLowerCase();
  const name = node.name.toLowerCase();
  if (node.id === ARTIFACT_ID || name === "app") return "binary";
  if (
    id.includes("/include/") ||
    /\.(hpp|hxx|hh|h)$/.test(name)
  ) {
    return "header";
  }
  return "source";
}

function langMatchesFilter(lang: string, filter: LangFilter): boolean {
  if (filter === "all") return true;
  return lang === filter;
}

function filterGraph(graph: BuildGraphData, lang: LangFilter): BuildGraphData {
  if (lang === "all") return graph;
  const nodes = graph.nodes.filter((n) => langMatchesFilter(n.lang, lang));
  const ids = new Set(nodes.map((n) => n.id));
  ids.add(ARTIFACT_ID);
  const edges = graph.edges.filter(
    (e) => ids.has(e.source) && ids.has(e.target),
  );
  const hasArtifact = graph.nodes.some((n) => n.id === ARTIFACT_ID);
  const outNodes =
    hasArtifact && !nodes.some((n) => n.id === ARTIFACT_ID)
      ? [
          ...nodes,
          graph.nodes.find((n) => n.id === ARTIFACT_ID)!,
        ]
      : nodes;
  return { nodes: outNodes, edges };
}

function withArtifactNode(graph: BuildGraphData): BuildGraphData {
  const hasSources = graph.nodes.some((n) => inferLayer(n) === "source");
  if (!hasSources) return graph;

  const nodes = [...graph.nodes];
  if (!nodes.some((n) => n.id === ARTIFACT_ID)) {
    nodes.push({
      id: ARTIFACT_ID,
      name: "app (link)",
      lang: "unknown",
      command: "",
    });
  }

  const edges = [...graph.edges];
  const seen = new Set(edges.map((e) => `${e.source}|${e.target}|${e.kind}`));

  const mains = graph.nodes.filter(
    (n) =>
      inferLayer(n) === "source" &&
      (n.name === "main.cpp" ||
        n.name.endsWith("_cli.rs") ||
        n.name === "lib.rs"),
  );
  const linkSources =
    mains.length > 0
      ? mains
      : graph.nodes.filter((n) => inferLayer(n) === "source").slice(0, 8);

  for (const src of linkSources) {
    const key = `${src.id}|${ARTIFACT_ID}|link`;
    if (!seen.has(key)) {
      seen.add(key);
      edges.push({ source: src.id, target: ARTIFACT_ID, kind: "link" });
    }
  }

  return { nodes, edges };
}

function layoutWithinLayer(
  layerNodes: Node<FlowNodeData>[],
  rankdir: RankDir,
): Node<FlowNodeData>[] {
  if (layerNodes.length === 0) return [];

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: rankdir === "TB" ? "LR" : "TB",
    nodesep: 90,
    ranksep: 48,
    marginx: 24,
    marginy: 24,
  });

  layerNodes.forEach((node) => {
    g.setNode(node.id, { width: NODE_W, height: NODE_H });
  });

  try {
    dagre.layout(g);
  } catch {
    /* use grid fallback below */
  }

  return layerNodes.map((node, index) => {
    const pos = g.node(node.id);
    const gridX = (index % 6) * (NODE_W + 56);
    const gridY = Math.floor(index / 6) * (NODE_H + 40);
    const x =
      pos && Number.isFinite(pos.x) ? pos.x - NODE_W / 2 : gridX;
    const y =
      pos && Number.isFinite(pos.y) ? pos.y - NODE_H / 2 : gridY;
    return { ...node, position: { x, y } };
  });
}

function getLayoutedElements(
  nodes: Node<FlowNodeData>[],
  edges: Edge[],
  rankdir: RankDir,
): { nodes: Node<FlowNodeData>[]; edges: Edge[] } {
  const byLayer: Record<Layer, Node<FlowNodeData>[]> = {
    header: [],
    source: [],
    binary: [],
  };

  for (const node of nodes) {
    byLayer[node.data.layer].push(node);
  }

  const layerOrder: Layer[] =
    rankdir === "TB" ? ["header", "source", "binary"] : ["header", "source", "binary"];

  const layerOffset = rankdir === "TB" ? NODE_H + 120 : NODE_W + 140;
  const layerBase = rankdir === "TB" ? 48 : 48;

  const placed: Node<FlowNodeData>[] = [];

  for (let li = 0; li < layerOrder.length; li++) {
    const layer = layerOrder[li];
    const subset = layoutWithinLayer(byLayer[layer], rankdir);

    let minX = 0;
    let minY = 0;
    if (subset.length > 0) {
      minX = Math.min(...subset.map((n) => n.position.x));
      minY = Math.min(...subset.map((n) => n.position.y));
    }

    for (const node of subset) {
      const nx = node.position.x - minX + 80;
      const ny = node.position.y - minY;
      const position =
        rankdir === "TB"
          ? { x: nx, y: layerBase + li * layerOffset + ny }
          : { x: layerBase + li * layerOffset + nx, y: ny + 80 };

      placed.push({
        ...node,
        position,
        targetPosition:
          rankdir === "LR" ? Position.Left : Position.Top,
        sourcePosition:
          rankdir === "LR" ? Position.Right : Position.Bottom,
      });
    }
  }

  const nodeIds = new Set(placed.map((n) => n.id));
  const validEdges = edges.filter(
    (e) => nodeIds.has(e.source) && nodeIds.has(e.target),
  );

  return { nodes: placed, edges: validEdges };
}

function mapToFlow(
  graph: BuildGraphData,
  rankdir: RankDir,
): { nodes: Node<FlowNodeData>[]; edges: Edge[] } {
  const flowNodes: Node<FlowNodeData>[] = graph.nodes.map((n) => {
    const layer = inferLayer(n);
    const flags = tokenizeFlags(n.command);
    return {
      id: n.id,
      type: "custom",
      position: { x: 0, y: 0 },
      data: {
        build: n,
        layer,
        flags,
        suspiciousFlags: extractSuspiciousFlags(n.command),
      },
    };
  });

  const flowEdges: Edge[] = graph.edges.map((e, i) => {
    const isLink = e.kind === "link";
    const isInclude = e.kind === "include" || e.kind === "mod";
    const stroke = isLink ? "#06b6d4" : isInclude ? "#a855f7" : "#bc13fe";
    return {
      id: `edge-${i}-${e.source}-${e.target}`,
      source: e.source,
      target: e.target,
      type: "smoothstep",
      animated: isLink,
      style: { stroke, strokeWidth: 3 },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
        width: 22,
        height: 22,
      },
      label: e.kind,
      labelStyle: { fill: "var(--rf-label-text)", fontSize: 11, fontWeight: 600 },
      labelBgStyle: { fill: "var(--rf-label-bg)", fillOpacity: 0.92 },
      labelBgPadding: [8, 4] as [number, number],
      labelBgBorderRadius: 4,
    };
  });

  return getLayoutedElements(flowNodes, flowEdges, rankdir);
}

function CustomNode({
  data,
  selected,
  sourcePosition = Position.Bottom,
  targetPosition = Position.Top,
}: NodeProps<FlowNodeData>) {
  const { build, layer, suspiciousFlags } = data;
  const palette =
    LANG_COLORS[build.lang as keyof typeof LANG_COLORS] ?? LANG_COLORS.unknown;
  const hasWarnings =
    suspiciousFlags.length > 0 || countSuspiciousRegex(build.command) > 0;

  return (
    <div
      className={`relative min-w-[240px] max-w-[280px] rounded-xl border-2 bg-gradient-to-br p-5 backdrop-blur-sm ${palette.bg} ${palette.border} ${palette.glow} ${
        selected ? "ring-2 ring-white/40" : ""
      } ${hasWarnings ? "ring-2 ring-red-500/80" : ""}`}
      style={{ width: NODE_W }}
    >
      <Handle
        type="target"
        position={targetPosition}
        className="!h-2 !w-2 !border-2 !border-slate-900 !bg-purple-400"
      />
      {hasWarnings && (
        <div className="absolute -right-3 -top-3 flex h-7 w-7 animate-pulse items-center justify-center rounded-full bg-red-500 shadow-lg">
          <AlertTriangle className="h-4 w-4 text-[#fff]" />
        </div>
      )}
      <div className={`mb-2 font-mono text-xs font-semibold uppercase ${palette.text}`}>
        {build.lang}
      </div>
      <div className="mb-1 text-base font-bold leading-snug text-white">
        {build.name}
      </div>
      <div className="font-mono text-xs capitalize text-slate-500">{layer}</div>
      {hasWarnings && (
        <div className="mt-2 font-mono text-xs text-red-400">
          {suspiciousFlags.length || countSuspiciousRegex(build.command)} suspicious
        </div>
      )}
      <Handle
        type="source"
        position={sourcePosition}
        className="!h-2 !w-2 !border-2 !border-slate-900 !bg-cyan-400"
      />
    </div>
  );
}

const nodeTypes = { custom: CustomNode };

function CommandHighlight({ command }: { command: string }) {
  if (!command) {
    return <span className="text-slate-500">No command recorded.</span>;
  }
  return (
    <InputMono className="leading-relaxed">
      {command.split(" ").map((word, i) => {
        const isSuspicious = SUSPICIOUS_FLAGS.some(
          (f) => word === f || word.startsWith(f),
        );
        const isSafe = SAFE_FLAGS.includes(word);
        return (
          <span
            key={i}
            className={
              isSuspicious
                ? "rounded bg-red-500/15 px-0.5 text-red-400"
                : isSafe
                  ? "rounded bg-emerald-500/15 px-0.5 text-emerald-400"
                  : "text-slate-300"
            }
          >
            {word}{" "}
          </span>
        );
      })}
    </InputMono>
  );
}

function InputMono({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`break-all rounded-lg border border-surface-border bg-field p-3 font-mono text-xs ${className}`}
    >
      {children}
    </div>
  );
}

function NodeDetailPanel({
  node,
  edges,
  onClose,
}: {
  node: BuildNode | null;
  edges: BuildEdge[];
  onClose: () => void;
}) {
  if (!node) return null;

  const incoming = edges.filter((e) => e.target === node.id);
  const outgoing = edges.filter((e) => e.source === node.id);
  const suspiciousFlags = extractSuspiciousFlags(node.command);
  const flags = tokenizeFlags(node.command);
  const layer = inferLayer(node);
  const palette =
    LANG_COLORS[node.lang as keyof typeof LANG_COLORS] ?? LANG_COLORS.unknown;

  return (
    <motion.aside
      initial={{ x: 24, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 24, opacity: 0 }}
      className="flex w-full max-w-md shrink-0 flex-col border-l border-cyan-900/30 bg-panel shadow-2xl"
    >
      <div className="flex items-start justify-between border-b border-surface-border p-5">
        <div className="min-w-0 pr-2">
          <h3 className="text-lg font-bold text-white">{node.name}</h3>
          <p className="truncate font-mono text-[11px] text-slate-500">{node.id}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white"
          aria-label="Close panel"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-auto p-5 text-sm">
        <span
          className={`inline-block rounded-full border px-3 py-1 font-mono text-xs ${palette.border} bg-gradient-to-r ${palette.bg} ${palette.text}`}
        >
          {node.lang} • {layer}
        </span>

        <dl className="grid grid-cols-2 gap-2 rounded-lg border border-surface-border bg-black/25 p-3 text-xs">
          <div>
            <dt className="text-slate-500">Incoming</dt>
            <dd className="text-white">{incoming.length}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Outgoing</dt>
            <dd className="text-white">{outgoing.length}</dd>
          </div>
        </dl>

        <div>
          <p className="mb-2 flex items-center gap-2 text-xs font-bold text-neon-cyan">
            <Terminal className="h-4 w-4" />
            Compiler command
          </p>
          <CommandHighlight command={node.command} />
        </div>

        <div>
          <p className="mb-2 flex items-center gap-2 text-xs font-bold text-neon-purple">
            <Hash className="h-4 w-4" />
            Flags analysis
          </p>
          {suspiciousFlags.length > 0 && (
            <motion.div layout className="mb-2">
              <p className="mb-1 text-xs text-red-400">
                Suspicious ({suspiciousFlags.length})
              </p>
              <div className="flex flex-wrap gap-1">
                {suspiciousFlags.map((flag) => (
                  <span
                    key={flag}
                    className="rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-mono text-xs text-red-400"
                  >
                    {flag}
                  </span>
                ))}
              </div>
            </motion.div>
          )}
          <p className="mb-1 text-xs text-emerald-400">Secure</p>
          <div className="flex flex-wrap gap-1">
            {flags.filter((f) => SAFE_FLAGS.includes(f)).map((flag) => (
              <span
                key={flag}
                className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs text-emerald-400"
              >
                {flag}
              </span>
            ))}
          </div>
        </div>

        <motion.div
          layout
          className="rounded-lg border border-cyan-500/30 bg-gradient-to-r from-cyan-500/10 to-purple-500/10 p-4"
        >
          <p className="mb-2 flex items-center gap-2 text-xs font-bold text-white">
            <Shield className="h-4 w-4 text-cyan-400" />
            Security score
          </p>
          <div className="flex items-center gap-3">
            <span className="text-3xl font-bold text-white">
              {suspiciousFlags.length === 0
                ? "A+"
                : suspiciousFlags.length <= 2
                  ? "B"
                  : "C-"}
            </span>
            <span className="text-xs text-slate-400">
              {suspiciousFlags.length === 0
                ? "Production-ready security"
                : "Review suspicious flags before deployment"}
            </span>
          </div>
        </motion.div>

        <motion.div layout>
          <p className="mb-2 text-xs font-medium uppercase tracking-wider text-neon-cyan">
            Dependencies (out)
          </p>
          <ul className="max-h-28 space-y-1 overflow-auto font-mono text-xs text-slate-400">
            {outgoing.length === 0 && <li className="text-slate-600">None</li>}
            {outgoing.map((e) => (
              <li key={`${e.source}-${e.target}`}>
                → {e.target.split(/[/\\]/).pop()}{" "}
                <span className="text-slate-600">({e.kind})</span>
              </li>
            ))}
          </ul>
        </motion.div>

        <motion.div layout>
          <p className="mb-2 text-xs font-medium uppercase tracking-wider text-neon-purple">
            Used by (in)
          </p>
          <ul className="max-h-28 space-y-1 overflow-auto font-mono text-xs text-slate-400">
            {incoming.length === 0 && <li className="text-slate-600">None</li>}
            {incoming.map((e) => (
              <li key={`${e.source}-${e.target}`}>
                ← {e.source.split(/[/\\]/).pop()}
              </li>
            ))}
          </ul>
        </motion.div>
      </div>
    </motion.aside>
  );
}

function GraphCanvas({
  embedded,
  onExpand,
}: {
  embedded?: boolean;
  onExpand?: () => void;
}) {
  const { fitView } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeData>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [baseGraph, setBaseGraph] = useState<BuildGraphData | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [rankdir, setRankdir] = useState<RankDir>("TB");

  const enrichedGraph = useMemo(
    () => (baseGraph ? withArtifactNode(baseGraph) : null),
    [baseGraph],
  );

  const relayout = useCallback(
    (graph: BuildGraphData, rank: RankDir, filter: LangFilter) => {
      const filtered = filterGraph(graph, filter);
      const { nodes: laidNodes, edges: laidEdges } = mapToFlow(filtered, rank);
      setNodes(laidNodes);
      setEdges(laidEdges);
      setSelectedId(null);
      requestAnimationFrame(() => {
        void fitView({ padding: 0.18, duration: 350, minZoom: 0.25 });
      });
    },
    [fitView],
  );

  const loadFromPath = useCallback(async (path: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const graph = await appInvoke<BuildGraphData>("parse_compile_commands", {
        path,
      });
      setBaseGraph(graph);
      setSourcePath(path);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enrichedGraph) return;
    relayout(enrichedGraph, rankdir, langFilter);
  }, [enrichedGraph, rankdir, langFilter, relayout]);

  const pickFile = useCallback(async () => {
    const selected = await openDialogFile({
      filters: [{ name: "compile_commands.json", extensions: ["json"] }],
      title: "Load compile_commands.json",
    });
    if (selected) {
      await loadFromPath(selected);
    }
  }, [loadFromPath]);

  useEffect(() => {
    void (async () => {
      try {
        const defaultPath = await appInvoke<string | null>(
          "default_compile_commands_path",
        );
        if (defaultPath) await loadFromPath(defaultPath);
      } catch {
        /* optional */
      }
    })();
  }, [loadFromPath]);

  const stats = useMemo(() => {
    const g = enrichedGraph
      ? filterGraph(enrichedGraph, langFilter)
      : { nodes: [], edges: [] };
    const langs = { cpp: 0, c: 0, rust: 0 };
    let suspicious = 0;
    for (const n of g.nodes) {
      if (n.id === ARTIFACT_ID) continue;
      if (n.lang === "cpp") langs.cpp += 1;
      else if (n.lang === "c") langs.c += 1;
      else if (n.lang === "rust") langs.rust += 1;
      suspicious += extractSuspiciousFlags(n.command).length;
    }
    return {
      total: g.nodes.filter((n) => n.id !== ARTIFACT_ID).length,
      edges: g.edges.length,
      suspicious,
      langs,
    };
  }, [enrichedGraph, langFilter]);

  const selectedNode = useMemo(() => {
    if (!selectedId || !enrichedGraph) return null;
    return enrichedGraph.nodes.find((n) => n.id === selectedId) ?? null;
  }, [enrichedGraph, selectedId]);

  const panelEdges = enrichedGraph
    ? filterGraph(enrichedGraph, langFilter).edges
    : [];

  const canvasHeight = embedded ? 320 : 700;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className={`flex h-full flex-col gap-4 ${embedded ? "min-h-0" : ""}`}
    >
      {!embedded ? (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-white">
              <GitBranch className="h-8 w-8 text-cyan-400" />
              Build Dependency Graph
            </h1>
            <p className="text-slate-400">
              Parsed from{" "}
              <code className="text-cyan-400">compile_commands.json</code>
            </p>
            {sourcePath && (
              <p className="mt-1 truncate font-mono text-xs text-slate-600">
                {sourcePath}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void pickFile()}
            className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-cyan-400 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            Load compile_commands.json
          </button>
        </header>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">
            {stats.total} units · {stats.edges} edges
          </p>
          {onExpand && (
            <button
              type="button"
              onClick={onExpand}
              className="text-xs text-neon-cyan hover:underline"
            >
              Open full graph
            </button>
          )}
        </div>
      )}

      {!embedded && (
        <>
          <motion.div layout className="flex flex-wrap items-center gap-6 text-sm">
            <span>
              <span className="text-lg font-bold text-cyan-400">{stats.total}</span>{" "}
              <span className="text-slate-400">units</span>
            </span>
            <span>
              <span className="text-lg font-bold text-purple-400">{stats.edges}</span>{" "}
              <span className="text-slate-400">edges</span>
            </span>
            <span>
              <span className="text-lg font-bold text-red-400">{stats.suspicious}</span>{" "}
              <span className="text-slate-400">suspicious hits</span>
            </span>
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-xs text-cyan-400">
              cpp: {stats.langs.cpp}
            </span>
            <span className="rounded border border-blue-500/30 bg-blue-500/10 px-2 py-1 text-xs text-blue-400">
              c: {stats.langs.c}
            </span>
            <span className="rounded border border-orange-500/30 bg-orange-500/10 px-2 py-1 text-xs text-orange-400">
              rust: {stats.langs.rust}
            </span>
          </motion.div>

          <div className="flex flex-wrap items-center gap-2">
            {(["all", "cpp", "c", "rust"] as LangFilter[]).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setLangFilter(lang)}
                className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                  langFilter === lang
                    ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-400"
                    : "border-surface-border bg-field text-slate-400 hover:border-slate-600"
                }`}
              >
                <Filter className="h-3 w-3" />
                {lang}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setRankdir("TB")}
              className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm ${
                rankdir === "TB"
                  ? "border-purple-500/50 bg-purple-500/20 text-purple-400"
                  : "border-surface-border text-slate-400"
              }`}
            >
              <GitBranch className="h-3 w-3" />
              Layout: TB
            </button>
            <button
              type="button"
              onClick={() => setRankdir("LR")}
              className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm ${
                rankdir === "LR"
                  ? "border-purple-500/50 bg-purple-500/20 text-purple-400"
                  : "border-surface-border text-slate-400"
              }`}
            >
              <LayoutGrid className="h-3 w-3" />
              Layout: LR
            </button>
            <button
              type="button"
              onClick={() => void fitView({ padding: 0.18, duration: 280 })}
              className="inline-flex items-center gap-1 rounded-lg border border-surface-border px-3 py-1.5 text-sm text-slate-400 hover:text-white"
            >
              <Maximize2 className="h-3 w-3" />
              Fit view
            </button>
          </div>
        </>
      )}

      {loadError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-300">
          {loadError}
        </div>
      )}

      <motion.div
        layout
        className={`flex min-h-0 overflow-hidden rounded-xl border border-cyan-900/30 bg-panel ${
          embedded ? "flex-1" : ""
        }`}
        style={{ height: embedded ? undefined : canvasHeight }}
      >
        <div
          className="relative h-full min-h-[280px] min-w-0 flex-1"
          style={{ minHeight: embedded ? canvasHeight : canvasHeight }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes}
            nodesDraggable
            nodesConnectable={false}
            elementsSelectable
            panOnDrag
            panOnScroll
            zoomOnScroll
            zoomOnPinch
            selectNodesOnDrag={false}
            onNodeClick={(_, node) => {
              if (node.id === ARTIFACT_ID) return;
              setSelectedId(node.id);
            }}
            onPaneClick={() => setSelectedId(null)}
            connectionMode={ConnectionMode.Loose}
            minZoom={0.12}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
            defaultEdgeOptions={{
              type: "smoothstep",
              style: { strokeWidth: 3 },
            }}
            edgesFocusable={false}
            className="touch-none"
          >
            <Background color="var(--rf-dot)" gap={24} size={2} />
            <Controls showInteractive={false} className="!border-surface-border !bg-surface-elevated" />
          </ReactFlow>
        </div>

        {!embedded && (
          <AnimatePresence>
            {selectedNode && (
              <NodeDetailPanel
                node={selectedNode}
                edges={panelEdges}
                onClose={() => setSelectedId(null)}
              />
            )}
          </AnimatePresence>
        )}
      </motion.div>
    </motion.div>
  );
}

interface BuildGraphProps {
  embedded?: boolean;
  onExpand?: () => void;
}

export function BuildGraph(props: BuildGraphProps) {
  return (
    <ReactFlowProvider>
      <GraphCanvas {...props} />
    </ReactFlowProvider>
  );
}