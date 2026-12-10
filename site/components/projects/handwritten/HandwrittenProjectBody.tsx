import { ProjectArtifactTabs } from "../../../../src/components/project-content-blocks";
import { toPublicSitePath } from "../../../lib/runtime-urls";
import "../project-handwritten.css";
import type { HandwrittenAccent, HandwrittenProjectContent } from "./types";

function renderAccent(accent: HandwrittenAccent, key: string) {
  switch (accent.kind) {
    case "marginNote":
      return (
        <aside className="hand-margin-note" key={key}>
          {accent.content}
        </aside>
      );
    case "pullQuote":
      return (
        <p className="hand-pullquote" key={key}>
          {accent.content}
        </p>
      );
    case "ledger":
      return (
        <div className="hand-ledger" key={key}>
          {accent.items?.map((item, index) => (
            <span
              className={item === "→" ? "hand-ledger-arrow" : undefined}
              key={`ledger-${index}`}
            >
              {item}
            </span>
          ))}
        </div>
      );
    case "commitLine":
      return (
        <div className="hand-commit-line" key={key}>
          {accent.items?.map((item, index) => (
            <span key={`commit-${index}`}>{item}</span>
          ))}
        </div>
      );
    case "footnote":
      return (
        <p className="hand-footnote" key={key}>
          {accent.content}
        </p>
      );
    case "annotation":
      return (
        <p className="hand-annotation" key={key}>
          {accent.content}
        </p>
      );
    case "scribble":
      return (
        <p className="hand-scribble" key={key}>
          {accent.content}
        </p>
      );
  }
}

/**
 * Renders handwritten project pages as continuous prose. Section ids must stay
 * aligned with the headings in the project MDX files, which the sidebar uses
 * for its table of contents.
 */
export default function HandwrittenProjectBody({
  content,
}: {
  content: HandwrittenProjectContent;
}) {
  return (
    <article className="content-typography project-mdx-content project-handwritten">
      <header>
        <p className="hand-title">
          {content.title}
          <span className="dot">.</span>
        </p>
        <svg
          className="hand-underline"
          viewBox="0 0 420 12"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            className="underline-red"
            d="M2 8c54-4 108 2 162-1s108-3 162 1 70-1 92 0"
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            className="underline-blue"
            d="M18 11c58-2 116 1 174-1s116-1 174 1"
            fill="none"
            strokeWidth="1.2"
          />
        </svg>
        <p className="hand-subtitle">{content.subtitle}</p>
      </header>

      {content.sections.map((section) => (
        <section className="hand-section" id={section.id} key={section.id}>
          <h2>{section.title}</h2>
          {section.accents
            ?.filter((accent) => accent.position === "before")
            .map((accent, index) => renderAccent(accent, `accent-before-${index}`))}
          {section.diagram && (
            <>
              <div className="hand-diagram-scroll">
                <picture>
                  {section.diagram.mobileLight && (
                    <source
                      media="(max-width: 639px)"
                      srcSet={toPublicSitePath(section.diagram.mobileLight)}
                    />
                  )}
                  <img
                    className="hand-diagram hand-diagram-light"
                    src={toPublicSitePath(section.diagram.light)}
                    alt={section.diagram.alt}
                    width={section.diagram.width ?? 1000}
                    height={section.diagram.height ?? 570}
                    loading="lazy"
                    decoding="async"
                  />
                </picture>
                <picture>
                  {section.diagram.mobileDark && (
                    <source
                      media="(max-width: 639px)"
                      srcSet={toPublicSitePath(section.diagram.mobileDark)}
                    />
                  )}
                  <img
                    className="hand-diagram hand-diagram-dark"
                    src={toPublicSitePath(section.diagram.dark)}
                    alt={section.diagram.alt}
                    width={section.diagram.width ?? 1000}
                    height={section.diagram.height ?? 570}
                    loading="lazy"
                    decoding="async"
                  />
                </picture>
              </div>
              {section.diagram.caption && <p className="hand-caption">{section.diagram.caption}</p>}
            </>
          )}
          {section.accents
            ?.filter((accent) => accent.position === "afterDiagram")
            .map((accent, index) => renderAccent(accent, `accent-after-diagram-${index}`))}
          {section.paragraphs?.map((paragraph, paragraphIndex) => (
            <p key={`p-${paragraphIndex}`}>{paragraph}</p>
          ))}
          {section.accents
            ?.filter((accent) => !accent.position || accent.position === "after")
            .map((accent, index) => renderAccent(accent, `accent-after-${index}`))}
          {section.artifacts?.map((group, groupIndex) => (
            <details className="hand-artifacts" key={`artifacts-${groupIndex}`}>
              <summary>项目资料 · {group.title}</summary>
              <ProjectArtifactTabs
                title={group.title}
                description={group.description}
                items={group.items}
              />
            </details>
          ))}
        </section>
      ))}
    </article>
  );
}
