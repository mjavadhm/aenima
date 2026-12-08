import { type FormEvent, useEffect, useState } from "react";
import {
  createManualEdge,
  deleteEdge,
  deleteNote,
  updateEdge,
  updateNote,
} from "../lib/api";
import { edgeSourceKey, edgeTargetKey } from "../lib/graphPhysics";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import { buildEdgeHref, buildNoteHref } from "../lib/router";
import type { ConceptItem, DimensionItem, GraphEdge, GraphNode } from "../types";
import { AppLink, NewTabIcon } from "./AppLink";
import { EdgeAnnotationFields } from "./EdgeAnnotationFields";
import { NoteBundlePanel } from "./NoteBundlePanel";
import {
  JalaliDateFields,
  type JalaliSelection,
  buildJalaliSelection,
  selectionToOccurredPayload,
} from "./JalaliDateFields";

interface InspectorPanelProps {
  selectedNode: GraphNode | null;
  selectedEdge: GraphEdge | null;
  allNodes: GraphNode[];
  nodeMap: Map<string, GraphNode>;
  edges: GraphEdge[];
  dimensions: DimensionItem[];
  concepts: ConceptItem[];
  isStandalone?: boolean;
  standaloneGraphHref?: string;
  newTabHref?: string;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onDimensionCreated: (dimension: DimensionItem) => void;
  onRefresh: () => Promise<void>;
  onClose: () => void;
  isFocused?: boolean;
  onToggleFocus?: (nodeId: string) => void;
}

