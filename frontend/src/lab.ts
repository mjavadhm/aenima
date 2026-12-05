import cytoscape, { type Core } from "cytoscape";
import "./index.css";
import { toPersianDigits } from "./lib/jalali";

interface LabChunk {
  cid: string;
  note_id: string;
  note_short: string;
  note_label: string;
  index: number;
  start_line: number;
  end_line: number;
  text: string;
}

interface LabNote {
  id: string;
  short_id: string;
  label: string;
  content: string;
  chunks: LabChunk[];
}

interface LabChunkPair {
  a_cid: string;
  b_cid: string;
  a_note_id: string;
  b_note_id: string;
  similarity: number;
}

interface NoteChunkScore {
  note_id: string;
  cid: string;
  similarity: number;
}

interface LabSnapshot {
  models: {
    chunking?: string;
    embedding?: string;
  };
  notes: LabNote[];
  chunks: LabChunk[];
  chunk_pairs: LabChunkPair[];
  note_chunk_scores: NoteChunkScore[];
}

interface DiscoveredEdge {
  id: string;
  source: string;
  target: string;
  similarity: number;
  sourceScore: number;
  targetScore: number;
  color: string;
  axisTitle: string;
  axisSeed: LabChunk;
  chunkA: LabChunk;
  chunkB: LabChunk;
}

interface SharedAxis {
  id: string;
  seed: LabChunk;
  color: string;
  noteMatches: Array<{ note: LabNote; score: number; matchedChunk?: LabChunk }>;
}

type MatchMode = "whole" | "chunk";

const AXIS_COLORS = [
  "#d4a359",
  "#5fa88e",
  "#ec4899",
  "#60a5fa",
  "#a78bfa",
  "#f59e0b",
  "#34d399",
] as const;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let snapshot: LabSnapshot | null = null;
let cy: Core | null = null;
let matchMode: MatchMode = "whole";
let selectedNoteId: string | null = null;
let selectedEdgeId: string | null = null;
let currentEdges: DiscoveredEdge[] = [];
let currentAxes: SharedAxis[] = [];
let totalUniqueAxes = 0;

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function buildUniqueAxes(dedupThreshold: number): Array<{ seed: LabChunk; members: LabChunk[] }> {
  if (!snapshot) return [];
  const simLookup = new Map<string, number>();
  for (const pair of snapshot.chunk_pairs) {
    simLookup.set(pairKey(pair.a_cid, pair.b_cid), pair.similarity);
  }

  const axes: Array<{ seed: LabChunk; members: LabChunk[] }> = [];
  for (const chunk of snapshot.chunks) {
    let bestAxis: { seed: LabChunk; members: LabChunk[] } | null = null;
    let bestSim = -1;
    for (const axis of axes) {
      if (axis.seed.note_id === chunk.note_id) continue;
      const s = simLookup.get(pairKey(chunk.cid, axis.seed.cid)) ?? -1;
      if (s >= dedupThreshold && s > bestSim) {
        bestSim = s;
        bestAxis = axis;
      }
    }
    if (bestAxis) {
      bestAxis.members.push(chunk);
    } else {
      axes.push({ seed: chunk, members: [chunk] });
    }
  }
  return axes;
}

