import './options.css';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getExistingMode, getSaveFolder, setExistingMode, setSaveFolder, type ExistingMode } from '../shared/save';
import { DEFAULT_MODEL, getAiSettings, setAiSettings, type AiSettings } from '../shared/settings';
import { createBackup, restoreBackup } from '../shared/backup';

function FolderCard() {
  const [folder, setFolder] = useState<string | null>(null);
  const [mode, setMode] = useState<ExistingMode>('keep');
  const [error, setError] = useState('');

  useEffect(() => {
    void getSaveFolder().then((h) => setFolder(h?.name ?? null));
    void getExistingMode().then(setMode);
  }, []);

  async function choose(): Promise<void> {
    setError('');
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'clipnotes-save' });
      await setSaveFolder(handle);
      setFolder(handle.name);
    } catch (err) {
      // Closing the picker without choosing is not an error worth showing.
      if (!(err instanceof DOMException && err.name === 'AbortError')) setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="card">
      <h2>Where notes are saved</h2>
      <p className="muted">
        Exported PDFs, Markdown files and flashcards go to{' '}
        <strong id="save-location">{folder ? `the folder “${folder}”` : 'Downloads/ClipNotes'}</strong>.
      </p>
      <p className="muted">
        Chrome may ask you to allow the folder again after a restart. If access is refused, the file goes to Downloads/ClipNotes instead and ClipNotes tells
        you.
      </p>
      <div className="row">
        <button className="primary" id="choose-folder" onClick={() => void choose()}>
          Choose folder…
        </button>
        <button
          id="use-downloads"
          disabled={!folder}
          onClick={() => {
            void setSaveFolder(null);
            setFolder(null);
          }}
        >
          Use Downloads
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <label htmlFor="existing">If a file with the same name is already there</label>
      <select
        id="existing"
        value={mode}
        disabled={!folder}
        onChange={(e) => {
          const next = e.target.value as ExistingMode;
          setMode(next);
          void setExistingMode(next);
        }}
      >
        <option value="keep">Keep both (the new file gets a number)</option>
        <option value="replace">Replace the old file</option>
      </select>
    </section>
  );
}

function AiCard() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [saved, setSaved] = useState('');

  useEffect(() => void getAiSettings().then(setSettings), []);
  if (!settings) return null;

  const update = (patch: Partial<AiSettings>): void => {
    setSettings({ ...settings, ...patch });
    setSaved('');
  };
  const save = async (next: AiSettings, message: string): Promise<void> => {
    await setAiSettings(next);
    setSettings(await getAiSettings());
    setSaved(message);
  };

  return (
    <section className="card">
      <h2>AI organise (optional)</h2>
      <p className="muted">
        ClipNotes works fully without AI. With your own Claude API key, the “AI organise” button groups a notebook’s clips into sections and puts them in
        study order. It never rewrites your clips.
      </p>
      <p className="muted">
        When you press that button, the text of the clips in the open notebook, your notes on them and their source titles are sent to Anthropic’s API and
        billed to your key. Pictures are not sent. The key is stored only in this browser profile.
      </p>
      <p className="muted">If you export flashcards with AI questions enabled, text clips without your own note are also sent to Anthropic to draft questions.</p>
      <label htmlFor="api-key">Claude API key</label>
      <input
        id="api-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="sk-ant-…"
        value={settings.apiKey}
        onChange={(e) => update({ apiKey: e.target.value })}
      />
      <label htmlFor="model">Model</label>
      <input id="model" type="text" spellCheck={false} placeholder={DEFAULT_MODEL} value={settings.model} onChange={(e) => update({ model: e.target.value })} />
      <details>
        <summary>Advanced</summary>
        <label htmlFor="base-url">API address</label>
        <input
          id="base-url"
          type="text"
          spellCheck={false}
          placeholder="Leave empty to use Anthropic directly"
          value={settings.baseUrl}
          onChange={(e) => update({ baseUrl: e.target.value })}
        />
      </details>
      <div className="row">
        <button className="primary" id="save-ai" onClick={() => void save(settings, settings.apiKey.trim() ? 'Saved. AI organise is now available in the side panel.' : 'Saved.')}>
          Save
        </button>
        <button id="remove-key" disabled={!settings.apiKey} onClick={() => void save({ ...settings, apiKey: '' }, 'Key removed.')}>
          Remove key
        </button>
        {saved && (
          <span className="saved" role="status">
            {saved}
          </span>
        )}
      </div>
    </section>
  );
}

function BackupCard() {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [usage, setUsage] = useState<string | null>(null);

  useEffect(() => {
    void navigator.storage?.estimate().then(({ usage: used, quota }) => {
      if (used === undefined) return;
      const mib = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;
      setUsage(quota ? `${mib(used)} used of about ${mib(quota)}` : `${mib(used)} used`);
    }).catch(() => undefined);
  }, []);

  async function download(): Promise<void> {
    setError('');
    setStatus('Creating backup…');
    try {
      const blob = await createBackup();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `ClipNotes-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setStatus('Backup downloaded. Keep it somewhere safe.');
    } catch (err) {
      setStatus('');
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function restore(file?: File): Promise<void> {
    if (!file) return;
    setError('');
    setStatus('Checking backup…');
    try {
      const count = await restoreBackup(file);
      setStatus(`Restored ${count} ${count === 1 ? 'notebook' : 'notebooks'}. Existing notes were kept.`);
    } catch (err) {
      setStatus('');
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="card">
      <h2>Backup and restore</h2>
      <p className="muted">A backup includes notebooks, sections, clips, notes, labels, sources and stored pictures. Restoring adds copies and keeps your current notes. API keys and save-folder permissions are not included.</p>
      {usage && <p className="muted" id="storage-usage">Browser storage: {usage}</p>}
      <div className="row">
        <button className="primary" id="download-backup" onClick={() => void download()}>Download backup</button>
        <label className="file-button" htmlFor="restore-backup">Restore backup…</label>
        <input id="restore-backup" type="file" accept=".zip,application/zip" onChange={(e) => { void restore(e.target.files?.[0]); e.currentTarget.value = ''; }} />
      </div>
      {status && <p className="saved" role="status">{status}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function App() {
  return (
    <main>
      <h1>ClipNotes settings</h1>
      <BackupCard />
      <FolderCard />
      <AiCard />
      <section className="card">
        <h2>Shortcuts</h2>
        <ul>
          <li>
            <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> adds the selected text to your notes.
          </li>
          <li>
            <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> starts an area snip.
          </li>
        </ul>
        <p className="muted">
          Change them at <code>chrome://extensions/shortcuts</code>.
        </p>
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
