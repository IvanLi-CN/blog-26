import { Fragment } from "react";
import { ProjectArtifactTabs } from "../../../../src/components/project-content-blocks";
import { toPublicSitePath } from "../../../lib/runtime-urls";
import "../project-handwritten.css";
import type { HandwrittenProjectContent } from "./types";

/**
 * Renders the shared handwritten paper layout. Section ids must stay aligned
 * with the headings in the project MDX files, which the sidebar uses for its TOC.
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
            strokeLinecap="round"
          />
        </svg>
        <p className="hand-subtitle">{content.subtitle}</p>
      </header>

      {content.sections.map((section, index) => (
        <section className="hand-section" id={section.id} key={section.id}>
          <div className="hand-section-head">
            <span className="hand-num">{String(index + 1).padStart(2, "0")}</span>
            <h2>{section.title}</h2>
          </div>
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
          {section.sticky && (
            <aside className="hand-sticky">
              <h3>{section.sticky.title}</h3>
              <p>{section.sticky.body}</p>
            </aside>
          )}
          {section.paragraphs?.map((paragraph, paragraphIndex) => (
            <p key={`p-${paragraphIndex}`}>{paragraph}</p>
          ))}
          {section.facts && (
            <div className="hand-facts">
              {section.facts.map((fact, factIndex) => (
                <span key={`fact-${factIndex}`}>{fact}</span>
              ))}
            </div>
          )}
          {section.principles && (
            <ul className="hand-principles">
              {section.principles.map((principle, principleIndex) => (
                <li key={`principle-${principleIndex}`}>{principle}</li>
              ))}
            </ul>
          )}
          {section.flow && (
            <div className="hand-flow">
              {section.flow.map((node, flowIndex) => (
                <Fragment key={`flow-${flowIndex}`}>
                  {flowIndex > 0 && (
                    <span className="hand-flow-arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                  <span className="hand-flow-node">{node}</span>
                </Fragment>
              ))}
            </div>
          )}
          {section.sequence && (
            <div className="hand-sequence">
              {section.sequence.map((step, stepIndex) => (
                <span key={`step-${stepIndex}`}>{step}</span>
              ))}
            </div>
          )}
          {section.failures && (
            <ul className="hand-failures">
              {section.failures.map((failure, failureIndex) => (
                <li key={`failure-${failureIndex}`}>
                  <strong>{failure.label}</strong>：{failure.body}
                </li>
              ))}
            </ul>
          )}
          {section.redNote && <p className="hand-red-note">{section.redNote}</p>}
          {section.stamp && <div className="hand-stamp">{section.stamp}</div>}
          {section.boundary && (
            <>
              <div className="hand-boundary-grid">
                <ul className="hand-no-list">
                  {section.boundary.no.map((item, itemIndex) => (
                    <li key={`no-${itemIndex}`}>{item}</li>
                  ))}
                </ul>
                <div className="hand-cost-note">
                  <p>{section.boundary.cost}</p>
                </div>
              </div>
              {section.boundary.security && (
                <p className="hand-security">{section.boundary.security}</p>
              )}
              {section.boundary.status && (
                <div className="hand-cost-note">
                  <p>{section.boundary.status}</p>
                </div>
              )}
            </>
          )}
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