function computeGraphModel(threshold: number): {
  totalAxes: number;
  axes: SharedAxis[];
  edges: DiscoveredEdge[];
} {
  if (!snapshot) return { totalAxes: 0, axes: [], edges: [] };

  const noteById = new Map(snapshot.notes.map((n) => [n.id, n]));
  const chunkPairLookup = new Map<string, number>();
  for (const pair of snapshot.chunk_pairs) {
    chunkPairLookup.set(pairKey(pair.a_cid, pair.b_cid), pair.similarity);
  }
  const noteChunkLookup = new Map<string, number>();
  for (const row of snapshot.note_chunk_scores) {
    noteChunkLookup.set(`${row.note_id}|${row.cid}`, row.similarity);
  }

  // Deduplicate chunk seeds at max(0.78, threshold) so duplicate chunks don't spawn duplicate axes.
  const dedupFloor = Math.max(0.78, threshold);
  const rawAxes = buildUniqueAxes(dedupFloor);
  const sharedAxes: SharedAxis[] = [];
  const edges: DiscoveredEdge[] = [];

  for (const rawAxis of rawAxes) {
    if (matchMode === "whole") {
      // Whole-note vectors scored against the chunk-derived axis seed!
      const matches: Array<{ note: LabNote; score: number }> = [];
      for (const note of snapshot.notes) {
        const s = noteChunkLookup.get(`${note.id}|${rawAxis.seed.cid}`) ?? 0;
        if (s >= threshold) {
          matches.push({ note, score: s });
        }
      }
      if (matches.length < 2) continue;

      const color = AXIS_COLORS[sharedAxes.length % AXIS_COLORS.length];
      const axisTitle = `محور ${toPersianDigits(sharedAxes.length + 1)}`;
      sharedAxes.push({
        id: `axis-${sharedAxes.length + 1}`,
        seed: rawAxis.seed,
        color,
        noteMatches: matches,
      });

      for (let i = 0; i < matches.length; i += 1) {
        for (let j = i + 1; j < matches.length; j += 1) {
          const a = matches[i];
          const b = matches[j];
          edges.push({
            id: `whole:${rawAxis.seed.cid}:${a.note.id}:${b.note.id}`,
            source: a.note.id,
            target: b.note.id,
            similarity: Math.min(a.score, b.score),
            sourceScore: a.score,
            targetScore: b.score,
            color,
            axisTitle,
            axisSeed: rawAxis.seed,
            chunkA: a.note.chunks[0] ?? rawAxis.seed,
            chunkB: b.note.chunks[0] ?? rawAxis.seed,
          });
        }
      }
    } else {
      // Chunk-to-chunk matching along deduplicated axes
      const byNote = new Map<string, { chunk: LabChunk; score: number }>();
      for (const member of rawAxis.members) {
        const s =
          member.cid === rawAxis.seed.cid
            ? 1.0
            : (chunkPairLookup.get(pairKey(member.cid, rawAxis.seed.cid)) ?? 0);
        if (s < threshold) continue;
        const prev = byNote.get(member.note_id);
        if (!prev || s > prev.score) {
          byNote.set(member.note_id, { chunk: member, score: s });
        }
      }
      if (byNote.size < 2) continue;

      const color = AXIS_COLORS[sharedAxes.length % AXIS_COLORS.length];
      const axisTitle = `محور ${toPersianDigits(sharedAxes.length + 1)}`;
      const entries = Array.from(byNote.values());
      sharedAxes.push({
        id: `axis-${sharedAxes.length + 1}`,
        seed: rawAxis.seed,
        color,
        noteMatches: entries
          .map((e) => ({
            note: noteById.get(e.chunk.note_id)!,
            score: e.score,
            matchedChunk: e.chunk,
          }))
          .filter((x) => Boolean(x.note)),
      });

      for (let i = 0; i < entries.length; i += 1) {
        for (let j = i + 1; j < entries.length; j += 1) {
          const ca = entries[i].chunk;
          const cb = entries[j].chunk;
          const pairSim =
            chunkPairLookup.get(pairKey(ca.cid, cb.cid)) ??
            Math.min(entries[i].score, entries[j].score);
          edges.push({
            id: `chunk:${rawAxis.seed.cid}:${ca.note_id}:${cb.note_id}`,
            source: ca.note_id,
            target: cb.note_id,
            similarity: pairSim,
            sourceScore: entries[i].score,
            targetScore: entries[j].score,
            color,
            axisTitle,
            axisSeed: rawAxis.seed,
            chunkA: ca,
            chunkB: cb,
          });
        }
      }
    }
  }

  return { totalAxes: rawAxes.length, axes: sharedAxes, edges };
}

