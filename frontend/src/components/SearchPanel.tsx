import { type FormEvent, useCallback, useEffect, useState } from "react";
import { searchNotes } from "../lib/api";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import { buildGraphHref, buildNoteHref, buildSearchHref, navigateTo } from "../lib/router";
import type {
  SearchMode,
  SearchResponse,
} from "../types";
import { AppLink, NewTabIcon } from "./AppLink";

interface SearchPanelProps {
  initialQuery: string;
  initialMode: SearchMode;
  initialExceptionOnly: boolean;
}

const MODE_OPTIONS: Array<{ value: SearchMode; label: string }> = [
  { value: "hybrid", label: "ترکیبی" },
  { value: "lexical", label: "واژگانی" },
  { value: "semantic", label: "معنایی" },
];

export function SearchPanel({
  initialQuery,
  initialMode,
  initialExceptionOnly,
}: SearchPanelProps) {
  const [queryText, setQueryText] = useState(initialQuery);
  const [mode, setMode] = useState<SearchMode>(initialMode);
  const [exceptionOnly, setExceptionOnly] = useState(initialExceptionOnly);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<SearchResponse | null>(null);

  useEffect(() => {
    setQueryText(initialQuery);
    setMode(initialMode);
    setExceptionOnly(initialExceptionOnly);
  }, [initialQuery, initialMode, initialExceptionOnly]);

  const executeSearch = useCallback(
    async (
      q: string,
      searchMode: SearchMode,
      excOnly: boolean
    ) => {
      const clean = q.trim();
      if (!clean) {
        setResponse(null);
        setError(null);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const data = await searchNotes({
          q: clean,
          mode: searchMode,
          exceptionOnly: excOnly,
          limit: 30,
        });
        setResponse(data);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "جستجو انجام نشد.");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Trigger initial/URL search whenever route search params update with a query
  useEffect(() => {
    if (initialQuery.trim()) {
      void executeSearch(initialQuery, initialMode, initialExceptionOnly);
    } else {
      setResponse(null);
    }
  }, [initialQuery, initialMode, initialExceptionOnly, executeSearch]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = queryText.trim();
    if (!clean) return;
    navigateTo(
      buildSearchHref({ q: clean, mode, exceptionOnly }),
      { replace: true }
    );
    void executeSearch(clean, mode, exceptionOnly);
  };

  const handleModeSwitch = (nextMode: SearchMode) => {
    setMode(nextMode);
    if (queryText.trim()) {
      navigateTo(
        buildSearchHref({ q: queryText.trim(), mode: nextMode, exceptionOnly }),
        { replace: true }
      );
      void executeSearch(queryText.trim(), nextMode, exceptionOnly);
    }
  };

  const handleToggleException = () => {
    const next = !exceptionOnly;
    setExceptionOnly(next);
    if (queryText.trim()) {
      navigateTo(
        buildSearchHref({ q: queryText.trim(), mode, exceptionOnly: next }),
        { replace: true }
      );
      void executeSearch(queryText.trim(), mode, next);
    }
  };

  return (
    <div className="search-panel">
      <form className="search-form" onSubmit={handleSubmit}>
        <div className="search-input-row">
          <input
            type="search"
            className="text-input"
            value={queryText}
            placeholder="عبارت، احساس، یا مفهوم مورد نظر را بنویس..."
            onChange={(e) => setQueryText(e.target.value)}
          />
          <button
            type="submit"
            className="primary-btn search-submit-btn"
            disabled={loading || !queryText.trim()}
          >
            {loading ? "..." : "جستجو"}
          </button>
        </div>

        <div className="mode-switch mode-switch-three" role="group" aria-label="روش جستجو">
          {MODE_OPTIONS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={`mode-btn ${mode === item.value ? "is-active" : ""}`}
              onClick={() => handleModeSwitch(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="search-filters-row">
          <button
            type="button"
            className={`filter-pill ${exceptionOnly ? "is-active" : ""}`}
            onClick={handleToggleException}
          >
            فقط لحظه‌های استثنا
          </button>
        </div>
      </form>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {response && response.mode === "hybrid" && !response.semantic_used && (
        <p className="lens-muted-copy">
          جستجوی معنایی موقتاً در دسترس نبود؛ نتایج بر پایهٔ تطابق واژگانی نمایش داده شدند.
        </p>
      )}

      {!response && !loading && !error && (
        <p className="empty-copy">
          جستجوی ترکیبی واژه‌های متن و مفاهیم را با <code>pg_trgm</code> می‌گردد و جستجوی معنایی
          روی <strong>بسته‌های هسته‌ای (Core Bundles)</strong> انجام می‌شود (نوشته‌های بدون بستهٔ هسته‌ای فقط در جستجوی واژگانی پیدا می‌شوند).
        </p>
      )}
      {(mode === "semantic" || mode === "hybrid") && response && (
        <p className="lens-muted-copy">
          نکته: بخش معنایی فقط میان نوشته‌های دارای بستهٔ هسته‌ای (Core Bundle) جستجو می‌کند.
        </p>
      )}

      {response && response.results.length === 0 && !loading && (
        <p className="empty-copy">
          هیچ نوشته‌ای با عبارت «{response.query}» و فیلترهای فعلی پیدا نشد.
        </p>
      )}

      {response && response.results.length > 0 && (
        <>
          <div className="search-meta-bar">
            <span>{toPersianDigits(response.total)} نتیجه یافت شد</span>
          </div>

          <ul className="search-results-list">
            {response.results.map((item) => {
              const noteHref = buildNoteHref(item.node.id);
              const graphHref = buildGraphHref({ inspectNodeId: item.node.id });
              const semPct =
                item.semantic_score > 0
                  ? toPersianDigits(Math.round(item.semantic_score * 100))
                  : null;
              const matchLabel =
                item.match_type === "both"
                  ? `متن + معنا${semPct ? ` (${semPct}٪)` : ""}`
                  : item.match_type === "semantic"
                    ? `شباهت معنایی ${semPct ?? ""}٪`
                    : "تطابق واژگانی";

              return (
                <li key={item.node.id} className="search-result-card">
                  <div className="search-result-head">
                    <AppLink to={noteHref} className="link-heading">
                      {item.node.title || item.node.label}
                    </AppLink>
                    <div className="header-btn-group">
                      <span className="tag-muted">{matchLabel}</span>
                      <a
                        href={noteHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ghost-btn icon-ghost-btn"
                        aria-label="باز کردن در تب جدید"
                        title="باز کردن در تب جدید"
                      >
                        <NewTabIcon />
                      </a>
                    </div>
                  </div>

                  {item.matched_chunk ? (
                    <div className="search-chunk-hit">
                      <span className="evidence-title">
                        بستهٔ مرتبط
                        {item.matched_chunk.spans?.length ? ` · خط ${item.matched_chunk.spans.map(([start, end]) =>
                          start === end ? toPersianDigits(start + 1) : `${toPersianDigits(start + 1)} تا ${toPersianDigits(end + 1)}`,
                        ).join("، ")}` : ""}
                      </span>
                      <p className="note-row-excerpt">{item.matched_chunk.text}</p>
                    </div>
                  ) : (
                    <p className="note-row-excerpt">{item.matched_snippet}</p>
                  )}

                  <div className="search-result-foot">
                    <div className="inspector-badges">
                      <span className="note-row-date">
                        {formatJalali(item.node.occurred_at, item.node.occurred_precision)}
                      </span>
                      {item.node.is_exception && <span className="tag-exception">استثنا</span>}
                      {item.concept_names.map((cname) => (
                        <span key={cname} className="tag-muted">
                          {cname}
                        </span>
                      ))}
                    </div>
                    <AppLink to={graphHref} className="ghost-btn">
                      در گراف
                    </AppLink>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
