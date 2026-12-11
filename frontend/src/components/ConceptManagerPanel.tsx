import { type FormEvent, useCallback, useEffect, useState } from "react";
import {
  createConcept,
  deleteConcept,
  fetchConceptDetail,
  mergeConcepts,
  splitConcept,
  updateConcept,
} from "../lib/api";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import {
  buildConceptHref,
  buildGraphHref,
  buildNoteHref,
  navigateTo,
} from "../lib/router";
import type { ConceptDetailItem, ConceptItem, DimensionItem, LineSpan } from "../types";
import { AppLink, NewTabIcon } from "./AppLink";

function formatSpanBadge(spans: LineSpan[]): string {
  if (!spans.length) return "بدون خط مشخص";
  return spans
    .map(([start, end]) =>
      start === end ? `خط ${toPersianDigits(start + 1)}` : `خط ${toPersianDigits(start + 1)}–${toPersianDigits(end + 1)}`
    )
    .join("، ");
}

interface ConceptManagerPanelProps {
  concepts: ConceptItem[];
  dimensions: DimensionItem[];
  selectedConceptId: string | null;
  onRefresh: () => Promise<void>;
}

export function ConceptManagerPanel({
  concepts,
  dimensions,
  selectedConceptId,
  onRefresh,
}: ConceptManagerPanelProps) {
  const [filterText, setFilterText] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDimId, setNewDimId] = useState<string>("");
  const [newDesc, setNewDesc] = useState("");

  const [detail, setDetail] = useState<ConceptDetailItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [actionMode, setActionMode] = useState<"none" | "edit" | "merge" | "split" | "delete">(
    "none"
  );
  const [editName, setEditName] = useState("");
  const [editDimId, setEditDimId] = useState<string>("");
  const [editDesc, setEditDesc] = useState("");

  const [mergeTargetId, setMergeTargetId] = useState("");

  const [splitNoteIds, setSplitNoteIds] = useState<string[]>([]);
  const [splitDestination, setSplitDestination] = useState<"new" | "existing">("new");
  const [splitNewName, setSplitNewName] = useState("");
  const [splitTargetId, setSplitTargetId] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDetail = useCallback(async (cid: string) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const data = await fetchConceptDetail(cid);
      setDetail(data);
      setEditName(data.concept.name);
      setEditDimId(data.concept.dimension_id ? String(data.concept.dimension_id) : "");
      setEditDesc(data.concept.description ?? "");
    } catch (err: unknown) {
      setDetail(null);
      setDetailError(err instanceof Error ? err.message : "دریافت جزئیات مفهوم ناموفق بود.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    setActionMode("none");
    setError(null);
    setMergeTargetId("");
    setSplitNoteIds([]);
    setSplitNewName("");
    setSplitTargetId("");

    if (selectedConceptId) {
      void loadDetail(selectedConceptId);
    } else {
      setDetail(null);
      setDetailError(null);
    }
  }, [selectedConceptId, concepts, loadDetail]);

  const dimensionById = new Map(dimensions.map((d) => [d.id, d]));

  const handleCreateConcept = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createConcept({
        name: newName.trim(),
        dimension_id: newDimId ? Number.parseInt(newDimId, 10) : null,
        description: newDesc.trim() || null,
      });
      setNewName("");
      setNewDimId("");
      setNewDesc("");
      setShowCreateForm(false);
      await onRefresh();
      navigateTo(buildConceptHref(created.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ساخت مفهوم انجام نشد.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || !editName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateConcept(detail.concept.id, {
        name: editName.trim(),
        dimension_id: editDimId ? Number.parseInt(editDimId, 10) : null,
        clear_dimension: !editDimId,
        description: editDesc.trim() || null,
      });
      setActionMode("none");
      await onRefresh();
      await loadDetail(detail.concept.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ویرایش مفهوم ناموفق بود.");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!detail || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteConcept(detail.concept.id);
      await onRefresh();
      navigateTo("/concepts");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حذف مفهوم انجام نشد.");
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || !mergeTargetId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await mergeConcepts({
        source_concept_id: detail.concept.id,
        target_concept_id: mergeTargetId,
      });
      setActionMode("none");
      await onRefresh();
      navigateTo(buildConceptHref(res.target.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ادغام مفاهیم انجام نشد.");
    } finally {
      setBusy(false);
    }
  };

  const handleSplit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || splitNoteIds.length === 0 || busy) return;
    if (splitDestination === "new" && !splitNewName.trim()) return;
    if (splitDestination === "existing" && !splitTargetId) return;

    setBusy(true);
    setError(null);
    try {
      const res = await splitConcept({
        source_concept_id: detail.concept.id,
        note_ids: splitNoteIds,
        target_concept_id: splitDestination === "existing" ? splitTargetId : null,
        new_name: splitDestination === "new" ? splitNewName.trim() : null,
      });
      setActionMode("none");
      setSplitNoteIds([]);
      setSplitNewName("");
      setSplitTargetId("");
      await onRefresh();
      navigateTo(buildConceptHref(res.target.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "تفکیک مفهوم انجام نشد.");
    } finally {
      setBusy(false);
    }
  };

  const toggleSplitNote = (noteId: string) => {
    setSplitNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  };

  // Detail & Evolution View (/concepts/:id)
  if (selectedConceptId) {
    if (detailLoading && !detail) {
      return <p className="empty-copy">در حال بارگذاری مفهوم...</p>;
    }
    if (detailError) {
      return (
        <div className="concept-detail-stack">
          <div className="inline-error" role="alert">
            {detailError}
          </div>
          <AppLink to="/concepts" className="ghost-btn">
            بازگشت به لیست مفاهیم
          </AppLink>
        </div>
      );
    }
    if (!detail) return null;

    const otherConcepts = concepts.filter((c) => c.id !== detail.concept.id);

    return (
      <div className="concept-detail-stack">
        <div className="concept-detail-head">
          <div>
            <div className="concept-title-line">
              {detail.dimension_color && (
                <span className="dim-dot" style={{ backgroundColor: detail.dimension_color }} />
              )}
              <h3 className="inspector-title">{detail.concept.name}</h3>
            </div>
            <p className="inspector-subtitle">
              {toPersianDigits(detail.concept.edge_count)} پیوند معنادار
              {detail.dimension_name ? ` · بُعد پیش‌فرض: ${detail.dimension_name}` : ""}
            </p>
          </div>
          <div className="header-btn-group">
            <AppLink
              to={buildGraphHref({ conceptIds: [detail.concept.id] })}
              className="ghost-btn"
            >
              در گراف
            </AppLink>
            <AppLink to="/concepts" className="ghost-btn">
              همهٔ مفاهیم
            </AppLink>
          </div>
        </div>

        {detail.concept.description && (
          <p className="note-row-excerpt">{detail.concept.description}</p>
        )}

        <div className="archive-filters">
          <button
            type="button"
            className={`filter-pill ${actionMode === "edit" ? "is-active" : ""}`}
            onClick={() => setActionMode(actionMode === "edit" ? "none" : "edit")}
          >
            تغییر نام / ویرایش
          </button>
          {otherConcepts.length > 0 && (
            <button
              type="button"
              className={`filter-pill ${actionMode === "merge" ? "is-active" : ""}`}
              onClick={() => setActionMode(actionMode === "merge" ? "none" : "merge")}
            >
              ادغام (Merge)
            </button>
          )}
          {detail.links.length > 0 && (
            <button
              type="button"
              className={`filter-pill ${actionMode === "split" ? "is-active" : ""}`}
              onClick={() => setActionMode(actionMode === "split" ? "none" : "split")}
            >
              تفکیک (Split)
            </button>
          )}
          <button
            type="button"
            className={`filter-pill danger-text ${actionMode === "delete" ? "is-active" : ""}`}
            onClick={() => setActionMode(actionMode === "delete" ? "none" : "delete")}
          >
            حذف
          </button>
        </div>

        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        {actionMode === "edit" && (
          <form className="concept-action-card" onSubmit={handleSaveEdit}>
            <label className="field-block">
              <span className="field-label">نام مفهوم</span>
              <input
                type="text"
                className="text-input"
                value={editName}
                maxLength={150}
                onChange={(e) => setEditName(e.target.value)}
              />
            </label>
            <label className="field-block">
              <span className="field-label">بُعد پیش‌فرض</span>
              <select
                className="select-input"
                value={editDimId}
                onChange={(e) => setEditDimId(e.target.value)}
              >
                <option value="">بدون بُعد پیش‌فرض</option>
                {dimensions.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-block">
              <span className="field-label">توضیح (اختیاری)</span>
              <textarea
                className="textarea-input compact-textarea"
                rows={3}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
              />
            </label>
            <div className="action-row">
              <button type="submit" className="primary-btn" disabled={busy || !editName.trim()}>
                {busy ? "در حال ذخیره..." : "ذخیرهٔ تغییرات"}
              </button>
              <button type="button" className="ghost-btn" onClick={() => setActionMode("none")}>
                انصراف
              </button>
            </div>
          </form>
        )}

        {actionMode === "merge" && (
          <form className="concept-action-card" onSubmit={handleMerge}>
            <p className="lens-muted-copy">
              همهٔ پیوندهای «{detail.concept.name}» به مفهوم انتخابی منتقل می‌شوند و این مفهوم حذف
              می‌شود.
            </p>
            <label className="field-block">
              <span className="field-label">مفهوم مقصد</span>
              <select
                className="select-input"
                value={mergeTargetId}
                onChange={(e) => setMergeTargetId(e.target.value)}
              >
                <option value="">یک مفهوم انتخاب کن...</option>
                {otherConcepts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({toPersianDigits(c.edge_count)})
                  </option>
                ))}
              </select>
            </label>
            <div className="action-row">
              <button type="submit" className="primary-btn" disabled={busy || !mergeTargetId}>
                {busy ? "در حال ادغام..." : "تأیید ادغام"}
              </button>
              <button type="button" className="ghost-btn" onClick={() => setActionMode("none")}>
                انصراف
              </button>
            </div>
          </form>
        )}

        {actionMode === "split" && (
          <form className="concept-action-card" onSubmit={handleSplit}>
            <p className="lens-muted-copy">
              نوشته‌هایی که می‌خواهی جدا شوند را از لیست زیر تیک بزن ({toPersianDigits(splitNoteIds.length)}{" "}
              مورد انتخاب‌شده):
            </p>
            <div className="segmented-row">
              <button
                type="button"
                className={`seg-btn ${splitDestination === "new" ? "is-active" : ""}`}
                onClick={() => setSplitDestination("new")}
              >
                انتقال به مفهوم جدید
              </button>
              <button
                type="button"
                className={`seg-btn ${splitDestination === "existing" ? "is-active" : ""}`}
                onClick={() => setSplitDestination("existing")}
                disabled={otherConcepts.length === 0}
              >
                انتقال به مفهوم موجود
              </button>
            </div>
            {splitDestination === "new" ? (
              <label className="field-block">
                <span className="field-label">نام مفهوم تازه</span>
                <input
                  type="text"
                  className="text-input"
                  value={splitNewName}
                  placeholder="مثلاً الگوی دقیق‌تر..."
                  onChange={(e) => setSplitNewName(e.target.value)}
                />
              </label>
            ) : (
              <label className="field-block">
                <span className="field-label">مفهوم مقصد</span>
                <select
                  className="select-input"
                  value={splitTargetId}
                  onChange={(e) => setSplitTargetId(e.target.value)}
                >
                  <option value="">انتخاب کن...</option>
                  {otherConcepts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="action-row">
              <button
                type="submit"
                className="primary-btn"
                disabled={
                  busy ||
                  splitNoteIds.length === 0 ||
                  (splitDestination === "new" ? !splitNewName.trim() : !splitTargetId)
                }
              >
                {busy ? "در حال تفکیک..." : "انجام تفکیک"}
              </button>
              <button type="button" className="ghost-btn" onClick={() => setActionMode("none")}>
                انصراف
              </button>
            </div>
          </form>
        )}

        {actionMode === "delete" && (
          <div className="confirm-box" role="alert">
            <p className="confirm-text">
              مفهوم «{detail.concept.name}» حذف شود؟ پیوندهای تأییدشده پاک نمی‌شوند و فقط برچسب این
              مفهوم از روی آن‌ها برداشته می‌شود.
            </p>
            <div className="action-row">
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={() => void handleConfirmDelete()}
              >
                {busy ? "در حال حذف..." : "تأیید حذف"}
              </button>
              <button type="button" className="ghost-btn" onClick={() => setActionMode("none")}>
                انصراف
              </button>
            </div>
          </div>
        )}

        <div className="inspector-connections">
          <h4 className="connections-heading">
            لحظه‌های استثنای مرتبط ({toPersianDigits(detail.exception_nodes.length)})
          </h4>
          {detail.exception_nodes.length === 0 ? (
            <p className="empty-copy">
              هنوز هیچ نوشتهٔ استثنایی به این مفهوم وصل نشده است.
            </p>
          ) : (
            <ul className="note-list">
              {detail.exception_nodes.map((node) => {
                const nHref = buildNoteHref(node.id);
                return (
                  <li key={node.id} className="note-list-item note-row-card">
                    <AppLink to={nHref} className="note-row-link">
                      <div className="note-row-top">
                        <span className="note-row-title">{node.title || node.label}</span>
                        <span className="tag-exception">استثنا</span>
                      </div>
                      <span className="note-row-date">
                        {formatJalali(node.occurred_at, node.occurred_precision)}
                      </span>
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

        <div className="inspector-connections">
          <h4 className="connections-heading">
            نوشته‌های متصل به این مفهوم ({toPersianDigits(detail.links.length)})
          </h4>
          {detail.links.length === 0 ? (
            <p className="empty-copy">هنوز هیچ نوشته‌ای به این مفهوم وصل نشده است.</p>
          ) : (
            <ul className="connection-list">
              {detail.links.map((link) => {
                const nHref = buildNoteHref(link.note.id);
                return (
                  <li key={link.note.id} className="concept-edge-row">
                    {actionMode === "split" && (
                      <label className="concept-split-check">
                        <input
                          type="checkbox"
                          checked={splitNoteIds.includes(link.note.id)}
                          onChange={() => toggleSplitNote(link.note.id)}
                        />
                      </label>
                    )}
                    <AppLink to={nHref} className="connection-btn">
                      <span className="connection-main">
                        {detail.dimension_color && (
                          <span
                            className="dim-dot"
                            style={{ backgroundColor: detail.dimension_color }}
                          />
                        )}
                        <span>{link.note.title || link.note.label}</span>
                      </span>
                      <span className="connection-score">
                        {link.needs_review ? "نیاز به بازبینی" : formatSpanBadge(link.spans)}
                      </span>
                    </AppLink>
                    <a
                      href={nHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="note-row-newtab"
                      aria-label="باز کردن نوشته در تب جدید"
                    >
                      <NewTabIcon />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // List Mode (/concepts)
  const cleanFilter = filterText.trim().toLowerCase();
  const filteredConcepts = concepts.filter((c) =>
    cleanFilter ? c.name.toLowerCase().includes(cleanFilter) : true
  );

  return (
    <div className="concept-manager-panel">
      <div className="taxonomy-subnav">
        <AppLink to="/dimensions" className="filter-pill">
          ابعاد ({toPersianDigits(dimensions.length)})
        </AppLink>
        <AppLink to="/concepts" className="filter-pill is-active">
          مفاهیم ({toPersianDigits(concepts.length)})
        </AppLink>
      </div>

      <div className="search-input-row">
        <input
          type="search"
          className="text-input"
          value={filterText}
          placeholder="فیلتر بین مفاهیم..."
          onChange={(e) => setFilterText(e.target.value)}
        />
        <button
          type="button"
          className="ghost-btn"
          onClick={() => setShowCreateForm((prev) => !prev)}
        >
          {showCreateForm ? "بستن" : "+ مفهوم تازه"}
        </button>
      </div>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {showCreateForm && (
        <form className="concept-action-card" onSubmit={handleCreateConcept}>
          <label className="field-block">
            <span className="field-label">نام مفهوم</span>
            <input
              type="text"
              className="text-input"
              value={newName}
              maxLength={150}
              placeholder="مثلاً فشار مقایسه"
              onChange={(e) => setNewName(e.target.value)}
            />
          </label>
          <label className="field-block">
            <span className="field-label">بُعد پیش‌فرض (اختیاری)</span>
            <select
              className="select-input"
              value={newDimId}
              onChange={(e) => setNewDimId(e.target.value)}
            >
              <option value="">بدون بُعد پیش‌فرض</option>
              {dimensions.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-block">
            <span className="field-label">توضیح (اختیاری)</span>
            <input
              type="text"
              className="text-input"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </label>
          <button type="submit" className="primary-btn" disabled={busy || !newName.trim()}>
            {busy ? "در حال ساخت..." : "ساخت مفهوم"}
          </button>
        </form>
      )}

      {filteredConcepts.length === 0 ? (
        <p className="empty-copy">
          {concepts.length === 0
            ? "وقتی روی پیوندهای گراف معنا و نام بگذاری یا اینجا بسازی، مفاهیم اینجا جمع می‌شوند و می‌توانی آن‌ها را ادغام یا تفکیک کنی."
            : "مفهومی با این نام پیدا نشد."}
        </p>
      ) : (
        <ul className="note-list">
          {filteredConcepts.map((c) => {
            const dim = c.dimension_id ? dimensionById.get(c.dimension_id) : undefined;
            const cHref = buildConceptHref(c.id);
            return (
              <li key={c.id} className="note-list-item note-row-card">
                <AppLink to={cHref} className="note-row-link">
                  <div className="note-row-top">
                    <span className="connection-main">
                      {dim && (
                        <span className="dim-dot" style={{ backgroundColor: dim.color }} />
                      )}
                      <span className="note-row-title">{c.name}</span>
                    </span>
                    <span className="tag-muted">
                      {toPersianDigits(c.edge_count)} پیوند
                    </span>
                  </div>
                  {c.description && <p className="note-row-excerpt">{c.description}</p>}
                </AppLink>
                <a
                  href={cHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="note-row-newtab"
                  aria-label="باز کردن مفهوم در تب جدید"
                  title="باز کردن در تب جدید"
                >
                  <NewTabIcon />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