function renderSidebar() {
  const el = document.getElementById("lab-sidebar");
  if (!el || !snapshot) return;

  if (selectedEdgeId) {
    const edge = currentEdges.find((e) => e.id === selectedEdgeId);
    if (edge) {
      const noteA = snapshot.notes.find((n) => n.id === edge.source);
      const noteB = snapshot.notes.find((n) => n.id === edge.target);

      if (matchMode === "whole") {
        const pctA = toPersianDigits(Math.round(edge.sourceScore * 100));
        const pctB = toPersianDigits(Math.round(edge.targetScore * 100));
        el.innerHTML = `
          <div class="inspector" style="padding:0">
            <div class="inspector-header">
              <div>
                <h3 class="inspector-title">${esc(edge.axisTitle)} (کل نود × محور)</h3>
                <p class="inspector-subtitle">ساخته‌شده از چانکِ ${esc(edge.axisSeed.cid)}</p>
              </div>
              <button type="button" class="ghost-btn" id="lab-clear-sel">بستن</button>
            </div>

            <article class="pair-node" style="border-color:${edge.color}">
              <div class="pair-node-head">
                <strong style="font-size:0.88rem;color:var(--ochre)">بذرِ محور (${esc(edge.axisSeed.cid)})</strong>
                <span class="note-row-date">منبع ساخت این یال</span>
              </div>
              <p class="full-note-body">${esc(edge.axisSeed.text)}</p>
            </article>

            <div class="pair-stack">
              <article class="pair-node">
                <div class="pair-node-head">
                  <button type="button" class="link-heading lab-open-note" data-note="${esc(noteA?.id ?? "")}">
                    ${esc(noteA?.short_id ?? "")} — ${esc(noteA?.label ?? "")}
                  </button>
                  <span class="score-pill">تطابق کل: ${pctA}٪</span>
                </div>
                <p class="full-note-body">${esc(noteA?.content ?? "")}</p>
              </article>
              <article class="pair-node">
                <div class="pair-node-head">
                  <button type="button" class="link-heading lab-open-note" data-note="${esc(noteB?.id ?? "")}">
                    ${esc(noteB?.short_id ?? "")} — ${esc(noteB?.label ?? "")}
                  </button>
                  <span class="score-pill">تطابق کل: ${pctB}٪</span>
                </div>
                <p class="full-note-body">${esc(noteB?.content ?? "")}</p>
              </article>
            </div>
          </div>
        `;
      } else {
        const pct = toPersianDigits(Math.round(edge.similarity * 100));
        el.innerHTML = `
          <div class="inspector" style="padding:0">
            <div class="inspector-header">
              <div>
                <h3 class="inspector-title">${esc(edge.axisTitle)} — شباهت ${pct}٪</h3>
                <p class="inspector-subtitle">دو چانکِ متصل‌شده به یکدیگر</p>
              </div>
              <button type="button" class="ghost-btn" id="lab-clear-sel">بستن</button>
            </div>
            <div class="pair-stack">
              <article class="pair-node">
                <div class="pair-node-head">
                  <button type="button" class="link-heading lab-open-note" data-note="${esc(edge.chunkA.note_id)}">
                    ${esc(edge.chunkA.cid)} — ${esc(noteA?.label ?? "")}
                  </button>
                  <span class="note-row-date">خط ${toPersianDigits(edge.chunkA.start_line + 1)} تا ${toPersianDigits(edge.chunkA.end_line + 1)}</span>
                </div>
                <p class="full-note-body">${esc(edge.chunkA.text)}</p>
              </article>
              <article class="pair-node">
                <div class="pair-node-head">
                  <button type="button" class="link-heading lab-open-note" data-note="${esc(edge.chunkB.note_id)}">
                    ${esc(edge.chunkB.cid)} — ${esc(noteB?.label ?? "")}
                  </button>
                  <span class="note-row-date">خط ${toPersianDigits(edge.chunkB.start_line + 1)} تا ${toPersianDigits(edge.chunkB.end_line + 1)}</span>
                </div>
                <p class="full-note-body">${esc(edge.chunkB.text)}</p>
              </article>
            </div>
          </div>
        `;
      }
      bindSidebarActions();
      return;
    }
  }

  if (selectedNoteId) {
    const note = snapshot.notes.find((n) => n.id === selectedNoteId);
    if (note) {
      const chunksHtml = note.chunks
        .map(
          (ch) => `
          <article class="pair-node">
            <div class="pair-node-head">
              <span class="tag-exception">${esc(ch.cid)}</span>
              <span class="note-row-date">خط ${toPersianDigits(ch.start_line + 1)} تا ${toPersianDigits(ch.end_line + 1)}</span>
            </div>
            <p class="full-note-body">${esc(ch.text)}</p>
          </article>
        `
        )
        .join("");

      el.innerHTML = `
        <div class="inspector" style="padding:0">
          <div class="inspector-header">
            <div>
              <h3 class="inspector-title">${esc(note.short_id)} — ${esc(note.label)}</h3>
              <p class="inspector-subtitle">تفکیک‌شده به ${toPersianDigits(note.chunks.length)} چانک توسط LLM</p>
            </div>
            <button type="button" class="ghost-btn" id="lab-clear-sel">بستن</button>
          </div>
          <div class="pair-stack">${chunksHtml}</div>
        </div>
      `;
      bindSidebarActions();
      return;
    }
  }

  const modeHint =
    matchMode === "whole"
      ? "چانک‌ها فقط بانک محورهای یکتا را می‌سازند؛ سپس بردار کلِ هر نوشته (V_note) با هر محور سنجیده می‌شود."
      : "مقایسه مستقیم بین چانک‌های نوشته‌ها روی محورهای یکتاشده.";

  const axesHtml =
    currentAxes.length > 0
      ? currentAxes
          .map((ax, idx) => {
            const members = ax.noteMatches
              .map((m) => `${m.note.short_id} (${toPersianDigits(Math.round(m.score * 100))}٪)`)
              .join("، ");
            return `
              <li class="note-list-item" style="padding:0.7rem 0">
                <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.25rem">
                  <span class="dim-dot" style="background:${ax.color}"></span>
                  <strong style="font-size:0.9rem">محور ${toPersianDigits(idx + 1)} (بذر: ${esc(ax.seed.cid)})</strong>
                </div>
                <div class="note-row-date" style="margin-bottom:0.25rem">${esc(members)}</div>
                <p class="note-row-excerpt">${esc(ax.seed.text.slice(0, 110))}${ax.seed.text.length > 110 ? "…" : ""}</p>
              </li>
            `;
          })
          .join("")
      : `<p class="empty-copy">در این آستانه محور مشترکی دو نود را وصل نکرد؛ اسلایدر را کمی پایین‌تر بیاور.</p>`;

  el.innerHTML = `
    <div class="archive-panel">
      <div>
        <h3 class="inspector-title" style="margin-bottom:0.35rem">محورهای فعال (${toPersianDigits(currentAxes.length)} از ${toPersianDigits(totalUniqueAxes)} محور یکتا)</h3>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.75rem">${modeHint}</p>
        <ul class="note-list">${axesHtml}</ul>
      </div>
    </div>
  `;
  bindSidebarActions();
}

