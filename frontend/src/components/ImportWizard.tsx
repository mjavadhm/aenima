import { type ChangeEvent, useEffect, useState } from "react";
import { commitImportedNote, fetchImportPrompt, previewImportedNote } from "../lib/api";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import { buildNoteHref } from "../lib/router";
import type { ConceptItem, ImportNote, ImportPreview, ImportResult } from "../types";
import { AppLink } from "./AppLink";

interface Props {
  concepts: ConceptItem[];
  onRefresh: () => Promise<void>;
  onClose: () => void;
}

function readQueue(text: string): ImportNote[] {
  const cleaned = text
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned) as { notes?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.notes) || parsed.notes.length === 0) {
    throw new Error("JSON باید آرایهٔ «notes» با حداقل یک نوشته داشته باشد.");
  }
  for (const [index, note] of parsed.notes.entries()) {
    if (!note || typeof note.body !== "string"
      || (note.title != null && typeof note.title !== "string")
      || (note.date != null && typeof note.date !== "string")
      || (note.bundles != null && !Array.isArray(note.bundles))
      || (note.threads != null && (!Array.isArray(note.threads) || note.threads.some((thread: unknown) =>
        !thread || typeof thread !== "object" || !("name" in thread) || typeof thread.name !== "string"
        || ("description" in thread && thread.description != null && typeof thread.description !== "string")
      )))
    ) {
      throw new Error(`ساختار نوشتهٔ ${toPersianDigits(index + 1)} درست نیست. متن باید در فیلد «body» باشد.`);
    }
  }
  return parsed.notes;
}

