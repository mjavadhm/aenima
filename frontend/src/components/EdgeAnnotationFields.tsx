import { useState } from "react";
import { createDimension } from "../lib/api";
import { toPersianDigits } from "../lib/jalali";
import type { ConceptItem, DimensionItem } from "../types";

const SWATCH_COLORS = [
  "#EC4899",
  "#3B82F6",
  "#10B981",
  "#F59E0B",
  "#8B5CF6",
  "#14B8A6",
] as const;

interface EdgeAnnotationFieldsProps {
  dimensions: DimensionItem[];
  concepts: ConceptItem[];
  dimensionId: number | null;
  conceptName: string;
  intensity: number | null;
  note: string;
  onChangeDimensionId: (id: number | null) => void;
  onChangeConceptName: (name: string) => void;
  onChangeIntensity: (value: number | null) => void;
  onChangeNote: (note: string) => void;
  onDimensionCreated: (dimension: DimensionItem) => void;
}

export function EdgeAnnotationFields({
  dimensions,
  concepts,
  dimensionId,
  conceptName,
  intensity,
  note,
  onChangeDimensionId,
  onChangeConceptName,
  onChangeIntensity,
  onChangeNote,
  onDimensionCreated,
}: EdgeAnnotationFieldsProps) {
  const [addingDimension, setAddingDimension] = useState(false);
  const [newDimName, setNewDimName] = useState("");
  const [newDimColor, setNewDimColor] = useState<string>(SWATCH_COLORS[0]);
  const [dimError, setDimError] = useState<string | null>(null);
  const [creatingDim, setCreatingDim] = useState(false);

  const handleCreateDimension = async () => {
    const clean = newDimName.trim();
    if (!clean || creatingDim) return;
    setCreatingDim(true);
    setDimError(null);
    try {
      const created = await createDimension({ name: clean, color: newDimColor });
      onDimensionCreated(created);
      onChangeDimensionId(created.id);
      setNewDimName("");
      setAddingDimension(false);
    } catch (err: unknown) {
      setDimError(err instanceof Error ? err.message : "ساخت بُعد جدید انجام نشد.");
    } finally {
      setCreatingDim(false);
    }
  };

  return (
    <div className="annotation-fields">
      <div className="field-block">
        <div className="field-label-row">
          <span className="field-label">جنس / بُعد ارتباط</span>
          <button
            type="button"
            className="text-action-btn"
            onClick={() => {
              setAddingDimension((prev) => !prev);
              setDimError(null);
            }}
          >
            {addingDimension ? "بستن" : "+ بُعد جدید"}
          </button>
        </div>

        <div className="dimension-chips">
          {dimensions.map((dim) => {
            const active = dimensionId === dim.id;
            return (
              <button
                key={dim.id}
                type="button"
                className={`dim-chip ${active ? "is-active" : ""}`}
                onClick={() => onChangeDimensionId(active ? null : dim.id)}
              >
                <span className="dim-dot" style={{ backgroundColor: dim.color }} />
                <span>{dim.name}</span>
              </button>
            );
          })}
        </div>

        {addingDimension && (
          <div className="new-dim-box">
            <input
              type="text"
              className="text-input"
              placeholder="نام بُعد تازه (مثلاً فلسفی)"
              value={newDimName}
              maxLength={100}
              onChange={(e) => setNewDimName(e.target.value)}
            />
            <div className="swatch-row">
              {SWATCH_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`رنگ ${color}`}
                  className={`swatch-btn ${newDimColor === color ? "is-active" : ""}`}
                  style={{ backgroundColor: color }}
                  onClick={() => setNewDimColor(color)}
                />
              ))}
              <button
                type="button"
                className="ghost-btn"
                disabled={creatingDim || !newDimName.trim()}
                onClick={() => void handleCreateDimension()}
              >
                {creatingDim ? "..." : "افزودن"}
              </button>
            </div>
            {dimError && <p className="inline-error">{dimError}</p>}
          </div>
        )}
      </div>

      <label className="field-block">
        <span className="field-label">نام ارتباط (مفهوم)</span>
        <input
          type="text"
          className="text-input"
          list="aenima-concepts-list"
          placeholder="مثلاً فشار مقایسه، پناه به موسیقی..."
          value={conceptName}
          maxLength={150}
          onChange={(e) => onChangeConceptName(e.target.value)}
        />
        <datalist id="aenima-concepts-list">
          {concepts.map((c) => (
            <option key={c.id} value={c.name} />
          ))}
        </datalist>
      </label>

      {concepts.length > 0 && (
        <div className="concept-suggestions">
          {concepts.slice(0, 8).map((c) => (
            <button
              key={c.id}
              type="button"
              className={`filter-pill ${conceptName.trim() === c.name ? "is-active" : ""}`}
              onClick={() => onChangeConceptName(c.name)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      <div className="impact-group">
        <span className="field-label">شدت پیوند</span>
        <div className="impact-buttons" role="group" aria-label="شدت پیوند از ۱ تا ۵">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              className={`impact-btn ${intensity === value ? "is-active" : ""}`}
              onClick={() => onChangeIntensity(intensity === value ? null : value)}
            >
              {toPersianDigits(value)}
            </button>
          ))}
        </div>
      </div>

      <label className="field-block">
        <span className="field-label">یادداشت روی این پیوند (اختیاری)</span>
        <textarea
          className="textarea-input compact-textarea"
          rows={2}
          placeholder="چرا این دو نوشته به هم وصل‌اند؟"
          value={note}
          onChange={(e) => onChangeNote(e.target.value)}
        />
      </label>
    </div>
  );
}
