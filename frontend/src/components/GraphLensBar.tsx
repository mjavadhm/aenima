import { useState } from "react";
import { toPersianDigits } from "../lib/jalali";
import type {
  ConceptItem,
  DimensionItem,
  GraphFilterLogic,
  GraphFilterState,
  GraphStatusFilter,
  GraphViewMode,
} from "../types";
import { AppLink } from "./AppLink";
import {
  JalaliDateFields,
  type JalaliSelection,
  buildJalaliSelection,
  selectionToRangeBoundaryIso,
} from "./JalaliDateFields";

interface GraphLensBarProps {
  viewMode?: GraphViewMode;
  filters: GraphFilterState;
  dimensions: DimensionItem[];
  concepts: ConceptItem[];
  focusNodeLabel?: string | null;
  onChangeFilters: (next: GraphFilterState) => void;
  onResetFilters: () => void;
  onOpenDimensionManager: () => void;
  embedded?: boolean;
}

const STATUS_OPTIONS: Array<{ value: GraphStatusFilter; label: string }> = [
  { value: "all", label: "همه خط‌ها" },
  { value: "accepted", label: "فقط معنادار" },
  { value: "suggested", label: "فقط خام" },
];

export function countActiveLenses(
  filters: GraphFilterState,
  viewMode: GraphViewMode = "notes"
): number {
  let count = 0;
  if (viewMode !== "chunks") {
    if (viewMode === "notes" && filters.status !== "all") count += 1;
    if (filters.dimensionIds.length > 0) count += 1;
    if (filters.conceptIds.length > 0) count += 1;
  }
  if (filters.fromOccurred || filters.toOccurred) count += 1;
  if (filters.exceptionOnly) count += 1;
  if (filters.hideIsolated) count += 1;
  return count;
}