export function ImportWizard({ concepts, onRefresh, onClose }: Props) {
  const [json, setJson] = useState("");
  const [source, setSource] = useState("");
  const [prompt, setPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const [queue, setQueue] = useState<ImportNote[]>([]);
  const [index, setIndex] = useState(0);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [decisions, setDecisions] = useState<string[]>([]);
  const [reuseId, setReuseId] = useState("");
  const [results, setResults] = useState<ImportResult[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [retry, setRetry] = useState(0);

  const current = queue[index];
  const ended = queue.length > 0 && !current;
  const sourceLines = current?.body.split(/\r\n|\r|\n/) ?? [];

  useEffect(() => {
    if (!current) return;
    let active = true;
    setPreview(null);
    setLoading(true);
    setError("");
    setReuseId("");
    setDecisions((current.threads ?? []).map(() => ""));
    previewImportedNote(current).then((value) => {
      if (active) setPreview(value);
    }).catch((failure: Error) => {
      if (active) setError(failure.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [current, retry]);

  async function preparePrompt() {
    setCopied(false);
    setError("");
    setWorking(true);
    try {
      const { prompt: generated } = await fetchImportPrompt(source);
      setPrompt(generated);
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(generated);
        setCopied(true);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setJson(await file.text());
      setError("");
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  function start() {
    try {
      setQueue(readQueue(json));
      setIndex(0);
      setResults([]);
      setError("");
    } catch (failure) {
      setError(failure instanceof SyntaxError ? "JSON قابل خواندن نیست. قالب و علامت‌ها را بررسی کن." : (failure as Error).message);
    }
  }

  function advance() {
    setPreview(null);
    setError("");
    setIndex((previous) => previous + 1);
  }

  async function commit() {
    if (!current || !preview || working || decisions.some((choice) => !choice)) return;
    setWorking(true);
    setError("");
    try {
      const result = await commitImportedNote({
        note: current,
        existing_note_id: reuseId || null,
        decisions: (current.threads ?? []).map((thread, position) => {
          const choice = decisions[position];
          if (choice === "skip") return null;
          if (choice === "new") return { new_concept: { name: thread.name, description: thread.description ?? null } };
          return { concept_id: choice };
        }),
      });
      setResults((previous) => [...previous, result]);
      void onRefresh();
      advance();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="import-wizard" aria-label="ایمپورت JSON">
      <header className="page-title-row">
        <h2 className="page-heading">ایمپورت JSON</h2>
        <button type="button" className="ghost-btn" disabled={working} onClick={onClose}>
          {current ? "توقف و بازگشت" : "بازگشت به نگارش"}
        </button>
      </header>
      {error && <p className="inline-error" role="alert">{error}</p>}

      {queue.length === 0 && (
        <div className="import-step">
          <p className="inspector-hint">نوشته‌ها یکی‌یکی پیش‌نمایش و ثبت می‌شن.</p>
          <details className="import-prompt">
            <summary>پرامپت برای چت خارجی</summary>
            <label className="field-block">
              <span className="field-label">متن نوشته برای شماره‌گذاری (اختیاری)</span>
              <textarea className="textarea-input" rows={3} value={source} onChange={(e) => {
                setSource(e.target.value);
                setPrompt("");
                setCopied(false);
              }} />
            </label>
            <button type="button" className="ghost-btn" disabled={working} onClick={() => void preparePrompt()}>
              کپی پرامپت آماده
            </button>
            {copied && <span className="inspector-hint" role="status">پرامپت کپی شد.</span>}
            {prompt && (
              <label className="field-block">
                <span className="field-label">پرامپت آماده</span>
                <textarea className="textarea-input" rows={5} value={prompt} readOnly onFocus={(event) => event.target.select()} />
              </label>
            )}
          </details>
          <label className="field-block">
            <span className="field-label">متن JSON</span>
            <textarea className="textarea-input import-json" dir="ltr" rows={7} value={json} onChange={(e) => setJson(e.target.value)} />
          </label>
          <label className="field-block">
            <span className="field-label">یا فایل JSON را انتخاب کن</span>
            <input className="import-file" type="file" accept=".json,application/json" onChange={(event) => void loadFile(event)} />
          </label>
          <button type="button" className="primary-btn" disabled={!json.trim() || working} onClick={start}>
            آغاز پیش‌نمایش
          </button>
        </div>
      )}

      {current && (
        <div className="import-step">
          <div className="import-position">
            <span>نوشته {toPersianDigits(index + 1)} از {toPersianDigits(queue.length)}</span>
            <progress max={queue.length} value={index} aria-label="پیشرفت ایمپورت" />
          </div>
          <div className="import-note">
            <h3>{current.title?.trim() || "نوشتهٔ بدون عنوان"}</h3>
            {current.date && <p className="inspector-hint">{toPersianDigits(current.date)}</p>}
            <div className="full-note-body">{current.body}</div>
            <p className="inspector-hint">
              {toPersianDigits(current.bundles?.length ?? 0)} بسته، {toPersianDigits(current.threads?.length ?? 0)} حس پیشنهادی
            </p>
          </div>
          {loading && <p className="inspector-hint" role="status">در حال پیش‌نمایش و بررسی شباهت…</p>}
          {preview && preview.duplicates.length > 0 && (
            <label className="field-block">
              <span className="field-label">متن تکراری است. می‌تونی بسته‌ها و حس‌ها رو به نوشتهٔ موجود اضافه کنی.</span>
              <select className="select-input" value={reuseId} disabled={working} onChange={(e) => setReuseId(e.target.value)}>
                <option value="">انتخاب نوشتهٔ موجود</option>
                {preview.duplicates.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.title || "بدون عنوان"}، {formatJalali(item.occurred_at, "day")}
                  </option>
                ))}
              </select>
            </label>
          )}
          {preview && (current.threads ?? []).map((thread, position) => {
            const matches = preview.matches[position] ?? [];
            const matchedIds = new Set(matches.map((match) => match.id));
            const choice = decisions[position] ?? "";
            const selected = matches.find((match) => match.id === choice) ?? concepts.find((concept) => concept.id === choice);
              const bundle = thread.bundle_index == null ? null : current.bundles?.[thread.bundle_index];
            return (
              <fieldset key={position} className="import-thread" disabled={working}>
                <legend>{thread.name}</legend>
                {thread.description && <p className="inspector-hint">{thread.description}</p>}
                  {bundle && (
                    <details className="import-evidence">
                      <summary>خط‌های پیشنهادی برای این حس</summary>
                      <p className="full-note-body">
                        {bundle.spans.map(([start, end]) => sourceLines.slice(start, end + 1).join("\n")).join("\n…\n")}
                      </p>
                    </details>
                  )}
                <label className="field-block">
                  <span className="field-label">تصمیم برای این حس</span>
                  <select className="select-input" value={choice} onChange={(event) => {
                    const value = event.target.value;
                    setDecisions((previous) => previous.map((item, index) => index === position ? value : item));
                  }}>
                    <option value="">انتخاب کن</option>
                    <option value="new">ثبت به‌عنوان حس تازه</option>
                    <option value="skip">رد کردن این حس</option>
                    {matches.length > 0 && (
                      <optgroup label="حس‌های مشابه">
                        {matches.map((match) => (
                          <option key={match.id} value={match.id}>
                            اتصال به {match.name} ({toPersianDigits(Math.round(match.similarity * 100))}٪)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {concepts.some((concept) => !matchedIds.has(concept.id)) && (
                      <optgroup label="مفهوم‌های دیگر">
                        {concepts.filter((concept) => !matchedIds.has(concept.id)).map((concept) => (
                          <option key={concept.id} value={concept.id}>اتصال به {concept.name}</option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>
                  {selected?.description && selected.description !== thread.description && (
                    <p className="inspector-hint">{selected.description}</p>
                  )}
              </fieldset>
            );
          })}
          <div className="action-row">
            {preview && (
              <button type="button" className="primary-btn" disabled={
                working || decisions.some((choice) => !choice) || (preview.duplicates.length > 0 && !reuseId)
              } onClick={() => void commit()}>
                {working ? "در حال ثبت…" : reuseId ? "افزودن به نوشتهٔ موجود" : "ثبت این نوشته"}
              </button>
            )}
            {error && <button type="button" className="ghost-btn" disabled={working || loading} onClick={() => setRetry((value) => value + 1)}>
              تازه‌سازی پیش‌نمایش
            </button>}
            <button type="button" className="ghost-btn" disabled={working || loading} onClick={advance}>رد کردن این نوشته</button>
          </div>
        </div>
      )}

      {ended && (
        <div className="import-step">
          <h3 role="status">ایمپورت تمام شد</h3>
          <p className="inspector-hint">
            {toPersianDigits(results.filter((item) => item.created).length)} نوشتهٔ تازه،{" "}
            {toPersianDigits(results.filter((item) => !item.created).length)} نوشتهٔ موجود،{" "}
            {toPersianDigits(queue.length - results.length)} ردشده
          </p>
          {results.map((item, index) => (
            <AppLink key={`${item.id}:${index}`} className="ghost-btn" to={buildNoteHref(item.id)}>
              باز کردن {item.created ? "نوشتهٔ ثبت‌شده" : "نوشتهٔ به‌روز‌شده"} {toPersianDigits(index + 1)}
            </AppLink>
          ))}
          <button type="button" className="ghost-btn" onClick={() => { setQueue([]); setJson(""); setIndex(0); }}>
            ایمپورت فایل دیگر
          </button>
        </div>
      )}
    </section>
  );
}
