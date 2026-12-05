import { useCallback, useEffect, useState } from "react";
import { fetchTimeline } from "../lib/api";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import {
  buildConceptHref,
  buildGraphHref,
  buildNoteHref,
  buildTimelineHref,
  navigateTo,
} from "../lib/router";
import type {
  ConceptItem,
  DimensionItem,
  TimelineGranularity,
  TimelineResponse,
} from "../types";
import { AppLink, NewTabIcon } from "./AppLink";

interface TimelinePanelProps {
  dimensions: DimensionItem[];
  concepts: ConceptItem[];
  granularity: TimelineGranularity;
  dimensionId: number | null;
  conceptId: string | null;
  exceptionOnly: boolean;
  workspaceRevision: number;
}

export function TimelinePanel({
  dimensions,
  concepts,
  granularity,
  dimensionId,
  conceptId,
  exceptionOnly,
  workspaceRevision,
}: TimelinePanelProps) {
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchTimeline({
        granularity,
        dimensionId,
        conceptId,
        exceptionOnly,
      });
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "دریافت تایم‌لاین ناموفق بود.");
    } finally {
      setLoading(false);
    }
  }, [granularity, dimensionId, conceptId, exceptionOnly]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline, workspaceRevision]);

  const maxNoteCount = data
    ? Math.max(1, ...data.buckets.map((b) => Math.max(b.note_count, b.accepted_edge_count)))
    : 1;

  return (
    <div className="timeline-panel">
      <div className="timeline-controls">
        <div className="mode-switch mode-switch-two" role="group" aria-label="بازهٔ زمانی تایم‌لاین">
          <AppLink
            to={buildTimelineHref({
              granularity: "month",
              dimensionId,
              conceptId,
              exceptionOnly,
            })}
            replace
            className={`mode-btn ${granularity === "month" ? "is-active" : ""}`}
          >
            ماهانه (شمسی)
          </AppLink>
          <AppLink
            to={buildTimelineHref({
              granularity: "week",
              dimensionId,
              conceptId,
              exceptionOnly,
            })}
            replace
            className={`mode-btn ${granularity === "week" ? "is-active" : ""}`}
          >
            هفتگی (شمسی)
          </AppLink>
        </div>

        <div className="search-filters-row">
          <AppLink
            to={buildTimelineHref({
              granularity,
              dimensionId,
              conceptId,
              exceptionOnly: !exceptionOnly,
            })}
            replace
            className={`filter-pill ${exceptionOnly ? "is-active" : ""}`}
          >
            فقط استثناها
          </AppLink>

          {dimensions.length > 0 && (
            <select
              aria-label="فیلتر بُعد در تایم‌لاین"
              className="select-input compact-select"
              value={dimensionId !== null ? String(dimensionId) : ""}
              onChange={(e) => {
                const nextDim = e.target.value ? Number.parseInt(e.target.value, 10) : null;
                navigateTo(
                  buildTimelineHref({
                    granularity,
                    dimensionId: nextDim,
                    conceptId,
                    exceptionOnly,
                  }),
                  { replace: true }
                );
              }}
            >
              <option value="">همهٔ ابعاد</option>
              {dimensions.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          )}

          {concepts.length > 0 && (
            <select
              aria-label="فیلتر مفهوم در تایم‌لاین"
              className="select-input compact-select"
              value={conceptId ?? ""}
              onChange={(e) => {
                navigateTo(
                  buildTimelineHref({
                    granularity,
                    dimensionId,
                    conceptId: e.target.value || null,
                    exceptionOnly,
                  }),
                  { replace: true }
                );
              }}
            >
              <option value="">همهٔ مفاهیم</option>
              {concepts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {loading && !data && <p className="empty-copy">در حال ترسیم روند زمانی...</p>}

      {data && (
        <>
          <div className="timeline-kpis">
            <div className="kpi-card">
              <span className="kpi-value">{toPersianDigits(data.summary.total_notes)}</span>
              <span className="kpi-label">نوشته</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-value kpi-amber">
                {toPersianDigits(data.summary.exception_notes)}
              </span>
              <span className="kpi-label">استثنا</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-value kpi-neon">
                {toPersianDigits(data.summary.accepted_edges)}
              </span>
              <span className="kpi-label">پیوند معنادار</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-value">{toPersianDigits(data.summary.active_concepts)}</span>
              <span className="kpi-label">مفهوم فعال</span>
            </div>
          </div>

          {data.buckets.length === 0 ? (
            <p className="empty-copy">
              در این فیلتر هنوز نوشته‌ای با تاریخ وقوعِ ثبت‌شده وجود ندارد.
            </p>
          ) : (
            <div className="timeline-chart-card">
              <div className="timeline-chart-legend">
                <span className="legend-item">
                  <i className="legend-swatch swatch-note" /> نوشته‌ها
                </span>
                <span className="legend-item">
                  <i className="legend-swatch swatch-exc" /> استثناها
                </span>
                <span className="legend-item">
                  <i className="legend-swatch swatch-edge" /> پیوندهای معنادار
                </span>
              </div>

              <div className="timeline-svg-scroll">
                <svg
                  className="timeline-svg"
                  viewBox={`0 0 ${Math.max(320, data.buckets.length * 64)} 148`}
                  role="img"
                  aria-label="نمودار روند زمانی بر پایه occurred_at"
                >
                  {data.buckets.map((bucket, idx) => {
                    const xCenter = idx * 64 + 32;
                    const baseY = 114;
                    const noteH = Math.round((bucket.note_count / maxNoteCount) * 86);
                    const excH = Math.round((bucket.exception_count / maxNoteCount) * 86);
                    const edgeH = Math.round((bucket.accepted_edge_count / maxNoteCount) * 86);
                    return (
                      <g key={bucket.period_key}>
                        <rect
                          x={xCenter - 15}
                          y={baseY - noteH}
                          width={12}
                          height={Math.max(noteH, bucket.note_count > 0 ? 3 : 0)}
                          rx={3}
                          fill="#f4f4f5"
                          fillOpacity={0.78}
                        />
                        {bucket.exception_count > 0 && (
                          <rect
                            x={xCenter - 15}
                            y={baseY - excH}
                            width={12}
                            height={Math.max(excH, 3)}
                            rx={3}
                            fill="#fbbf24"
                          />
                        )}
                        <rect
                          x={xCenter + 3}
                          y={baseY - edgeH}
                          width={12}
                          height={Math.max(edgeH, bucket.accepted_edge_count > 0 ? 3 : 0)}
                          rx={3}
                          fill="#c084fc"
                          fillOpacity={0.85}
                        />
                        <text
                          x={xCenter}
                          y={132}
                          textAnchor="middle"
                          fill="#8b909a"
                          fontSize="9.5"
                          fontFamily="Vazirmatn, sans-serif"
                        >
                          {bucket.label.length > 12 ? `${bucket.label.slice(0, 11)}…` : bucket.label}
                        </text>
                      </g>
                    );
                  })}
                  <line x1="8" y1="115" x2={Math.max(312, data.buckets.length * 64 - 8)} y2="115" stroke="rgba(255,255,255,0.12)" />
                </svg>
              </div>
            </div>
          )}

          {data.buckets.length > 0 && (
            <div className="inspector-connections">
              <h4 className="connections-heading">جزئیات دوره‌های زمانی</h4>
              <ul className="timeline-bucket-list">
                {[...data.buckets].reverse().map((bucket) => {
                  const graphRangeHref = buildGraphHref({
                    fromOccurred: bucket.start_at,
                    toOccurred: bucket.end_at,
                  });
                  return (
                    <li key={bucket.period_key} className="timeline-bucket-card">
                      <div className="timeline-bucket-head">
                        <div>
                          <strong className="note-row-title">{bucket.label}</strong>
                          <p className="note-row-date">
                            {toPersianDigits(bucket.note_count)} نوشته
                            {bucket.exception_count > 0
                              ? ` · ${toPersianDigits(bucket.exception_count)} استثنا`
                              : ""}
                            {bucket.accepted_edge_count > 0
                              ? ` · ${toPersianDigits(bucket.accepted_edge_count)} پیوند معنادار`
                              : ""}
                          </p>
                        </div>
                        <AppLink to={graphRangeHref} className="ghost-btn">
                          گراف این بازه
                        </AppLink>
                      </div>

                      {(bucket.dimensions.length > 0 || bucket.concepts.length > 0) && (
                        <div className="timeline-tags-wrap">
                          {bucket.dimensions.map((d) => (
                            <span key={`d-${d.id}`} className="dim-pill is-selected">
                              {d.color && (
                                <span className="dim-dot" style={{ backgroundColor: d.color }} />
                              )}
                              <span>
                                {d.name} ({toPersianDigits(d.count)})
                              </span>
                            </span>
                          ))}
                          {bucket.concepts.map((c) => (
                            <AppLink
                              key={`c-${c.id}`}
                              to={buildConceptHref(c.id)}
                              className="filter-pill"
                            >
                              {c.name} ({toPersianDigits(c.count)})
                            </AppLink>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {data.top_concepts.length > 0 && (
            <div className="inspector-connections">
              <h4 className="connections-heading">سهم مفاهیم در این بازه</h4>
              <ul className="connection-list">
                {data.top_concepts.map((c) => (
                  <li key={c.id} className="concept-edge-row">
                    <AppLink to={buildConceptHref(c.id)} className="connection-btn">
                      <span className="connection-main">
                        {c.dimension_color && (
                          <span
                            className="dim-dot"
                            style={{ backgroundColor: c.dimension_color }}
                          />
                        )}
                        <span>{c.name}</span>
                      </span>
                      <span className="connection-score">
                        {toPersianDigits(c.count)} پیوند
                        {c.exception_count > 0
                          ? ` · ${toPersianDigits(c.exception_count)} استثنا`
                          : ""}
                      </span>
                    </AppLink>
                    <AppLink
                      to={buildGraphHref({ conceptIds: [c.id] })}
                      className="ghost-btn"
                    >
                      گراف
                    </AppLink>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="inspector-connections">
            <h4 className="connections-heading">
              لحظه‌های استثنا ({toPersianDigits(data.exception_notes.length)})
            </h4>
            {data.exception_notes.length === 0 ? (
              <p className="empty-copy">در این بازه هنوز لحظهٔ استثنایی ثبت نشده است.</p>
            ) : (
              <ul className="note-list">
                {data.exception_notes.map((exc) => {
                  const nHref = buildNoteHref(exc.id);
                  return (
                    <li key={exc.id} className="note-list-item note-row-card">
                      <AppLink to={nHref} className="note-row-link">
                        <div className="note-row-top">
                          <span className="note-row-title">{exc.title || exc.label}</span>
                          <span className="tag-exception">استثنا</span>
                        </div>
                        <p className="note-row-excerpt">{exc.excerpt}</p>
                        <div className="inspector-badges">
                          <span className="note-row-date">
                            {formatJalali(exc.occurred_at, exc.occurred_precision)}
                          </span>
                          {exc.concept_names.map((cn) => (
                            <span key={cn} className="tag-muted">
                              {cn}
                            </span>
                          ))}
                        </div>
                      </AppLink>
                      <a
                        href={nHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="note-row-newtab"
                        aria-label="باز کردن در تب جدید"
                      >
                        <NewTabIcon />
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
