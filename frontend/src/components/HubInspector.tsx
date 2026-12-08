import { useEffect, useRef, useState } from "react";
import { createThreadLink, fetchBundleSuggestions, fetchConceptSuggestions } from "../lib/api";
import { toPersianDigits } from "../lib/jalali";
import { buildNoteHref } from "../lib/router";
import type { BundleSuggestion, GraphEdge, GraphNode, LineSpan, ThreadWitness } from "../types";
import { AppLink } from "./AppLink";

interface Props {
  node: GraphNode | null;
  edge: GraphEdge | null;
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  sharedMode?: boolean;
  sensitivity: number;
  onSelectEdge: (id: string) => void;
  onSelectNode: (id: string) => void;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}

function lineLabel(spans: LineSpan[]): string {
  return spans.map(([start, end]) =>
    start === end ? toPersianDigits(start + 1) : `${toPersianDigits(start + 1)} تا ${toPersianDigits(end + 1)}`,
  ).join("، ");
}

function EvidenceNote({ note, evidence }: { note: GraphNode; evidence: ThreadWitness }) {
  const witness = useRef<HTMLDivElement>(null);
  const { spans, needsReview } = evidence;

  function showLine(index: number) {
    const container = witness.current;
    const line = container?.children.item(index);
    if (container && line instanceof HTMLElement) {
      container.scrollTop += line.getBoundingClientRect().top - container.getBoundingClientRect().top;
    }
  }

  useEffect(() => {
    const first = spans[0]?.[0];
    if (first !== undefined) showLine(first);
  }, [spans]);

  return (
    <section className="hub-inspector-section" aria-label={note.label}>
      <AppLink className="ghost-btn" to={buildNoteHref(note.id)}>
        باز کردن نوشته {note.title || note.label}
      </AppLink>
      {needsReview && <p className="inspector-hint">متن این نوشته عوض شده و شاهد نیاز به بازبینی داره.</p>}
      {!needsReview && spans.length === 0 && <p className="inspector-hint">برای این نوشته خط شاهدی انتخاب نشده.</p>}
      {spans.length > 0 && (
        <>
          {spans.length > 1 && (
            <div className="bundle-link-row">
              {spans.map((span) => (
                <button type="button" className="ghost-btn" key={span.join(":")} onClick={() => showLine(span[0])}>
                  خط {lineLabel([span])}
                </button>
              ))}
            </div>
          )}
          <div className="bundle-lines" role="region" aria-label="متن با خط‌های شاهد" ref={witness}>
            {note.content.split(/\r\n|\r|\n/).map((line, index) => {
              const marked = spans.some(([start, end]) => index >= start && index <= end);
              return (
                <div key={index} className={`bundle-line hub-witness-line${marked ? " is-highlighted" : ""}`}>
                  <span className="bundle-line-number">{toPersianDigits(index + 1)}</span>
                  <span className="bundle-line-text">{line || "\u00a0"}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function HubInspector({
  node, edge, nodes, edges, sharedMode = false, sensitivity, onSelectEdge, onSelectNode, onRefresh, onClose,
}: Props) {
  const [results, setResults] = useState<BundleSuggestion[] | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const isHub = node?.type === "concept";
  const evidenceNote = edge ? nodes.get(edge.source_id) : undefined;
  const shared = edge?.evidence.shared;
  const otherEvidenceNote = shared && edge ? nodes.get(edge.target_id) : undefined;
  const parallel = shared && edge ? edges.filter((link) =>
    link.source_id === edge.source_id && link.target_id === edge.target_id
  ) : [];
  const related = node ? edges.filter((link) =>
    link.graph_source_id === node.id || link.graph_target_id === node.id
  ) : [];
  const suggestions = (results ?? []).filter((item) => item.similarity >= sensitivity);
  const title = edge?.concept_name || node?.label || "پیوند نوشته و حس";

  async function search() {
    if (!node) return;
    setWorking(true);
    setError("");
    setStatus("");
    try {
      setResults(await (node.concept_id ? fetchConceptSuggestions(node.concept_id) : fetchBundleSuggestions(node.id)));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function attach(suggestion: BundleSuggestion) {
    if (!node?.concept_id) return;
    setWorking(true);
    setError("");
    setStatus("");
    try {
      await createThreadLink(suggestion.note_id, {
        content_revision: suggestion.content_revision,
        bundle_id: suggestion.bundle_id,
        concept: { concept_id: node.concept_id },
        replace_evidence: false,
      });
      setResults((previous) => previous?.filter((item) => item.note_id !== suggestion.note_id) ?? []);
      setStatus("نوشته به این حس وصل شد.");
      void onRefresh();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="inspector hub-inspector">
      <header className="inspector-header">
        <div>
          <h3 className="inspector-title">{title}</h3>
          {edge && <p className="inspector-subtitle">{shared ? "حس مشترک این دو نوشته" : "شاهد این ارتباط"}</p>}
        </div>
        <button type="button" className="ghost-btn" onClick={onClose}>بستن</button>
      </header>
      {parallel.length > 1 && (
        <div className="bundle-link-row" role="group" aria-label="حس‌های مشترک">
          {parallel.map((link) => (
            <button
              type="button" key={link.id} className="ghost-btn shared-edge-chip" aria-pressed={edge?.id === link.id}
              onClick={() => onSelectEdge(link.id)}
            >
              <span aria-hidden="true" className="dim-dot" style={{ backgroundColor: link.display_color }} />
              {link.concept_name}
            </button>
          ))}
        </div>
      )}
      {edge && evidenceNote && (
        <EvidenceNote note={evidenceNote} evidence={shared?.source ?? {
          spans: edge.evidence.spans ?? [], needsReview: edge.evidence.needs_review ?? false,
        }} />
      )}
      {shared && otherEvidenceNote && (
        <EvidenceNote note={otherEvidenceNote} evidence={shared.target} />
      )}
      {!edge && node && (
        <>
          {isHub && node.content && <p className="full-note-body">{node.content}</p>}
          {!isHub && <AppLink className="ghost-btn" to={buildNoteHref(node.id)}>باز کردن نوشته و بسته‌ها</AppLink>}
          <section className="hub-inspector-section">
            <h4>{isHub || sharedMode ? "نوشته‌های متصل" : "حس‌های متصل"}</h4>
            {related.length === 0 && <p className="inspector-hint">هنوز اتصالی ثبت نشده.</p>}
            {related.map((link) => {
              const otherId = link.source_id === node.id ? link.target_id : link.source_id;
              const label = sharedMode
                ? `${nodes.get(otherId)?.label ?? "نوشته"} · ${link.concept_name ?? ""}`
                : isHub ? nodes.get(link.source_id)?.label : link.concept_name;
              return (
                <div className="bundle-link-row" key={link.id}>
                  <button type="button" className="ghost-btn" onClick={() => onSelectEdge(link.id)}>
                    {label || "اتصال"}{link.evidence.needs_review ? " · نیاز به بازبینی" : ""}
                  </button>
                  {!isHub && !sharedMode && link.graph_target_id && (
                    <button
                      type="button" className="ghost-btn"
                      onClick={() => onSelectNode(link.graph_target_id!)}
                    >باز کردن حس</button>
                  )}
                </div>
              );
            })}
          </section>
          <section className="hub-inspector-section">
            <button type="button" className="primary-btn" disabled={working} onClick={() => void search()}>
              {working ? "در حال بررسی…" : "جست‌وجو در نوشته‌های دیگر"}
            </button>
            {error && <p className="inline-error" role="alert">{error}</p>}
            {status && <p className="inspector-hint" role="status">{status}</p>}
            {results && suggestions.length === 0 && (
              <p className="inspector-hint" role="status">با این حساسیت پیشنهادی پیدا نشد.</p>
            )}
            {suggestions.map((item) => (
              <article className="hub-suggestion" key={`${item.bundle_id}:${item.source_bundle_id}`}>
                <div className="page-title-row">
                  <AppLink className="ghost-btn" to={buildNoteHref(item.note_id)}>{item.title || "نوشتهٔ بدون عنوان"}</AppLink>
                  <span className="inspector-hint">{toPersianDigits(Math.round(item.similarity * 100))}٪</span>
                </div>
                {item.source_excerpt && (
                  <>
                    <p className="inspector-hint">از این نوشته، خط {lineLabel(item.source_spans)}</p>
                    <p className="full-note-body">{item.source_excerpt}</p>
                  </>
                )}
                <p className="inspector-hint">از نوشتهٔ پیشنهادی، خط {lineLabel(item.spans)}</p>
                <p className="full-note-body">{item.excerpt}</p>
                {isHub && (
                  <button type="button" className="ghost-btn" disabled={working} onClick={() => void attach(item)}>
                    اتصال به این حس
                  </button>
                )}
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