function bindSidebarActions() {
  document.getElementById("lab-clear-sel")?.addEventListener("click", () => {
    selectedEdgeId = null;
    selectedNoteId = null;
    updateHighlights();
    renderSidebar();
  });

  document.querySelectorAll(".lab-open-note").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nid = btn.getAttribute("data-note");
      if (!nid) return;
      selectedEdgeId = null;
      selectedNoteId = nid;
      updateHighlights();
      renderSidebar();
    });
  });
}

function updateHighlights() {
  if (!cy) return;
  cy.batch(() => {
    cy!.elements().removeClass("is-selected is-dimmed");
    if (selectedEdgeId) {
      const edgeEl = cy!.getElementById(selectedEdgeId);
      if (edgeEl.nonempty()) {
        cy!.elements().addClass("is-dimmed");
        edgeEl.removeClass("is-dimmed").addClass("is-selected");
        edgeEl.connectedNodes().removeClass("is-dimmed").addClass("is-selected");
      }
    } else if (selectedNoteId) {
      const nodeEl = cy!.getElementById(selectedNoteId);
      if (nodeEl.nonempty()) {
        cy!.elements().addClass("is-dimmed");
        nodeEl.removeClass("is-dimmed").addClass("is-selected");
        nodeEl.connectedEdges().removeClass("is-dimmed").addClass("is-selected");
        nodeEl.neighborhood("node").removeClass("is-dimmed");
      }
    }
  });
}