export function GraphLensBar({
  viewMode = "notes",
  filters,
  dimensions,
  concepts,
  focusNodeLabel,
  onChangeFilters,
  onResetFilters,
  onOpenDimensionManager,
  embedded = false,
}: GraphLensBarProps) {
  const [expanded, setExpanded] = useState(false);
  const showDrawer = embedded || expanded;
  const [fromSelection, setFromSelection] = useState<JalaliSelection>(() =>
    buildJalaliSelection(undefined, "day")
  );
  const [toSelection, setToSelection] = useState<JalaliSelection>(() =>
    buildJalaliSelection(undefined, "day")
  );

  const activeCount = countActiveLenses(filters, viewMode);

  const toggleDimension = (dimId: number) => {
    const exists = filters.dimensionIds.includes(dimId);
    const nextIds = exists
      ? filters.dimensionIds.filter((id) => id !== dimId)
      : [...filters.dimensionIds, dimId];
    onChangeFilters({ ...filters, dimensionIds: nextIds });
  };

  const toggleConcept = (conceptId: string) => {
    const exists = filters.conceptIds.includes(conceptId);
    const nextIds = exists
      ? filters.conceptIds.filter((id) => id !== conceptId)
      : [...filters.conceptIds, conceptId];
    onChangeFilters({ ...filters, conceptIds: nextIds });
  };

  const setLogic = (filterLogic: GraphFilterLogic) => {
    onChangeFilters({ ...filters, filterLogic });
  };

  const toggleFromDate = () => {
    if (filters.fromOccurred) {
      onChangeFilters({ ...filters, fromOccurred: null });
      return;
    }
    const sel = buildJalaliSelection(undefined, "day");
    setFromSelection(sel);
    onChangeFilters({
      ...filters,
      fromOccurred: selectionToRangeBoundaryIso(sel, "start"),
    });
  };

  const toggleToDate = () => {
    if (filters.toOccurred) {
      onChangeFilters({ ...filters, toOccurred: null });
      return;
    }
    const sel = buildJalaliSelection(undefined, "day");
    setToSelection(sel);
    onChangeFilters({
      ...filters,
      toOccurred: selectionToRangeBoundaryIso(sel, "end"),
    });
  };

  const updateFromSelection = (next: JalaliSelection) => {
    setFromSelection(next);
    onChangeFilters({
      ...filters,
      fromOccurred: selectionToRangeBoundaryIso(next, "start"),
    });
  };

  const updateToSelection = (next: JalaliSelection) => {
    setToSelection(next);
    onChangeFilters({
      ...filters,
      toOccurred: selectionToRangeBoundaryIso(next, "end"),
    });
  };

  return (
    <div className={embedded ? "lens-embedded" : "lens-layer"}>
      {!embedded && (
        <div className="lens-trigger-row">
          <button
            type="button"
            className={`filter-pill ${expanded || activeCount > 0 ? "is-active" : ""}`}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            لنزها{activeCount > 0 ? ` (${toPersianDigits(activeCount)})` : ""}
          </button>

          {activeCount > 0 && (
            <button type="button" className="ghost-btn lens-clear-btn" onClick={onResetFilters}>
              پاک‌کردن لنزها
            </button>
          )}
        </div>
      )}

      {!embedded && filters.focusNodeId && (
        <div className="focus-banner" role="region" aria-label="حالت تمرکز">
          <div className="focus-banner-info">
            <span className="focus-badge">تمرکز</span>
            <span className="focus-target">{focusNodeLabel || "نوشتهٔ انتخاب‌شده"}</span>
          </div>
          <div className="focus-banner-actions">
            <div className="mode-switch" role="group" aria-label="عمق همسایگی">
              <button
                type="button"
                className={`mode-btn ${filters.focusDepth === 1 ? "is-active" : ""}`}
                onClick={() => onChangeFilters({ ...filters, focusDepth: 1 })}
              >
                ۱ گام
              </button>
              <button
                type="button"
                className={`mode-btn ${filters.focusDepth === 2 ? "is-active" : ""}`}
                onClick={() => onChangeFilters({ ...filters, focusDepth: 2 })}
              >
                ۲ گام
              </button>
            </div>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onChangeFilters({ ...filters, focusNodeId: null, focusDepth: 1 })}
            >
              خروج
            </button>
          </div>
        </div>
      )}

      {showDrawer && (
        <section className="lens-drawer" aria-label="فیلترها و لنزهای گراف">
          {viewMode !== "chunks" && (
            <>
              {viewMode === "notes" && <div className="lens-group">
                <span className="lens-heading">وضعیت پیوندها</span>
                <div className="lens-chips">
                  {STATUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`filter-pill ${filters.status === opt.value ? "is-active" : ""}`}
                      onClick={() => onChangeFilters({ ...filters, status: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>}

              <div className="lens-group">
                <div className="lens-heading-row">
                  <span className="lens-heading">ابعاد ارتباط</span>
                  <div className="lens-subactions">
                    <div className="mode-switch" role="group" aria-label="منطق ترکیب فیلترها">
                      <button
                        type="button"
                        className={`mode-btn ${filters.filterLogic === "or" ? "is-active" : ""}`}
                        onClick={() => setLogic("or")}
                      >
                        هرکدام
                      </button>
                      <button
                        type="button"
                        className={`mode-btn ${filters.filterLogic === "and" ? "is-active" : ""}`}
                        onClick={() => setLogic("and")}
                      >
                        تقاطع
                      </button>
                    </div>
                    <button type="button" className="ghost-btn" onClick={onOpenDimensionManager}>
                      مدیریت ابعاد
                    </button>
                  </div>
                </div>
                <div className="lens-chips">
                  {dimensions.map((dim) => {
                    const selected = filters.dimensionIds.includes(dim.id);
                    return (
                      <button
                        key={dim.id}
                        type="button"
                        className={`dim-pill ${selected ? "is-selected" : ""}`}
                        style={
                          selected
                            ? { borderColor: dim.color, backgroundColor: `${dim.color}22` }
                            : undefined
                        }
                        onClick={() => toggleDimension(dim.id)}
                      >
                        <span className="dim-dot" style={{ backgroundColor: dim.color }} />
                        <span>{dim.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="lens-group">
                <div className="lens-heading-row">
                  <span className="lens-heading">مفاهیم</span>
                  <AppLink to="/concepts" className="ghost-btn">
                    مدیریت مفاهیم
                  </AppLink>
                </div>
                {concepts.length > 0 ? (
                  <div className="lens-chips">
                    {concepts.map((concept) => {
                      const selected = filters.conceptIds.includes(concept.id);
                      return (
                        <button
                          key={concept.id}
                          type="button"
                          className={`filter-pill ${selected ? "is-active" : ""}`}
                          onClick={() => toggleConcept(concept.id)}
                        >
                          {concept.name}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="lens-muted-copy">
                    وقتی روی یک خط معنای تازه بگذاری، مفاهیم اینجا برای فیلتر سریع ظاهر می‌شوند.
                  </p>
                )}
              </div>
            </>
          )}

          <div className="lens-group">
            <span className="lens-heading">بازهٔ زمانی وقوع (شمسی)</span>
            <div className="lens-time-controls">
              <div className="lens-time-block">
                <button
                  type="button"
                  className={`filter-pill ${filters.fromOccurred ? "is-active" : ""}`}
                  onClick={toggleFromDate}
                >
                  {filters.fromOccurred ? "حذف تاریخ شروع" : "+ از تاریخ"}
                </button>
                {filters.fromOccurred && (
                  <JalaliDateFields value={fromSelection} onChange={updateFromSelection} />
                )}
              </div>

              <div className="lens-time-block">
                <button
                  type="button"
                  className={`filter-pill ${filters.toOccurred ? "is-active" : ""}`}
                  onClick={toggleToDate}
                >
                  {filters.toOccurred ? "حذف تاریخ پایان" : "+ تا تاریخ"}
                </button>
                {filters.toOccurred && (
                  <JalaliDateFields value={toSelection} onChange={updateToSelection} />
                )}
              </div>
            </div>
          </div>

          <div className="lens-group">
            <span className="lens-heading">محدودهٔ نمایش</span>
            <div className="lens-chips">
              <button
                type="button"
                className={`filter-pill ${filters.exceptionOnly ? "is-active" : ""}`}
                onClick={() =>
                  onChangeFilters({ ...filters, exceptionOnly: !filters.exceptionOnly })
                }
              >
                استثناها + همسایگی مستقیم
              </button>
              <button
                type="button"
                className={`filter-pill ${filters.hideIsolated ? "is-active" : ""}`}
                onClick={() =>
                  onChangeFilters({ ...filters, hideIsolated: !filters.hideIsolated })
                }
              >
                مخفی‌کردن نودهای بدون خط
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
