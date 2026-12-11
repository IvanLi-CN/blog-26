import type { ReactNode } from "react";
import type { ProjectArtifact } from "../../../../src/components/project-content-blocks";

export interface HandwrittenArtifactGroup {
  title: string;
  description: string;
  items: ProjectArtifact[];
}

export interface HandwrittenDiagram {
  light: string;
  dark: string;
  mobileLight?: string;
  mobileDark?: string;
  alt: string;
  caption?: ReactNode;
  width?: number;
  height?: number;
}

export interface HandwrittenBoundary {
  no: ReactNode[];
  cost: ReactNode;
  security?: ReactNode;
  status?: ReactNode;
}

export interface HandwrittenFailure {
  label: ReactNode;
  body: ReactNode;
}

export type HandwrittenAccentKind =
  | "marginNote"
  | "pullQuote"
  | "ledger"
  | "commitLine"
  | "footnote"
  | "annotation"
  | "scribble";

export interface HandwrittenAccent {
  kind: HandwrittenAccentKind;
  content?: ReactNode;
  items?: ReactNode[];
  position?: "before" | "afterDiagram" | "after";
}

export interface HandwrittenSection {
  id: string;
  title: ReactNode;
  diagram?: HandwrittenDiagram;
  paragraphs?: ReactNode[];
  custom?: ReactNode;
  accents?: HandwrittenAccent[];
  facts?: ReactNode[];
  sticky?: { title: ReactNode; body: ReactNode };
  principles?: ReactNode[];
  flow?: ReactNode[];
  sequence?: ReactNode[];
  failures?: HandwrittenFailure[];
  redNote?: ReactNode;
  stamp?: ReactNode;
  boundary?: HandwrittenBoundary;
  artifacts?: HandwrittenArtifactGroup[];
}

export interface HandwrittenProjectContent {
  title: string;
  subtitle: ReactNode;
  sections: HandwrittenSection[];
}
