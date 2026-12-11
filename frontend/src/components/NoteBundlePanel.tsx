import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  createNoteBundle, createThreadLink, deleteThreadLink, fetchNoteBundles, findConceptMatches,
  requestBundleProposals,
} from "../lib/api";
import { toPersianDigits } from "../lib/jalali";
import type {
  BundleDraft, BundleLayer, ConceptChoice, ConceptItem, ConceptMatch, LineSpan, NoteBundles, ThreadLink,
} from "../types";

interface Props {
  noteId: string;
  content: string;
  concepts: ConceptItem[];
  onRefresh: () => Promise<void>;
}

interface Proposal extends BundleDraft {
  id: number;
}

function groupLines(lines: Set<number>): LineSpan[] {
  const spans: LineSpan[] = [];
  for (const index of [...lines].sort((a, b) => a - b)) {
    const last = spans.at(-1);
    if (last && last[1] + 1 === index) last[1] = index;
    else spans.push([index, index]);
  }
  return spans;
}

function describeSpans(spans: LineSpan[]): string {
  return spans.map(([start, end]) =>
    start === end ? toPersianDigits(start + 1) : `${toPersianDigits(start + 1)} تا ${toPersianDigits(end + 1)}`
  ).join("، ");
}

export function NoteBundlePanel({ noteId, content, concepts, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NoteBundles | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [highlight, setHighlight] = useState<LineSpan[]>([]);
  const [bundleId, setBundleId] = useState<number | null>(null);
  const [layer, setLayer] = useState<BundleLayer>("core");
  const [conceptId, setConceptId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [matches, setMatches] = useState<ConceptMatch[] | null>(null);
  const [replace, setReplace] = useState(false);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [activeProposal, setActiveProposal] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const lineList = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchNoteBundles(noteId).then((result) => {
      if (active) setData(result);
    }).catch((failure: Error) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [noteId, open, reload]);

  useEffect(() => {
    const container = lineList.current;
    const first = container?.querySelector(".is-highlighted");
    if (container && first) {
      container.scrollTop += first.getBoundingClientRect().top - container.getBoundingClientRect().top;
    }
  }, [highlight]);

  const lines = (data?.content ?? content).split(/\r\n|\r|\n/);
  const hasSelection = [...selected].some((line) => lines[line]?.trim());
  const existingLink = data?.links.find((link) => link.concept_id === conceptId);
  const chosenConcept = concepts.find((concept) => concept.id === conceptId)
    ?? matches?.find((match) => match.id === conceptId);
  const allowed = conceptId !== "new" || (Boolean(name.trim()) && matches !== null);
  const canSave = Boolean(data && !pending && allowed && (hasSelection || conceptId)
    && (activeProposal === null || hasSelection)
    && (!existingLink || (replace && (hasSelection || bundleId !== null))));

  function chooseConcept(value: string) {
    setConceptId(value);
    setReplace(false);
  }

  function reloadBundles() {
    setError("");
    setData(null);
    setSelected(new Set());
    setBundleId(null);
    setHighlight([]);
    setProposals(null);
    setActiveProposal(null);
    setReload((count) => count + 1);
  }

  async function generateProposals() {
    if (!data || pending || generating) return;
    setGenerating(true);
    setPending(true);
    setStatus("");
    setError("");
    try {
      const result = await requestBundleProposals(noteId, data.content_revision);
      setProposals(result.bundles.map((bundle, id) => ({ ...bundle, id })));
      if (activeProposal !== null) {
        setSelected(new Set());
        setHighlight([]);
        setActiveProposal(null);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setGenerating(false);
      setPending(false);
    }
  }

  function editProposal(proposal: Proposal) {
    const selection = new Set<number>();
    for (const [start, end] of proposal.spans) {
      for (let index = start; index <= end; index++) selection.add(index);
    }
    setSelected(selection);
    setHighlight(proposal.spans);
    setLayer(proposal.layer);
    setBundleId(null);
    chooseConcept("");
    setActiveProposal(proposal.id);
    setStatus("");
  }

  function discardProposal(id: number) {
    setProposals((previous) => previous?.filter((item) => item.id !== id) ?? []);
    if (activeProposal === id) {
      setSelected(new Set());
      setHighlight([]);
      setActiveProposal(null);
    }
  }

  function toggleLine(index: number) {
    setStatus("");
    setBundleId(null);
    setHighlight([]);
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function checkMatches() {
    setPending(true);
    setError("");
    try {
      setMatches(await findConceptMatches({ name: name.trim(), description: description.trim() || null }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || !data) return;
    setPending(true);
    setError("");
    setStatus("");
    const concept: ConceptChoice | null = conceptId === "new"
      ? { new_concept: { name: name.trim(), description: description.trim() || null } }
      : conceptId ? { concept_id: conceptId } : null;
    try {
      const spans = groupLines(selected);
      const shared = { content_revision: data.content_revision, replace_evidence: replace };
      const result = hasSelection
        ? await createNoteBundle(noteId, {
            ...shared, spans, layer, concept, origin: activeProposal === null ? "manual" : "auto",
          })
        : concept ? await createThreadLink(noteId, { ...shared, bundle_id: bundleId, concept }) : data;
      setData(result);
      if (hasSelection) setHighlight(spans);
      if (activeProposal !== null) {
        setProposals((previous) => previous?.filter((item) => item.id !== activeProposal) ?? []);
        setActiveProposal(null);
      }
      setSelected(new Set());
      setBundleId(null);
      chooseConcept("");
      setName("");
      setDescription("");
      setMatches(null);
      setStatus(concept ? "اتصال به حس ثبت شد." : "بسته ذخیره شد.");
      if (conceptId === "new") void onRefresh();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function remove(link: ThreadLink) {
    setPending(true);
    setError("");
    setStatus("");
    try {
      setData(await deleteThreadLink(noteId, link.concept_id));
      setHighlight([]);
      setRemoving(null);
      setStatus("اتصال برداشته شد.");
      await onRefresh();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="bundle-panel">
      {!open && <div className="full-note-body">{content}</div>}
      <button
        type="button" className="ghost-btn" aria-expanded={open} disabled={pending}
        onClick={() => setOpen(!open)}
      >
        {open ? "بستن بسته‌ها و حس‌ها" : "بسته‌ها و حس‌های نوشته"}
      </button>
      {open && (
        <div className="bundle-workbench">
          {error && <p className="inline-error" role="alert">{error}</p>}
          {status && <p className="inspector-hint" role="status">{status}</p>}
          {!data && !error && <p className="inspector-hint" role="status">در حال بارگیری بسته‌ها…</p>}
          {error && <button type="button" className="ghost-btn" onClick={reloadBundles}>تازه‌سازی بسته‌ها</button>}
          {data?.proposals_available && (
            <section className="bundle-saved" aria-label="پیشنهاد بسته">
              <button type="button" className="ghost-btn" disabled={pending} onClick={() => void generateProposals()}>
                {generating ? "در حال گرفتن پیشنهاد…" : proposals ? "پیشنهاد دوبارهٔ بسته‌ها" : "پیشنهاد بسته"}
              </button>
              {!proposals && !generating && (
                <p className="inspector-hint">برای پیشنهاد، متن این نوشته به سرویس مدل فرستاده می‌شه.</p>
              )}
              {proposals && proposals.length > 0 && (
                <p className="inspector-hint">یک پیشنهاد رو باز کن، خط‌ها و لایه رو بازبینی کن و اگر مناسب بود ذخیره‌اش کن.</p>
              )}
              {proposals && proposals.length === 0 && (
                <p className="inspector-hint" role="status">پیشنهادی برای بازبینی باقی نمونده.</p>
              )}
              {proposals?.map((proposal) => (
                <div className="bundle-link-row" key={proposal.id}>
                  <button
                    type="button" className="ghost-btn" disabled={pending} aria-pressed={activeProposal === proposal.id}
                    onClick={() => editProposal(proposal)}
                  >
                    {proposal.layer === "core" ? "اصلی" : "حاشیه‌ای"}، خط {describeSpans(proposal.spans)}
                  </button>
                  <button
                    type="button" className="ghost-btn" disabled={pending}
                    aria-label={`رد پیشنهاد خط ${describeSpans(proposal.spans)}`}
                    onClick={() => discardProposal(proposal.id)}
                  >
                    رد پیشنهاد
                  </button>
                </div>
              ))}
            </section>
          )}
          {data && (
            <form onSubmit={save} className="bundle-workbench">
              <fieldset disabled={pending} className="bundle-fields">
                <legend>خط‌های بسته</legend>
                <p className="inspector-hint">خط‌های مربوط رو انتخاب کن؛ می‌تونن توی چند جای نوشته باشن.</p>
                <div className="bundle-lines" ref={lineList}>
                  {lines.map((line, index) => {
                    const marked = highlight.some(([start, end]) => index >= start && index <= end);
                    return (
                      <label key={index} className={`bundle-line${marked ? " is-highlighted" : ""}`}>
                        <input
                          type="checkbox" checked={selected.has(index)} onChange={() => toggleLine(index)}
                          aria-label={`خط ${toPersianDigits(index + 1)}`}
                        />
                        <span className="bundle-line-number" aria-hidden="true">{toPersianDigits(index + 1)}</span>
                        <span className="bundle-line-text">{line || "\u00a0"}</span>
                      </label>
                    );
                  })}
                </div>
                {hasSelection && (
                  <label className="field-block">
                    <span className="field-label">لایهٔ بسته</span>
                    <select className="select-input" value={layer} onChange={(e) => setLayer(e.target.value as BundleLayer)}>
                      <option value="core">اصلی</option>
                      <option value="surface">حاشیه‌ای</option>
                    </select>
                  </label>
                )}
              </fieldset>

              {data.bundles.length > 0 && (
                <div className="bundle-saved">
                  <h4>بسته‌های ذخیره‌شده</h4>
                  {data.bundles.map((bundle) => (
                    <button
                      type="button" key={bundle.id} className="ghost-btn"
                      disabled={!bundle.is_current || pending} aria-pressed={bundle.id === bundleId}
                      onClick={() => {
                        setBundleId(bundle.id);
                        setSelected(new Set());
                        setHighlight(bundle.spans);
                        setActiveProposal(null);
                      }}
                    >
                      {bundle.layer === "core" ? "اصلی" : "حاشیه‌ای"}، خط {describeSpans(bundle.spans)}
                      {!bundle.is_current && " (نسخهٔ قبلی)"}
                    </button>
                  ))}
                </div>
              )}

              <fieldset className="bundle-fields" disabled={pending}>
                <legend>اتصال به حس</legend>
                <label className="field-block">
                  <span className="field-label">مفهوم</span>
                  <select className="select-input" value={conceptId} onChange={(e) => chooseConcept(e.target.value)}>
                    <option value="">بدون اتصال</option>
                    <option value="new">ساخت حس تازه</option>
                    {concepts.map((concept) => <option key={concept.id} value={concept.id}>{concept.name}</option>)}
                    {chosenConcept && !concepts.some((concept) => concept.id === chosenConcept.id) && (
                      <option value={chosenConcept.id}>{chosenConcept.name}</option>
                    )}
                  </select>
                </label>
                {chosenConcept?.description && <p className="inspector-hint">{chosenConcept.description}</p>}
                {conceptId === "new" && (
                  <>
                    <label className="field-block">
                      <span className="field-label">نام حس</span>
                      <input className="text-input" value={name} maxLength={150} onChange={(e) => { setName(e.target.value); setMatches(null); }} />
                    </label>
                    <label className="field-block">
                      <span className="field-label">توضیح حس (اختیاری)</span>
                      <textarea className="textarea-input" rows={2} value={description} onChange={(e) => { setDescription(e.target.value); setMatches(null); }} />
                    </label>
                    <button type="button" className="ghost-btn" disabled={!name.trim()} onClick={() => void checkMatches()}>بررسی حس‌های مشابه</button>
                    {matches !== null && (
                      <div className="bundle-saved">
                        {matches.length === 0 && <p className="inspector-hint">مفهومی برای تطبیق پیدا نشد.</p>}
                        {matches.map((match) => (
                          <button
                            type="button" key={match.id} className="ghost-btn bundle-match"
                            onClick={() => chooseConcept(match.id)}
                          >
                            <span>{match.name} ({toPersianDigits(Math.round(match.similarity * 100))}٪)</span>
                            {match.description && <span className="inspector-hint">{match.description}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {existingLink && (
                  <label className="bundle-replace">
                    <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                    شاهد تازه جایگزین شاهد قبلی شود
                  </label>
                )}
                <button className="primary-btn" type="submit" disabled={!canSave}>
                  {pending ? "در حال انجام…" : hasSelection ? (conceptId ? "ذخیرهٔ بسته و اتصال" : "ذخیرهٔ بسته") : "ثبت اتصال"}
                </button>
              </fieldset>
            </form>
          )}
          {data && data.links.length > 0 && (
            <div className="bundle-saved">
              <h4>حس‌های متصل</h4>
              {data.links.map((link) => (
                <div className="bundle-link-row" key={link.concept_id}>
                  <button
                    type="button" className="ghost-btn" disabled={link.spans.length === 0 || pending}
                    onClick={() => {
                      setSelected(new Set());
                      setBundleId(null);
                      setHighlight(link.spans);
                      setActiveProposal(null);
                    }}
                  >
                    {link.name}{link.spans.length ? `، خط ${describeSpans(link.spans)}` : ""}
                  </button>
                  {link.needs_review && <button type="button" className="ghost-btn" onClick={() => {
                    chooseConcept(link.concept_id);
                    setReplace(true);
                    setHighlight([]);
                    setBundleId(null);
                    setActiveProposal(null);
                  }}>بازبینی شاهد</button>}
                  {!link.needs_review && !link.spans.length && <span className="inspector-hint">بدون شاهد</span>}
                  {removing === link.concept_id ? (
                    <>
                      <button type="button" className="ghost-btn" disabled={pending} onClick={() => void remove(link)}>
                        برداشتن اتصال
                      </button>
                      <button type="button" className="ghost-btn" disabled={pending} onClick={() => setRemoving(null)}>انصراف</button>
                    </>
                  ) : <button type="button" className="ghost-btn" disabled={pending} onClick={() => setRemoving(link.concept_id)}>حذف اتصال</button>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
