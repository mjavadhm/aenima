import { type FormEvent, useMemo, useState } from "react";
import { createNote } from "../lib/api";
import {
  PERSIAN_MONTHS,
  gregorianToJalali,
  jalaliMonthLength,
  jalaliToIso,
  toPersianDigits,
} from "../lib/jalali";
import type { NoteItem, OccurredPrecision } from "../types";

interface NoteComposerProps {
  onCreated: (note: NoteItem) => void;
}

export function NoteComposer({ onCreated }: NoteComposerProps) {
  const todayJalali = useMemo(() => gregorianToJalali(new Date()), []);
  const yearOptions = useMemo(() => {
    const startYear = 1360;
    const years: number[] = [];
    for (let y = todayJalali.jy; y >= startYear; y -= 1) {
      years.push(y);
    }
    return years;
  }, [todayJalali.jy]);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [timeMode, setTimeMode] = useState<"now" | "past">("now");
  const [precision, setPrecision] = useState<OccurredPrecision>("day");
  const [jy, setJy] = useState(todayJalali.jy);
  const [jm, setJm] = useState(todayJalali.jm);
  const [jd, setJd] = useState(todayJalali.jd);
  const [impact, setImpact] = useState<number | null>(null);
  const [isException, setIsException] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState(false);

  const maxDayInMonth = jalaliMonthLength(jy, jm);
  const safeDay = Math.min(jd, maxDayInMonth);
  const dayOptions = useMemo(
    () => Array.from({ length: maxDayInMonth }, (_, i) => i + 1),
    [maxDayInMonth]
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!content.trim() || submitting) return;

    setSubmitting(true);
    setError(null);
    setSavedFeedback(false);

    try {
      let occurredAt: string | null = null;
      let occurredPrecision: OccurredPrecision = "exact";

      if (timeMode === "past") {
        occurredPrecision = precision;
        const targetMonth = precision === "year" ? 7 : jm;
        const targetDay = precision === "day" ? safeDay : 15;
        occurredAt = jalaliToIso(jy, targetMonth, targetDay);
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
      setTimeMode("now");
      setImpact(null);
      setIsException(false);
      setSavedFeedback(true);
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
            if (savedFeedback) setSavedFeedback(false);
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

        {timeMode === "past" && (
          <div className="jalali-picker">
            <div className="precision-row">
              <label className="mini-field">
                <span className="mini-label">دقت</span>
                <select
                  className="select-input"
                  value={precision}
                  onChange={(e) => setPrecision(e.target.value as OccurredPrecision)}
                >
                  <option value="day">روز دقیق</option>
                  <option value="month">فقط ماه و سال</option>
                  <option value="year">فقط سال</option>
                </select>
              </label>

              <label className="mini-field">
                <span className="mini-label">سال</span>
                <select
                  className="select-input"
                  value={jy}
                  onChange={(e) => setJy(Number(e.target.value))}
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {toPersianDigits(y)}
                    </option>
                  ))}
                </select>
              </label>

              {precision !== "year" && (
                <label className="mini-field">
                  <span className="mini-label">ماه</span>
                  <select
                    className="select-input"
                    value={jm}
                    onChange={(e) => setJm(Number(e.target.value))}
                  >
                    {PERSIAN_MONTHS.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {precision === "day" && (
                <label className="mini-field">
                  <span className="mini-label">روز</span>
                  <select
                    className="select-input"
                    value={safeDay}
                    onChange={(e) => setJd(Number(e.target.value))}
                  >
                    {dayOptions.map((day) => (
                      <option key={day} value={day}>
                        {toPersianDigits(day)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>
        )}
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

      {savedFeedback && (
        <div className="inline-ok" role="status">
          ثبت شد. بردار معنایی در پس‌زمینه ساخته می‌شود.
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
