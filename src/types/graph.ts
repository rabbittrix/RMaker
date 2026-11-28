export interface BuildNode {
  id: string;
  name: string;
  lang: string;
  command: string;
}

export interface BuildEdge {
  source: string;
  target: string;
  kind: string;
}

export interface BuildGraph {
  nodes: BuildNode[];
  edges: BuildEdge[];
}

export const SUSPICIOUS_COMPILER_FLAGS: RegExp[] = [
  /-fno-stack-protector\b/,
  /-z\s*,?\s*execstack\b/,
  /-D_FORTIFY_SOURCE=0\b/,
  /-mexec-model=small\b/,
  /--disable-all-security\b/,
  /-Wno-error\b/,
];