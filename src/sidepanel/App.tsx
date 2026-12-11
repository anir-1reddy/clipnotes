import { useCallback, useEffect, useRef, useState } from 'react';
import { planOrganisation, planQuestions } from '../shared/ai';
import {
  createNotebook,
  createSection,
  deleteClips,
  deleteNotebook,
  deleteSection,
  onChanged,
  putClips,
  setActiveNotebook,
  updateClips,
  updateNotebook,
  updateSection,
} from '../shared/db';
import { htmlToMarkdown } from '../shared/html2md';
import { applyPlan, canUndoOrganise, forgetUndo, moveClip, nudgeClip, nudgeSection, undoOrganise } from '../shared/organise';
import { notebookToFlashcards, notebookToMarkdown } from '../shared/exports';
import { buildPdf, prepareSave, safeFileName, saveFile, saveWithAttachments } from '../shared/save';
import { getAiSettings, onAiSettingsChanged } from '../shared/settings';
import { dueReviewCards, rateReviewCard, type ReviewRating } from '../shared/review';
import { TAGS, TEMPLATES, type Clip, type Request, type Response, type Section, type Source, type TemplateId } from '../shared/types';
import { ClipCard, type DragApi } from './ClipCard';
import { Rendered } from './Rendered';
import { useData } from './useData';
import { useSearch } from './useSearch';

type Status = { kind: 'idle' } | { kind: 'busy'; text: string } | { kind: 'done'; text: string } | { kind: 'error'; text: string };

const PASTED: Source = { url: '', title: 'Pasted from clipboard' };

