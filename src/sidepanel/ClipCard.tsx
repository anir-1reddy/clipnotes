import { useEffect, useRef, useState } from 'react';
import { deleteClip, updateClip } from '../shared/db';
import { sourceLabel } from '../shared/render';
import { TAGS, type Clip, type ClipTag, type Section } from '../shared/types';
import { Rendered } from './Rendered';

export interface DragApi {
  draggingId: string | null;
  hint: { clipId: string; before: boolean } | null;
  start: (clipId: string) => void;
  end: () => void;
  over: (clipId: string, before: boolean) => void;
  drop: (targetClipId: string, before: boolean) => void;
}

interface Props {
  clip: Clip;
  sections: Section[];
  isFirst: boolean;
  isLast: boolean;
  drag: DragApi;
  onNudge: (direction: -1 | 1) => void;
  onMoveToSection: (sectionId: string | null) => void;
  /** Shown in search results, where clips from several notebooks are mixed. */
  notebookName?: string;
  onOpenNotebook?: () => void;
  selected?: boolean;
  onSelect?: (selected: boolean) => void;
}

function CommentBox({ clip }: { clip: Clip }) {
  const [value, setValue] = useState(clip.comment);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(clip.comment), [clip.comment]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="comment-box"
      rows={1}
      placeholder="Add your own note…"
      aria-label="Your note for this clip"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value !== clip.comment && void updateClip(clip.id, { comment: value })}
    />
  );
}

export function ClipCard({ clip, sections, isFirst, isLast, drag, onNudge, onMoveToSection, notebookName, onOpenNotebook, selected, onSelect }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(clip.markdown);
  const cardRef = useRef<HTMLLIElement>(null);
  const searchResult = notebookName !== undefined;

  const hint = drag.hint?.clipId === clip.id ? (drag.hint.before ? ' drop-before' : ' drop-after') : '';
  const isBefore = (e: React.DragEvent): boolean => {
    const box = cardRef.current!.getBoundingClientRect();
    return e.clientY < box.top + box.height / 2;
  };

  return (
    <li
      ref={cardRef}
      className={`clip tag-${clip.tag}${drag.draggingId === clip.id ? ' dragging' : ''}${hint}`}
      data-clip-id={clip.id}
      onDragOver={(e) => {
        if (!drag.draggingId || searchResult) return;
        e.preventDefault();
        e.stopPropagation();
        drag.over(clip.id, isBefore(e));
      }}
      onDrop={(e) => {
        if (!drag.draggingId || searchResult) return;
        e.preventDefault();
        e.stopPropagation();
        drag.drop(clip.id, isBefore(e));
      }}
    >
      <div className="clip-top">
        {onSelect && <input className="clip-select" type="checkbox" aria-label="Select clip" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} />}
        {!searchResult && (
          <span
            className="grip"
            draggable
            role="img"
            aria-label="Drag to reorder"
            title="Drag to reorder"
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', clip.id);
              if (cardRef.current) e.dataTransfer.setDragImage(cardRef.current, 12, 12);
              drag.start(clip.id);
            }}
            onDragEnd={drag.end}
          >
            ⋮⋮
          </span>
        )}
        <select
          className="tag-select"
          aria-label="Label"
          value={clip.tag}
          onChange={(e) => void updateClip(clip.id, { tag: e.target.value as ClipTag })}
        >
          {TAGS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        {searchResult ? (
          <button className="ghost in-notebook" onClick={onOpenNotebook} title="Open this notebook">
            In {notebookName}
          </button>
        ) : (
          <>
            {sections.length > 0 && (
              <select
                className="section-select"
                aria-label="Move to section"
                value={clip.sectionId ?? ''}
                onChange={(e) => onMoveToSection(e.target.value || null)}
              >
                <option value="">No section</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            )}
            <span className="spacer" />
            <button className="ghost icon" disabled={isFirst} onClick={() => onNudge(-1)} aria-label="Move clip up" title="Move up">
              ↑
            </button>
            <button className="ghost icon" disabled={isLast} onClick={() => onNudge(1)} aria-label="Move clip down" title="Move down">
              ↓
            </button>
          </>
        )}
      </div>

      {editing ? (
        <div className="editor">
          <textarea className="edit-box" aria-label="Clip text (Markdown)" value={draft} onChange={(e) => setDraft(e.target.value)} rows={8} />
          <div className="editor-actions">
            <button
              className="primary"
              onClick={() => {
                if (draft.trim()) void updateClip(clip.id, { markdown: draft.trim() });
                setEditing(false);
              }}
            >
              Save
            </button>
            <button onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <Rendered markdown={clip.markdown} className="clip-body" />
      )}

      <CommentBox clip={clip} />

      <div className="clip-foot">
        {/^https?:/.test(clip.source.url) ? (
          <a className="clip-source" href={clip.source.url} target="_blank" rel="noopener noreferrer" title={clip.source.url}>
            {sourceLabel(clip.source)}
          </a>
        ) : (
          <span className="clip-source">{sourceLabel(clip.source)}</span>
        )}
        {!editing && (
          <button
            className="ghost"
            onClick={() => {
              setDraft(clip.markdown);
              setEditing(true);
            }}
            aria-label="Edit clip"
          >
            Edit
          </button>
        )}
        <button className="ghost danger" onClick={() => void deleteClip(clip.id)} aria-label="Delete clip" title="Delete clip">
          Delete
        </button>
      </div>
    </li>
  );
}