function renderGraph(isInitial: boolean) {
  if (!snapshot) return;
  const slider = document.getElementById("lab-threshold") as HTMLInputElement;
  const threshold = Number(slider.value);

  document.getElementById("lab-thresh-label")!.textContent =
    toPersianDigits(Math.round(threshold * 100)) + "٪";

  const { totalAxes, axes, edges } = computeGraphModel(threshold);
  totalUniqueAxes = totalAxes;
  currentAxes = axes;
  currentEdges = edges;

  if (selectedEdgeId && !edges.some((e) => e.id === selectedEdgeId)) {
    selectedEdgeId = null;
  }

  document.getElementById("lab-summary")!.textContent =
    `${toPersianDigits(snapshot.notes.length)} نوشته، ${toPersianDigits(totalAxes)} محور یکتا و ${toPersianDigits(edges.length)} یال`;

  if (!cy) {
    cy = cytoscape({
      container: document.getElementById("lab-cy"),
      minZoom: 0.4,
      maxZoom: 2.2,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "#263044",
            "border-color": "#eae5dc",
            "border-width": 1.8,
            width: 30,
            height: 30,
            label: "data(label)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 11,
            "text-valign": "bottom",
            "text-margin-y": 8,
            "text-wrap": "wrap",
            "text-max-width": "130px",
          },
        },
        {
          selector: "node.is-selected",
          style: {
            "background-color": "#d4a359",
            width: 34,
            height: 34,
          },
        },
        {
          selector: "node.is-dimmed",
          style: { opacity: 0.28 },
        },
        {
          selector: "edge",
          style: {
            "curve-style": "bezier",
            "control-point-step-size": 44,
            width: 2.6,
            "line-color": "data(color)",
            opacity: 0.9,
            label: "data(label)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 10,
            "text-background-color": "#141923",
            "text-background-opacity": 0.88,
            "text-background-padding": "3px",
            "text-background-shape": "roundrectangle",
          },
        },
        {
          selector: "edge.is-selected",
          style: {
            width: 3.8,
            opacity: 1,
          },
        },
        {
          selector: "edge.is-dimmed",
          style: { opacity: 0.1 },
        },
      ],
    });

    cy.on("tap", "node", (ev) => {
      selectedEdgeId = null;
      selectedNoteId = ev.target.id();
      updateHighlights();
      renderSidebar();
    });

    cy.on("tap", "edge", (ev) => {
      selectedNoteId = null;
      selectedEdgeId = ev.target.id();
      updateHighlights();
      renderSidebar();
    });

    cy.on("tap", (ev) => {
      if (ev.target === cy) {
        selectedEdgeId = null;
        selectedNoteId = null;
        updateHighlights();
        renderSidebar();
      }
    });
  }

  const positions = new Map<string, { x: number; y: number }>();
  cy.nodes().forEach((el) => {
    positions.set(el.id(), el.position());
  });

  const nodeEls = snapshot.notes.map((n) => ({
    group: "nodes" as const,
    data: { id: n.id, label: `${n.short_id}: ${n.label}` },
    position: positions.get(n.id),
  }));

  const edgeEls = edges.map((e) => ({
    group: "edges" as const,
    data: {
      id: e.id,
      source: e.source,
      target: e.target,
      color: e.color,
      label: `${e.axisTitle} (${toPersianDigits(Math.round(e.similarity * 100))}٪)`,
    },
  }));

  cy.batch(() => {
    cy!.elements().remove();
    cy!.add([...nodeEls, ...edgeEls]);
  });

  if (isInitial) {
    cy.layout({
      name: "cose",
      animate: false,
      nodeRepulsion: () => 12000,
      idealEdgeLength: () => 160,
      padding: 60,
      fit: true,
    }).run();
  }

  updateHighlights();
  renderSidebar();
}

async function init() {
  const sidebar = document.getElementById("lab-sidebar")!;
  try {
    const res = await fetch("/api/lab/snapshot");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    snapshot = (await res.json()) as LabSnapshot;

    const modelsEl = document.getElementById("lab-models");
    if (modelsEl && snapshot.models.chunking) {
      modelsEl.textContent = `${snapshot.models.chunking} + ${snapshot.models.embedding}`;
    }

    if (!snapshot.notes.length) {
      sidebar.innerHTML = '<p class="empty-copy">هنوز نوشته‌ای در دیتابیس نیست.</p>';
      return;
    }

    renderGraph(true);

    document.getElementById("lab-threshold")?.addEventListener("input", () => renderGraph(false));

    document.getElementById("mode-whole")?.addEventListener("click", () => {
      matchMode = "whole";
      document.getElementById("mode-whole")?.classList.add("is-active");
      document.getElementById("mode-chunk")?.classList.remove("is-active");
      selectedEdgeId = null;
      renderGraph(false);
    });

    document.getElementById("mode-chunk")?.addEventListener("click", () => {
      matchMode = "chunk";
      document.getElementById("mode-chunk")?.classList.add("is-active");
      document.getElementById("mode-whole")?.classList.remove("is-active");
      selectedEdgeId = null;
      renderGraph(false);
    });
  } catch (err) {
    sidebar.innerHTML = `<div class="inline-error">${esc(
      err instanceof Error ? err.message : "خطا در بارگذاری آزمایشگاه"
    )}</div>`;
  }
}

void init();