export function InspectorPanel({
  selectedNode,
  selectedEdge,
  allNodes,
  nodeMap,
  edges,
  dimensions,
  concepts,
  isStandalone = false,
  standaloneGraphHref,
  newTabHref,
  onSelectNode,
  onSelectEdge,
  onDimensionCreated,
  onRefresh,
  onClose,
  isFocused = false,
  onToggleFocus,
}: InspectorPanelProps) {
  // Edge review state
  const [edgeDimId, setEdgeDimId] = useState<number | null>(null);
  const [edgeConceptName, setEdgeConceptName] = useState("");
  const [edgeIntensity, setEdgeIntensity] = useState<number | null>(null);
  const [edgeNote, setEdgeNote] = useState("");
  const [savingEdge, setSavingEdge] = useState(false);
  const [edgeError, setEdgeError] = useState<string | null>(null);

  // Node edit & delete state
  const [isEditingNode, setIsEditingNode] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editDateChanged, setEditDateChanged] = useState(false);
  const [editJalali, setEditJalali] = useState<JalaliSelection>(() => buildJalaliSelection());
  const [editImpact, setEditImpact] = useState<number | null>(null);
  const [editException, setEditException] = useState(false);
  const [savingNode, setSavingNode] = useState(false);
  const [confirmDeleteNode, setConfirmDeleteNode] = useState(false);
  const [nodeError, setNodeError] = useState<string | null>(null);

  // Manual edge linking state (inside node inspector)
  const [isLinkingManual, setIsLinkingManual] = useState(false);
  const [targetNodeId, setTargetNodeId] = useState("");
  const [manualDimId, setManualDimId] = useState<number | null>(null);
  const [manualConceptName, setManualConceptName] = useState("");
  const [manualIntensity, setManualIntensity] = useState<number | null>(null);
  const [manualNote, setManualNote] = useState("");
  const [savingManual, setSavingManual] = useState(false);

  // Reset edge form when selected edge changes
  useEffect(() => {
    if (!selectedEdge) return;
    setEdgeDimId(selectedEdge.dimension_id);
    setEdgeConceptName(selectedEdge.concept_name ?? "");
    setEdgeIntensity(selectedEdge.intensity);
    setEdgeNote(selectedEdge.note ?? "");
    setEdgeError(null);
  }, [selectedEdge]);

  // Reset node sub-forms when selected node changes
  useEffect(() => {
    if (!selectedNode) return;
    setIsEditingNode(false);
    setConfirmDeleteNode(false);
    setIsLinkingManual(false);
    setEditTitle(selectedNode.title ?? "");
    setEditContent(selectedNode.content);
    setEditDateChanged(false);
    setEditJalali(
      buildJalaliSelection(selectedNode.occurred_at, selectedNode.occurred_precision)
    );
    setEditImpact(selectedNode.impact);
    setEditException(selectedNode.is_exception);
    setTargetNodeId("");
    setManualDimId(null);
    setManualConceptName("");
    setManualIntensity(null);
    setManualNote("");
    setNodeError(null);
  }, [selectedNode]);

  const isPureSemanticChunkEdge =
    selectedEdge?.discovery_mode === "chunk_to_chunk" && selectedEdge.origin === "ai_suggested";

  if (selectedEdge) {
    const sourceNode = nodeMap.get(edgeSourceKey(selectedEdge));
    const targetNode = nodeMap.get(edgeTargetKey(selectedEdge));
    const closeness =
      selectedEdge.similarity !== null
        ? toPersianDigits(Math.round(selectedEdge.similarity * 100))
        : null;

    if (isPureSemanticChunkEdge) {
      return (
        <div className="inspector">
          <div className="inspector-header">
            <div>
              <h3 className="inspector-title">پیوند معنایی بین تکه‌ها</h3>
              <p className="inspector-subtitle">
                شباهت چانک به چانک{closeness !== null ? ` (${closeness}٪)` : ""}
              </p>
            </div>
            <div className="header-btn-group">
              {isStandalone && standaloneGraphHref ? (
                <AppLink to={standaloneGraphHref} className="ghost-btn">
                  در گراف
                </AppLink>
              ) : (
                newTabHref && (
                  <a
                    href={newTabHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ghost-btn icon-ghost-btn"
                    aria-label="باز کردن در تب جدید"
                    title="باز کردن در تب جدید"
                  >
                    <NewTabIcon />
                  </a>
                )
              )}
              <button type="button" className="ghost-btn" onClick={onClose}>
                {isStandalone ? "بازگشت" : "بستن"}
              </button>
            </div>
          </div>

          <div className="pair-stack">
            {[sourceNode, targetNode].map(
              (chunkNode) =>
                chunkNode && (
                  <article key={chunkNode.id} className="pair-node">
                    <div className="pair-node-head">
                      <AppLink
                        to={buildNoteHref(chunkNode.note_id ?? chunkNode.id)}
                        onNavigate={
                          isStandalone
                            ? undefined
                            : () => onSelectNode(chunkNode.note_id ?? chunkNode.id)
                        }
                        className="link-heading"
                      >
                        {chunkNode.parent_title || chunkNode.label}
                      </AppLink>
                      <span className="note-row-date">
                        {formatJalali(chunkNode.occurred_at, chunkNode.occurred_precision)}
                      </span>
                    </div>
                    <p className="full-note-body">{chunkNode.content}</p>
                  </article>
                )
            )}
          </div>
        </div>
      );
    }

    const handleAcceptEdge = async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (savingEdge) return;
      setSavingEdge(true);
      setEdgeError(null);
      try {
        const cleanConcept = edgeConceptName.trim();
        await updateEdge(selectedEdge.id, {
          status: "accepted",
          dimension_id: edgeDimId,
          clear_dimension: edgeDimId === null,
          concept_name: cleanConcept || null,
          clear_concept: !cleanConcept,
          intensity: edgeIntensity,
          note: edgeNote.trim() || null,
        });
        await onRefresh();
      } catch (err: unknown) {
        setEdgeError(err instanceof Error ? err.message : "ثبت معنا روی خط انجام نشد.");
      } finally {
        setSavingEdge(false);
      }
    };

    const handleRejectOrDeleteEdge = async () => {
      if (savingEdge) return;
      setSavingEdge(true);
      setEdgeError(null);
      try {
        if (selectedEdge.origin === "manual") {
          await deleteEdge(selectedEdge.id);
        } else {
          await updateEdge(selectedEdge.id, { status: "rejected" });
        }
        onClose();
        await onRefresh();
      } catch (err: unknown) {
        setEdgeError(err instanceof Error ? err.message : "حذف یا رد خط انجام نشد.");
      } finally {
        setSavingEdge(false);
      }
    };

    const modeSubtitle =
      selectedEdge.origin === "manual"
        ? "ایجادشده به‌صورت دستی"
        : selectedEdge.discovery_mode === "chunk_to_chunk"
          ? `چانک به چانک${closeness !== null ? ` (${closeness}٪)` : ""}`
          : selectedEdge.discovery_mode === "whole_on_axes"
            ? `کل به محور${closeness !== null ? ` (${closeness}٪)` : ""}`
            : closeness !== null
              ? `کل به کل (${closeness}٪)`
              : "پیشنهاد سیستم";

    const ev = selectedEdge.evidence ?? {};
    const hasChunkEvidence = Boolean(ev.chunk_source?.text && ev.chunk_target?.text);
    const hasAxisEvidence = Boolean(ev.axis_text);

    return (
      <div className="inspector">
        <div className="inspector-header">
          <div>
            <h3 className="inspector-title">
              {selectedEdge.status === "accepted" ? "پیوند معنادار" : "پیوند خام کشف‌شده"}
            </h3>
            <p className="inspector-subtitle">{modeSubtitle}</p>
          </div>
          <div className="header-btn-group">
            {isStandalone && standaloneGraphHref ? (
              <AppLink to={standaloneGraphHref} className="ghost-btn">
                در گراف
              </AppLink>
            ) : (
              newTabHref && (
                <a
                  href={newTabHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ghost-btn icon-ghost-btn"
                  aria-label="باز کردن در تب جدید"
                  title="باز کردن در تب جدید"
                >
                  <NewTabIcon />
                </a>
              )
            )}
            <button type="button" className="ghost-btn" onClick={onClose}>
              {isStandalone ? "بازگشت" : "بستن"}
            </button>
          </div>
        </div>

        {(hasChunkEvidence || hasAxisEvidence) && (
          <div className="evidence-card">
            {hasChunkEvidence ? (
              <>
                <span className="evidence-title">بخش‌های هم‌جهتِ کشف‌شده</span>
                <div className="evidence-chunk">
                  <span className="evidence-label">{sourceNode?.title || sourceNode?.label || "نوشته اول"}</span>
                  <p className="evidence-body">{ev.chunk_source?.text}</p>
                </div>
                <div className="evidence-chunk">
                  <span className="evidence-label">{targetNode?.title || targetNode?.label || "نوشته دوم"}</span>
                  <p className="evidence-body">{ev.chunk_target?.text}</p>
                </div>
              </>
            ) : (
              <>
                <span className="evidence-title">بذرِ محور کشف‌شده</span>
                <p className="evidence-body">{ev.axis_text}</p>
                {ev.source_score !== undefined && ev.target_score !== undefined && (
                  <span className="note-row-date">
                    تطابق کل دو نوشته با این محور: {toPersianDigits(Math.round(ev.source_score * 100))}٪ و{" "}
                    {toPersianDigits(Math.round(ev.target_score * 100))}٪
                  </span>
                )}
              </>
            )}
          </div>
        )}

        <form className="edge-review-form" onSubmit={handleAcceptEdge}>
          <EdgeAnnotationFields
            dimensions={dimensions}
            concepts={concepts}
            dimensionId={edgeDimId}
            conceptName={edgeConceptName}
            intensity={edgeIntensity}
            note={edgeNote}
            onChangeDimensionId={setEdgeDimId}
            onChangeConceptName={setEdgeConceptName}
            onChangeIntensity={setEdgeIntensity}
            onChangeNote={setEdgeNote}
            onDimensionCreated={onDimensionCreated}
          />

          {edgeError && (
            <div className="inline-error" role="alert">
              {edgeError}
            </div>
          )}

          <div className="action-row">
            <button type="submit" className="primary-btn" disabled={savingEdge}>
              {savingEdge
                ? "در حال ذخیره..."
                : selectedEdge.status === "accepted"
                  ? "به‌روزرسانی معنا"
                  : "تأیید و ثبت معنا"}
            </button>

            <button
              type="button"
              className="danger-btn"
              disabled={savingEdge}
              onClick={() => void handleRejectOrDeleteEdge()}
            >
              {selectedEdge.origin === "manual" ? "حذف خط" : "رد کردن خط"}
            </button>
          </div>
        </form>

        <div className="pair-stack">
          {[sourceNode, targetNode].map(
            (node) =>
              node && (
                <article key={node.id} className="pair-node">
                  <div className="pair-node-head">
                    <AppLink
                      to={buildNoteHref(node.note_id ?? node.id)}
                      onNavigate={
                        isStandalone ? undefined : () => onSelectNode(node.id)
                      }
                      className="link-heading"
                    >
                      {node.title || node.label}
                    </AppLink>
                    <span className="note-row-date">
                      {formatJalali(node.occurred_at, node.occurred_precision)}
                    </span>
                  </div>
                  <p className="full-note-body">{node.content}</p>
                </article>
              )
          )}
        </div>
      </div>
    );
  }

  if (!selectedNode) return null;

  const isChunkNode = selectedNode.chunk_id != null;
  const parentNoteUuid = selectedNode.note_id ?? selectedNode.id;

  const connectedEdges = edges.filter(
    (edge) =>
      edgeSourceKey(edge) === selectedNode.id || edgeTargetKey(edge) === selectedNode.id
  );
  const otherNodes = allNodes.filter((node) => {
    if (node.id === selectedNode.id) return false;
    if (isChunkNode && (node.note_id ?? node.id) === parentNoteUuid) return false;
    return true;
  });

  const handleSaveNodeEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editContent.trim() || savingNode || isChunkNode) return;
    setSavingNode(true);
    setNodeError(null);
    try {
      const occurredPayload = editDateChanged ? selectionToOccurredPayload(editJalali) : {};
      await updateNote(parentNoteUuid, {
        title: editTitle.trim() || null,
        content: editContent,
        impact: editImpact,
        is_exception: editException,
        ...occurredPayload,
      });
      setIsEditingNode(false);
      await onRefresh();
    } catch (err: unknown) {
      setNodeError(err instanceof Error ? err.message : "ذخیرهٔ ویرایش انجام نشد.");
    } finally {
      setSavingNode(false);
    }
  };

  const handleDeleteNode = async () => {
    if (savingNode || isChunkNode) return;
    setSavingNode(true);
    setNodeError(null);
    try {
      await deleteNote(parentNoteUuid);
      onClose();
      await onRefresh();
    } catch (err: unknown) {
      setNodeError(err instanceof Error ? err.message : "حذف نوشته انجام نشد.");
    } finally {
      setSavingNode(false);
    }
  };

  const handleCreateManualLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!targetNodeId || savingManual) return;
    const targetNode = nodeMap.get(targetNodeId);
    if (!targetNode) return;
    setSavingManual(true);
    setNodeError(null);
    try {
      const createdEdge = await createManualEdge({
        source_id: parentNoteUuid,
        target_id: targetNode.note_id ?? targetNode.id,
        source_chunk_id: isChunkNode ? selectedNode.chunk_id ?? null : null,
        target_chunk_id: isChunkNode ? targetNode.chunk_id ?? null : null,
        dimension_id: manualDimId,
        concept_name: manualConceptName.trim() || null,
        intensity: manualIntensity,
        note: manualNote.trim() || null,
      });
      setIsLinkingManual(false);
      await onRefresh();
      onSelectEdge(createdEdge.id);
    } catch (err: unknown) {
      setNodeError(err instanceof Error ? err.message : "ثبت اتصال دستی انجام نشد.");
    } finally {
      setSavingManual(false);
    }
  };

  return (
    <div className="inspector">
      <div className="inspector-header">
        <div>
          <h3 className="inspector-title">
            {isChunkNode
              ? selectedNode.parent_title || "تکهٔ استخراج‌شده"
              : selectedNode.title || "متن کامل دل‌نوشته"}
          </h3>
          <p className="inspector-subtitle">
            {isChunkNode && selectedNode.start_line !== null && selectedNode.start_line !== undefined
              ? `خط ${toPersianDigits(selectedNode.start_line + 1)} تا ${toPersianDigits((selectedNode.end_line ?? selectedNode.start_line) + 1)} · `
              : ""}
            {formatJalali(selectedNode.occurred_at, selectedNode.occurred_precision)}
          </p>
        </div>
        <div className="header-btn-group">
          {isStandalone && standaloneGraphHref ? (
            <AppLink to={standaloneGraphHref} className="ghost-btn">
              در گراف
            </AppLink>
          ) : (
            newTabHref && (
              <a
                href={newTabHref}
                target="_blank"
                rel="noopener noreferrer"
                className="ghost-btn icon-ghost-btn"
                aria-label="باز کردن در تب جدید"
                title="باز کردن در تب جدید"
              >
                <NewTabIcon />
              </a>
            )
          )}
          {onToggleFocus && (
            <button
              type="button"
              className={isFocused ? "filter-pill is-active" : "ghost-btn"}
              onClick={() => onToggleFocus(selectedNode.id)}
            >
              {isFocused ? "خروج از تمرکز" : "تمرکز"}
            </button>
          )}
          {isChunkNode ? (
            <AppLink
              to={buildNoteHref(parentNoteUuid)}
              onNavigate={isStandalone ? undefined : () => onSelectNode(parentNoteUuid)}
              className="ghost-btn"
            >
              نوشتهٔ مادر
            </AppLink>
          ) : (
            <>
              {!isEditingNode && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setIsEditingNode(true);
                    setConfirmDeleteNode(false);
                    setIsLinkingManual(false);
                  }}
                >
                  ویرایش
                </button>
              )}
              {!confirmDeleteNode && (
                <button
                  type="button"
                  className="ghost-btn danger-text"
                  onClick={() => {
                    setConfirmDeleteNode(true);
                    setIsEditingNode(false);
                  }}
                >
                  حذف
                </button>
              )}
            </>
          )}
          <button type="button" className="ghost-btn" onClick={onClose}>
            {isStandalone ? "بازگشت" : "بستن"}
          </button>
        </div>
      </div>

      {nodeError && (
        <div className="inline-error" role="alert">
          {nodeError}
        </div>
      )}

      {confirmDeleteNode && (
        <div className="confirm-box" role="alert">
          <p className="confirm-text">این دل‌نوشته و پیوندهای متصل به آن برای همیشه حذف شوند؟</p>
          <div className="action-row">
            <button
              type="button"
              className="danger-btn"
              disabled={savingNode}
              onClick={() => void handleDeleteNode()}
            >
              {savingNode ? "در حال حذف..." : "تأیید حذف"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              disabled={savingNode}
              onClick={() => setConfirmDeleteNode(false)}
            >
              انصراف
            </button>
          </div>
        </div>
      )}

      {isEditingNode ? (
        <form className="composer-form" onSubmit={handleSaveNodeEdit}>
          <label className="field-block">
            <span className="field-label">عنوان (اختیاری)</span>
            <input
              type="text"
              className="text-input"
              value={editTitle}
              maxLength={250}
              onChange={(e) => setEditTitle(e.target.value)}
            />
          </label>

          <label className="field-block">
            <span className="field-label">متن کامل</span>
            <textarea
              className="textarea-input"
              rows={7}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
            />
          </label>

          <label className="exception-toggle">
            <input
              type="checkbox"
              checked={editDateChanged}
              onChange={(e) => setEditDateChanged(e.target.checked)}
            />
            <span>تغییر تاریخ وقوع (شمسی)</span>
          </label>

          {editDateChanged && (
            <JalaliDateFields value={editJalali} onChange={setEditJalali} />
          )}

          <div className="impact-group">
            <span className="field-label">میزان اثر</span>
            <div className="impact-buttons">
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`impact-btn ${editImpact === value ? "is-active" : ""}`}
                  onClick={() => setEditImpact(editImpact === value ? null : value)}
                >
                  {toPersianDigits(value)}
                </button>
              ))}
            </div>
          </div>

          <label className="exception-toggle">
            <input
              type="checkbox"
              checked={editException}
              onChange={(e) => setEditException(e.target.checked)}
            />
            <span>لحظهٔ استثنا</span>
          </label>

          <div className="action-row">
            <button
              type="submit"
              className="primary-btn"
              disabled={savingNode || !editContent.trim()}
            >
              {savingNode ? "در حال ذخیره..." : "ذخیرهٔ تغییرات"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              disabled={savingNode}
              onClick={() => setIsEditingNode(false)}
            >
              انصراف
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="inspector-badges">
            {selectedNode.is_exception && <span className="tag-exception">لحظهٔ استثنا</span>}
            {selectedNode.impact !== null && (
              <span className="tag-muted">
                شدت اثر {toPersianDigits(selectedNode.impact)} از ۵
              </span>
            )}
          </div>

          {isChunkNode ? (
            <div className="full-note-body">{selectedNode.content}</div>
          ) : (
            <NoteBundlePanel
              key={`${parentNoteUuid}:${selectedNode.content}`}
              noteId={parentNoteUuid}
              content={selectedNode.content}
              concepts={concepts}
              onRefresh={onRefresh}
            />
          )}
        </>
      )}

      {otherNodes.length > 0 && !isEditingNode && !isChunkNode && (
        <div className="manual-link-section">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => {
              setIsLinkingManual((prev) => !prev);
              setNodeError(null);
            }}
          >
            {isLinkingManual ? "بستن اتصال دستی" : "+ اتصال دستی به نوشتهٔ دیگر"}
          </button>

          {isLinkingManual && (
            <form className="manual-link-form" onSubmit={handleCreateManualLink}>
              <label className="field-block">
                <span className="field-label">نوشتهٔ مقصد</span>
                <select
                  className="select-input"
                  value={targetNodeId}
                  onChange={(e) => setTargetNodeId(e.target.value)}
                >
                  <option value="">یک نوشته انتخاب کن...</option>
                  {otherNodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.title || node.label}
                    </option>
                  ))}
                </select>
              </label>

              <EdgeAnnotationFields
                dimensions={dimensions}
                concepts={concepts}
                dimensionId={manualDimId}
                conceptName={manualConceptName}
                intensity={manualIntensity}
                note={manualNote}
                onChangeDimensionId={setManualDimId}
                onChangeConceptName={setManualConceptName}
                onChangeIntensity={setManualIntensity}
                onChangeNote={setManualNote}
                onDimensionCreated={onDimensionCreated}
              />

              <button
                type="submit"
                className="primary-btn"
                disabled={
                  savingManual ||
                  !targetNodeId ||
                  (manualDimId === null && !manualConceptName.trim() && !manualNote.trim())
                }
              >
                {savingManual ? "در حال ثبت..." : "ایجاد پیوند دستی"}
              </button>
            </form>
          )}
        </div>
      )}

      <div className="inspector-connections">
        <h4 className="connections-heading">
          پیوندهای قابل مشاهده ({toPersianDigits(connectedEdges.length)})
        </h4>
        {connectedEdges.length === 0 ? (
          <p className="empty-copy">
            در آستانهٔ حساسیت فعلی، خطی به این نوشته وصل نیست. می‌توانی اسلایدر را پایین‌تر بیاوری
            یا دستی خط بکشی.
          </p>
        ) : (
          <ul className="connection-list">
            {connectedEdges.map((edge) => {
              const sKey = edgeSourceKey(edge);
              const tKey = edgeTargetKey(edge);
              const otherId = sKey === selectedNode.id ? tKey : sKey;
              const otherNode = nodeMap.get(otherId);
              const pct =
                edge.similarity !== null
                  ? toPersianDigits(Math.round(edge.similarity * 100))
                  : null;
              return (
                <li key={edge.id}>
                  <AppLink
                    to={buildEdgeHref(edge.id)}
                    onNavigate={isStandalone ? undefined : () => onSelectEdge(edge.id)}
                    className="connection-btn"
                  >
                    <span className="connection-main">
                      {edge.dimension_color && (
                        <span
                          className="dim-dot"
                          style={{ backgroundColor: edge.dimension_color }}
                        />
                      )}
                      <span>{otherNode?.label ?? "نوشته"}</span>
                    </span>
                    <span className="connection-score">
                      {edge.status === "accepted"
                        ? edge.concept_name || edge.dimension_name || "معنادار"
                        : isChunkNode && pct !== null
                          ? `${pct}٪`
                          : pct !== null
                            ? `خام ${pct}٪`
                            : "خام"}
                    </span>
                  </AppLink>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
