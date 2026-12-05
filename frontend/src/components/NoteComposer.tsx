import { type FormEvent, useEffect, useState } from "react";
import { createNote } from "../lib/api";
import { toPersianDigits } from "../lib/jalali";
import { buildGraphHref, buildNoteHref } from "../lib/router";
import type { NoteItem, OccurredPrecision } from "../types";
import { AppLink } from "./AppLink";
import {
  JalaliDateFields,
  type JalaliSelection,
  buildJalaliSelection,
  selectionToOccurredPayload,
} from "./JalaliDateFields";

interface NoteComposerProps {
  onCreated: (note: NoteItem) => void;
}

const DRAFT_KEY = "aenima:composer-draft";

function loadInitialDraft(): { title: string; content: string } {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return { title: "", content: "" };
    const parsed = JSON.parse(raw) as { title?: string; content?: string };
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      content: typeof parsed.content === "string" ? parsed.content : "",
    };
  } catch {
    return { title: "", content: "" };
  }
}

export function NoteComposer({ onCreated }: NoteComposerProps) {
  const initialDraft = loadInitialDraft();
  const [title, setTitle] = useState(initialDraft.title);
  const [content, setContent] = useState(initialDraft.content);
  const [timeMode, setTimeMode] = useState<"now" | "past">("now");
  const [jalaliDate, setJalaliDate] = useState<JalaliSelection>(() => buildJalaliSelection());
  const [impact, setImpact] = useState<number | null>(null);
  const [isException, setIsException] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (!title.trim() && !content.trim()) {
        window.localStorage.removeItem(DRAFT_KEY);
      } else {
        window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ title, content }));
      }
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }, [title, content]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!content.trim() || submitting) return;

    setSubmitting(true);
    setError(null);
    setSavedNoteId(null);

    try {
      let occurredAt: string | null = null;
      let occurredPrecision: OccurredPrecision = "exact";

      if (timeMode === "past") {
        const resolved = selectionToOccurredPayload(jalaliDate);
        occurredAt = resolved.occurred_at;
        occurredPrecision = resolved.occurred_precision;
      }

      const created = await createNote({
        title: title.trim() || null,
        content,
        occurred_at: occurredAt,
        occurred_precision: occurredPrecision,
        impact,
        is_exception: isException,
      });

      setTitle("");
      setContent("");
      try {
        window.localStorage.removeItem(DRAFT_KEY);
      } catch {
        // Ignore storage errors.
      }
      setTimeMode("now");
      setJalaliDate(buildJalaliSelection());
      setImpact(null);
      setIsException(false);
      setSavedNoteId(created.id);
      onCreated(created);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ثبت نوشته انجام نشد؛ دوباره تلاش کن.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="composer-form" onSubmit={handleSubmit}>
      <label className="field-block">
        <span className="field-label">عنوان (اختیاری)</span>
        <input
          type="text"
          className="text-input"
          value={title}
          maxLength={250}
          placeholder="مثلاً شبِ پس از جلسه"
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>

      <label className="field-block">
        <span className="field-label">دل‌نوشته</span>
        <textarea
          className="textarea-input"
          rows={7}
          value={content}
          placeholder="بی‌پرده بنویس؛ همین لحظه یا خاطره‌ای که هنوز ردش مانده..."
          onChange={(e) => {
            setContent(e.target.value);
            if (savedNoteId) setSavedNoteId(null);
          }}
        />
      </label>

      {content.length > 5500 && (
        <p className="field-hint">
          متن کامل یکپارچه ذخیره می‌شود؛ برای کشف شباهت، بخش‌های طولانی روی آخرین سرخط تقسیم
          می‌شوند.
        </p>
      )}

      <div className="composer-section">
        <span className="field-label">زمان واقعی وقوع</span>
        <div className="segmented-row" role="group" aria-label="انتخاب زمان وقوع">
          <button
            type="button"
            className={`seg-btn ${timeMode === "now" ? "is-active" : ""}`}
            onClick={() => setTimeMode("now")}
          >
            هم‌اکنون
          </button>
          <button
            type="button"
            className={`seg-btn ${timeMode === "past" ? "is-active" : ""}`}
            onClick={() => setTimeMode("past")}
          >
            تاریخی از گذشته (شمسی)
          </button>
        </div>

        {timeMode === "past" && <JalaliDateFields value={jalaliDate} onChange={setJalaliDate} />}
      </div>

      <div className="composer-meta-row">
        <div className="impact-group">
          <span className="field-label">میزان درگیری یا اثر</span>
          <div className="impact-buttons" role="group" aria-label="شدت اثر از ۱ تا ۵">
            {[1, 2, 3, 4, 5].map((value) => (
              <button
                key={value}
                type="button"
                className={`impact-btn ${impact === value ? "is-active" : ""}`}
                onClick={() => setImpact(impact === value ? null : value)}
              >
                {toPersianDigits(value)}
              </button>
            ))}
          </div>
        </div>

        <label className="exception-toggle">
          <input
            type="checkbox"
            checked={isException}
            onChange={(e) => setIsException(e.target.checked)}
          />
          <span>لحظهٔ استثنا (تغییر حالت یا خروج از الگو)</span>
        </label>
      </div>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {savedNoteId && (
        <div className="inline-ok inline-ok-row" role="status">
          <span>ثبت شد. بردار معنایی در پس‌زمینه ساخته می‌شود.</span>
          <div className="inline-ok-links">
            <AppLink to={buildNoteHref(savedNoteId)} className="inline-ok-link">
              مشاهدهٔ نوشته
            </AppLink>
            <AppLink to={buildGraphHref({ inspectNodeId: savedNoteId })} className="inline-ok-link">
              نمایش در گراف
            </AppLink>
          </div>
        </div>
      )}

      <button
        type="submit"
        className="primary-btn"
        disabled={submitting || !content.trim()}
      >
        {submitting ? "در حال ثبت..." : "ثبت در حافظه"}
      </button>
    </form>
  );
}