async function ask(request: Request): Promise<Response> {
  return ((await chrome.runtime.sendMessage(request)) as Response | undefined) ?? { ok: false, error: 'No answer from ClipNotes.' };
}

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** Turns whatever is on the clipboard (a picture, formatted text or plain text) into a clip. */
async function addFromClipboard(data: DataTransfer): Promise<Response | null> {
  const image = [...data.files].find((f) => f.type.startsWith('image/'));
  if (image) return ask({ type: 'add-image-data', dataUrl: await blobToDataUrl(image), source: PASTED });
  const html = data.getData('text/html');
  if (html) {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const markdown = htmlToMarkdown(body);
    if (markdown) return ask({ type: 'add-text', markdown, source: PASTED });
  }
  const text = data.getData('text/plain').trim();
  return text ? ask({ type: 'add-text', markdown: text, source: PASTED }) : null;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A text field that saves when you leave it or press Enter, and reverts on Escape. */
function InlineTitle({ value, onSave, label, className }: { value: string; onSave: (v: string) => void; label: string; className?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    const next = draft.trim();
    if (next && next !== value) onSave(next);
    else setDraft(value);
  };
  return (
    <input
      className={className}
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function App() {
  const data = useData();
  const search = useSearch(data?.notebooks ?? []);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [aiReady, setAiReady] = useState(false);
  const [undoable, setUndoable] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reviewSession, setReviewSession] = useState<Clip[] | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [answerShown, setAnswerShown] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const activeId = data?.active.id;

  // ---- paste from clipboard ----
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"]');
      if (typing || !e.clipboardData) return;
      e.preventDefault();
      void addFromClipboard(e.clipboardData).then((res) => {
        if (res === null) setStatus({ kind: 'error', text: 'The clipboard has nothing to add.' });
        else if (res.ok) setStatus({ kind: 'done', text: res.duplicate ? `This may be a duplicate. Pasted into ${res.notebook}.` : `Pasted into ${res.notebook}` });
        else setStatus({ kind: 'error', text: res.error });
      });
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  // ---- offer our own viewer whenever the tab in front shows a PDF ----
  const [pdfTab, setPdfTab] = useState<{ url: string; tabId: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const check = (): void => {
      void ask({ type: 'active-pdf' }).then((res) => {
        if (alive) setPdfTab(res.ok && res.pdfUrl && res.tabId !== undefined ? { url: res.pdfUrl, tabId: res.tabId } : null);
      });
    };
    check();
    const onUpdated = (_id: number, change: { status?: string; url?: string }): void => {
      if (change.status === 'complete' || change.url) check();
    };
    chrome.tabs.onActivated.addListener(check);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.windows.onFocusChanged.addListener(check);
    return () => {
      alive = false;
      chrome.tabs.onActivated.removeListener(check);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.windows.onFocusChanged.removeListener(check);
    };
  }, []);

  // ---- AI availability and undo state ----
  useEffect(() => {
    const load = (): void => void getAiSettings().then((s) => setAiReady(!!s.apiKey));
    load();
    return onAiSettingsChanged(load);
  }, []);
  const refreshUndo = useCallback(() => {
    if (activeId) void canUndoOrganise(activeId).then(setUndoable);
  }, [activeId]);
  useEffect(() => {
    refreshUndo();
    setConfirmDelete(false);
    return onChanged(refreshUndo);
  }, [refreshUndo]);

  // ---- drag and drop ----
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hint, setHint] = useState<{ clipId: string; before: boolean } | null>(null);
  const [sectionHint, setSectionHint] = useState<string | null>(null);
  const clipsRef = useRef<Clip[]>([]);
  clipsRef.current = data?.clips ?? [];
  const endDrag = (): void => {
    setDraggingId(null);
    setHint(null);
    setSectionHint(null);
  };
  const drag: DragApi = {
    draggingId,
    hint,
    start: setDraggingId,
    end: endDrag,
    over: (clipId, before) => {
      setSectionHint(null);
      setHint((h) => (h?.clipId === clipId && h.before === before ? h : { clipId, before }));
    },
    drop: (targetId, before) => {
      const clips = clipsRef.current;
      const target = clips.find((c) => c.id === targetId);
      if (draggingId && target && draggingId !== targetId) {
        const group = clips.filter((c) => c.sectionId === target.sectionId && c.id !== draggingId);
        const index = group.findIndex((c) => c.id === targetId);
        const beforeId = before ? targetId : (group[index + 1]?.id ?? null);
        void moveClip(clips, draggingId, target.sectionId, beforeId);
      }
      endDrag();
    },
  };

  if (!data) return <div className="loading">Loading…</div>;
  const { query, setQuery, searching, everyClip, everySection, searchNotebook, setSearchNotebook, searchSection, setSearchSection,
    searchTag, setSearchTag, searchKind, setSearchKind, searchSite, setSearchSite, sites, filterClips } = search;
  const { notebooks, active, sections, clips } = data;
  const known = new Set(sections.map((s) => s.id));
  const loose = clips.filter((c) => !c.sectionId || !known.has(c.sectionId));
  const busy = status.kind === 'busy';

  async function snipArea(): Promise<void> {
    const res = await ask({ type: 'snip-active-tab' });
    setStatus(res.ok ? { kind: 'idle' } : { kind: 'error', text: res.error });
  }

  const savedText = (where: string, notice?: string, extra = ''): string => `Saved to ${where}${extra}${notice ? ` ${notice}` : ''}`;

  async function exportPdf(): Promise<void> {
    // Folder access has to be requested while the click is fresh, so settle the destination first.
    const target = await prepareSave();
    setStatus({ kind: 'busy', text: 'Building PDF…' });
    try {
      const blob = await buildPdf(active.id);
      const where = await saveFile(target, blob, `${safeFileName(active.title)}.pdf`);
      setStatus({ kind: 'done', text: savedText(where, target.kind === 'downloads' ? target.notice : undefined) });
    } catch (err) {
      setStatus({ kind: 'error', text: errorText(err) });
    }
  }

  async function exportMarkdown(): Promise<void> {
    const target = await prepareSave();
    setStatus({ kind: 'busy', text: 'Writing Markdown…' });
    try {
      const md = await notebookToMarkdown(active, sections, clips);
      const where = await saveWithAttachments(target, safeFileName(active.title), 'md', md.attachments, md.build);
      setStatus({ kind: 'done', text: savedText(where, target.kind === 'downloads' ? target.notice : undefined) });
    } catch (err) {
      setStatus({ kind: 'error', text: errorText(err) });
    }
  }

  async function exportFlashcards(): Promise<void> {
    const target = await prepareSave();
    setStatus({ kind: 'busy', text: 'Making flashcards…' });
    try {
      // A clip's own note is its question. With an AI key, clips without a note get a question written for them.
      const settings = await getAiSettings();
      const needQuestion = clips.filter((c) => c.kind === 'text' && !c.comment.trim());
      const questions = settings.apiKey && needQuestion.length ? await planQuestions(settings, needQuestion) : new Map<string, string>();
      const cards = notebookToFlashcards(active, clips, questions);
      if (!cards.count) {
        setStatus({ kind: 'error', text: 'No cards to make yet. Write a question in a clip’s note, or add an AI key in Settings to have questions written for you.' });
        return;
      }
      const where = await saveFile(target, new Blob([cards.text], { type: 'text/plain' }), `${safeFileName(active.title)} flashcards.txt`);
      const skipped = cards.skipped ? ` ${cards.skipped} ${cards.skipped === 1 ? 'clip has' : 'clips have'} no note and got no card.` : '';
      setStatus({ kind: 'done', text: savedText(where, target.kind === 'downloads' ? target.notice : undefined, ` (${cards.count} ${cards.count === 1 ? 'card' : 'cards'} for Anki).${skipped}`) });
    } catch (err) {
      setStatus({ kind: 'error', text: errorText(err) });
    }
  }

  async function organise(): Promise<void> {
    setStatus({ kind: 'busy', text: 'Asking the AI for an outline…' });
    try {
      // Send clips in the order they are shown, so "captured around it" means what the user sees.
      const ordered = [...loose, ...sections.flatMap((s) => clips.filter((c) => c.sectionId === s.id))];
      const plan = await planOrganisation(await getAiSettings(), active.title, ordered);
      await applyPlan(active.id, plan);
      setStatus({ kind: 'done', text: `Organised into ${plan.length} ${plan.length === 1 ? 'section' : 'sections'}. Clip text was not changed.` });
    } catch (err) {
      setStatus({ kind: 'error', text: errorText(err) });
    }
  }

  async function newNotebook(): Promise<void> {
    const nb = await createNotebook(`Notebook ${notebooks.length + 1}`);
    await setActiveNotebook(nb.id);
    setStatus({ kind: 'done', text: 'New notebook created. New clips now go here.' });
  }

  async function startReview(): Promise<void> {
    const due = await dueReviewCards(active.id, clips);
    if (!due.length) {
      setStatus({ kind: 'done', text: 'No review cards are due. Add a question in a text clip’s note to make it a card.' });
      return;
    }
    setReviewSession(due);
    setReviewIndex(0);
    setAnswerShown(false);
    setStatus({ kind: 'idle' });
  }

  async function rateCurrentCard(rating: ReviewRating): Promise<void> {
    const current = reviewSession?.[reviewIndex];
    if (!current) return;
    await rateReviewCard(active.id, current.id, rating);
    if (reviewSession && reviewIndex + 1 < reviewSession.length) {
      setReviewIndex(reviewIndex + 1);
      setAnswerShown(false);
    } else {
      setReviewSession(null);
      setStatus({ kind: 'done', text: 'Review session complete. Your next review times are saved.' });
    }
  }

  async function bulkMove(sectionId: string | null): Promise<void> {
    const moving = clips.filter((clip) => selectedIds.has(clip.id)).map((clip) => ({ ...clip, sectionId }));
    const target = [...clips.filter((clip) => clip.sectionId === sectionId && !selectedIds.has(clip.id)), ...moving];
    await putClips(target.map((clip, order) => ({ ...clip, order })));
    setSelectedIds(new Set());
    setStatus({ kind: 'done', text: `Moved ${moving.length} clips.` });
  }

  async function bulkDelete(): Promise<void> {
    const count = selectedIds.size;
    await deleteClips([...selectedIds]);
    setSelectedIds(new Set());
    setConfirmBulkDelete(false);
    setStatus({ kind: 'done', text: `Deleted ${count} clips.` });
  }

  async function removeNotebook(): Promise<void> {
    const next = notebooks.find((n) => n.id !== active.id);
    await forgetUndo(active.id);
    await deleteNotebook(active.id);
    if (next) await setActiveNotebook(next.id);
    setConfirmDelete(false);
    setStatus({ kind: 'done', text: `Deleted “${active.title}”.` });
  }

  const sectionDropProps = (sectionId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!draggingId) return;
      e.preventDefault();
      setHint(null);
      setSectionHint(sectionId ?? 'loose');
    },
    onDrop: (e: React.DragEvent) => {
      if (!draggingId) return;
      e.preventDefault();
      void moveClip(clipsRef.current, draggingId, sectionId, null);
      endDrag();
    },
  });

  const renderClips = (list: Clip[]) =>
    list.map((c, i) => (
      <ClipCard
        key={c.id}
        clip={c}
        sections={sections}
        isFirst={i === 0}
        isLast={i === list.length - 1}
        drag={drag}
        onNudge={(d) => void nudgeClip(clips, c.id, d)}
        onMoveToSection={(sectionId) => void moveClip(clips, c.id, sectionId, null)}
        selected={selectedIds.has(c.id)}
        onSelect={(checked) => setSelectedIds((current) => { const next = new Set(current); if (checked) next.add(c.id); else next.delete(c.id); return next; })}
      />
    ));

  const sectionBlock = (s: Section, index: number) => {
    const list = clips.filter((c) => c.sectionId === s.id);
    return (
      <section key={s.id} className={`section${sectionHint === s.id ? ' drop-target' : ''}`} data-section-id={s.id} {...sectionDropProps(s.id)}>
        <div className="section-head">
          <InlineTitle className="section-title" label="Section title" value={s.title} onSave={(title) => void updateSection(s.id, { title })} />
          <span className="count">{list.length}</span>
          <button className="ghost icon" disabled={index === 0} onClick={() => void nudgeSection(sections, s.id, -1)} aria-label="Move section up" title="Move section up">
            ↑
          </button>
          <button
            className="ghost icon"
            disabled={index === sections.length - 1}
            onClick={() => void nudgeSection(sections, s.id, 1)}
            aria-label="Move section down"
            title="Move section down"
          >
            ↓
          </button>
          <button className="ghost danger" onClick={() => void deleteSection(s.id)} aria-label="Remove section" title="Remove the heading. Its clips are kept.">
            Remove
          </button>
        </div>
        {list.length ? <ul className="clips">{renderClips(list)}</ul> : <p className="section-empty">Drag clips here, or pick this section from a clip’s menu.</p>}
      </section>
    );
  };

  return (
    <div className="app">
      <header className="top">
        <div className="notebook-row">
          <select
            id="notebook-select"
            aria-label="Notebook"
            value={active.id}
            onChange={(e) => {
              void setActiveNotebook(e.target.value);
              setSelectedIds(new Set());
              setReviewSession(null);
              setStatus({ kind: 'idle' });
            }}
          >
            {notebooks.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
          <button id="new-notebook" onClick={() => void newNotebook()}>
            New
          </button>
        </div>
        <div className="title-row">
          <InlineTitle className="notebook-title" label="Notebook name" value={active.title} onSave={(title) => void updateNotebook(active.id, { title })} />
          <span className="count">
            {clips.length} {clips.length === 1 ? 'clip' : 'clips'}
          </span>
        </div>
        <div className="actions">
          <button className="primary" id="export-pdf" disabled={!clips.length || busy} onClick={() => void exportPdf()}>
            Export PDF
          </button>
          <button id="snip-area" onClick={() => void snipArea()} title="Drag over part of the page to save it as a picture">
            Snip area
          </button>
          <button id="open-pdf" onClick={() => void ask({ type: 'open-viewer' })} title="Open a PDF from your computer in the ClipNotes viewer">
            Open PDF
          </button>
          <button id="add-section" onClick={() => void createSection(active.id, `Section ${sections.length + 1}`)}>
            Add section
          </button>
          {aiReady ? (
            <button id="ai-organise" disabled={clips.length < 2 || busy} onClick={() => void organise()} title="Group the clips into sections and put them in study order. The clip text is not changed.">
              AI organise
            </button>
          ) : (
            <button id="ai-setup" onClick={() => void chrome.runtime.openOptionsPage()} title="Optional. Needs your own Claude API key.">
              Set up AI organise
            </button>
          )}
          {undoable && (
            <button
              id="undo-organise"
              disabled={busy}
              onClick={() => void undoOrganise(active.id).then(() => setStatus({ kind: 'done', text: 'Restored the arrangement from before AI organise.' }))}
            >
              Undo organise
            </button>
          )}
        </div>
        <details className="more">
          <summary>More</summary>
          <div className="more-body">
            <label className="field">
              Layout
              <select id="template" value={active.template} onChange={(e) => void updateNotebook(active.id, { template: e.target.value as TemplateId })}>
                {TEMPLATES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <button id="export-md" disabled={!clips.length || busy} onClick={() => void exportMarkdown()} title="For Obsidian, Notion and other Markdown apps">
              Export Markdown
            </button>
            <button id="export-cards" disabled={!clips.length || busy} onClick={() => void exportFlashcards()} title="A file you can import into Anki">
              Export flashcards
            </button>
            <button id="review-cards" disabled={!clips.some((c) => c.kind === 'text' && c.comment.trim()) || busy} onClick={() => void startReview()} title="Review text clips that have your own question in the note field">
              Review cards
            </button>
            <button onClick={() => void chrome.runtime.openOptionsPage()}>Settings</button>
            <button onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL(`export.html?notebook=${active.id}`) })}>Preview notes</button>
            {confirmDelete ? (
              <span className="confirm">
                Delete “{active.title}” and its {clips.length} {clips.length === 1 ? 'clip' : 'clips'}?
                <button className="danger-solid" id="confirm-delete-notebook" onClick={() => void removeNotebook()}>
                  Delete
                </button>
                <button onClick={() => setConfirmDelete(false)}>Cancel</button>
              </span>
            ) : (
              <button className="ghost danger" id="delete-notebook" onClick={() => setConfirmDelete(true)}>
                Delete notebook
              </button>
            )}
          </div>
        </details>
        <div className="search-row">
          <input id="search" type="search" placeholder="Search all notebooks" aria-label="Search all notebooks" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="search-filters" aria-label="Search filters">
          <select aria-label="Filter by notebook" value={searchNotebook} onChange={(e) => setSearchNotebook(e.target.value)}>
            <option value="all">All notebooks</option>
            {notebooks.map((notebook) => <option key={notebook.id} value={notebook.id}>{notebook.title}</option>)}
          </select>
          <select aria-label="Filter by section" value={searchSection} onChange={(e) => setSearchSection(e.target.value)}>
            <option value="all">All sections</option>
            {everySection.map((section) => <option key={section.id} value={section.id}>{notebooks.find((n) => n.id === section.notebookId)?.title ?? 'Notebook'} · {section.title}</option>)}
          </select>
          <select aria-label="Filter by label" value={searchTag} onChange={(e) => setSearchTag(e.target.value)}>
            <option value="all">All labels</option>
            {TAGS.filter((tag) => tag.id !== 'none').map((tag) => <option key={tag.id} value={tag.id}>{tag.label}</option>)}
          </select>
          <select aria-label="Filter by clip type" value={searchKind} onChange={(e) => setSearchKind(e.target.value)}>
            <option value="all">All clip types</option><option value="text">Text</option><option value="image">Pictures</option>
          </select>
          <select aria-label="Filter by source site" value={searchSite} onChange={(e) => setSearchSite(e.target.value)}>
            <option value="all">All sites</option>
            {sites.map((site) => <option key={site} value={site}>{site}</option>)}
          </select>
        </div>
        {selectedIds.size > 0 && !searching && <div className="bulk-toolbar">
          <span>{selectedIds.size} selected</span>
          <select aria-label="Move selected clips" defaultValue="" onChange={(e) => { if (e.target.value) void bulkMove(e.target.value === '__none__' ? null : e.target.value); e.currentTarget.value = ''; }}>
            <option value="">Move to…</option><option value="__none__">Not in a section</option>
            {sections.map((section) => <option key={section.id} value={section.id}>{section.title}</option>)}
          </select>
          <select aria-label="Label selected clips" defaultValue="" onChange={(e) => { if (e.target.value) void updateClips([...selectedIds], { tag: e.target.value as Clip['tag'] }).then(() => setStatus({ kind: 'done', text: 'Labels updated.' })); e.currentTarget.value = ''; }}>
            <option value="">Set label…</option>{TAGS.map((tag) => <option key={tag.id} value={tag.id}>{tag.label}</option>)}
          </select>
          {confirmBulkDelete ? <><button className="danger-solid" onClick={() => void bulkDelete()}>Confirm delete {selectedIds.size}</button><button onClick={() => setConfirmBulkDelete(false)}>Cancel</button></> : <button className="ghost danger" onClick={() => setConfirmBulkDelete(true)}>Delete selected</button>}
          <button onClick={() => { setSelectedIds(new Set()); setConfirmBulkDelete(false); }}>Clear</button>
        </div>}
        {pdfTab && (
          <div className="banner" id="pdf-banner">
            <span>This tab is a PDF. Open it in the ClipNotes viewer to capture text with page numbers and snip diagrams.</span>
            <button className="primary" onClick={() => void ask({ type: 'open-viewer', url: pdfTab.url, tabId: pdfTab.tabId })}>
              Open in viewer
            </button>
          </div>
        )}
        {status.kind !== 'idle' && (
          <p className={`status ${status.kind}`} role="status">
            {status.text}
          </p>
        )}
      </header>

      {reviewSession ? (
        <main className="review-board" aria-live="polite">
          <div className="review-heading"><span>Review · {reviewIndex + 1} of {reviewSession.length}</span><button onClick={() => setReviewSession(null)}>Exit review</button></div>
          <article className="review-card">
            <h2>Question</h2>
            <p className="review-question">{reviewSession[reviewIndex]?.comment}</p>
            {answerShown ? <div className="review-answer"><h2>Answer</h2><Rendered markdown={reviewSession[reviewIndex]?.markdown ?? ''} /></div> : <button className="primary" id="show-answer" onClick={() => setAnswerShown(true)}>Show answer</button>}
          </article>
          {answerShown && <div className="review-ratings" aria-label="Rate recall">
            <button id="rate-again" onClick={() => void rateCurrentCard('again')}>Again · 10 min</button>
            <button id="rate-hard" onClick={() => void rateCurrentCard('hard')}>Hard · 1+ day</button>
            <button className="primary" id="rate-good" onClick={() => void rateCurrentCard('good')}>Good</button>
            <button id="rate-easy" onClick={() => void rateCurrentCard('easy')}>Easy · 4+ days</button>
          </div>}
        </main>
      ) : searching ? (
        <main className="board" id="search-results">
          {(() => {
            const names = new Map(notebooks.map((n) => [n.id, n.title]));
            const hits = filterClips(query).sort((a, b) => b.createdAt - a.createdAt);
            return (
              <>
                <p className="results-note">
                  {hits.length} {hits.length === 1 ? 'clip matches' : 'clips match'} “{query.trim()}”
                </p>
                <ul className="clips">
                  {hits.map((c) => (
                    <ClipCard
                      key={c.id}
                      clip={c}
                      sections={[]}
                      isFirst
                      isLast
                      drag={drag}
                      onNudge={() => undefined}
                      onMoveToSection={() => undefined}
                      notebookName={names.get(c.notebookId)}
                      onOpenNotebook={() => {
                        void setActiveNotebook(c.notebookId);
                        setQuery('');
                      }}
                    />
                  ))}
                </ul>
              </>
            );
          })()}
        </main>
      ) : clips.length === 0 && sections.length === 0 ? (
        <div className="empty">
          <h2>No clips yet</h2>
          <p>Select text on any page, then press “Add to notes” next to your selection.</p>
          <p>Right-click a picture to add it, or use “Snip area” to capture any part of a page, such as a diagram.</p>
          <p>Copied something elsewhere? Click here and paste (Ctrl/Cmd+V).</p>
        </div>
      ) : (
        <main className="board">
          {(loose.length > 0 || sections.length > 0) && (
            <section className={`section loose${sectionHint === 'loose' ? ' drop-target' : ''}`} data-section-id="" {...sectionDropProps(null)}>
              {sections.length > 0 && (
                <div className="section-head">
                  <span className="section-title static">Not in a section</span>
                  <span className="count">{loose.length}</span>
                </div>
              )}
              {loose.length ? <ul className="clips">{renderClips(loose)}</ul> : <p className="section-empty">Every clip is in a section.</p>}
            </section>
          )}
          {sections.map(sectionBlock)}
        </main>
      )}
    </div>
  );
}
