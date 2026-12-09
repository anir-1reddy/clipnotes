// Settings the user controls. The API key never leaves this browser except in requests to the AI service itself.

export const DEFAULT_MODEL = 'claude-opus-5-5';

export interface AiSettings {
  apiKey: string;
  model: string;
  /** Empty means Anthropic's own address. Only needed for proxies and for automated tests. */
  baseUrl: string;
}

const KEY = 'ai';

export async function getAiSettings(): Promise<AiSettings> {
  const stored = ((await chrome.storage.local.get(KEY))[KEY] ?? {}) as Partial<AiSettings>;
  return { apiKey: stored.apiKey ?? '', model: stored.model || DEFAULT_MODEL, baseUrl: stored.baseUrl ?? '' };
}

export async function setAiSettings(settings: AiSettings): Promise<void> {
  await chrome.storage.local.set({ [KEY]: { ...settings, apiKey: settings.apiKey.trim(), model: settings.model.trim() || DEFAULT_MODEL, baseUrl: settings.baseUrl.trim() } });
}

export function onAiSettingsChanged(listener: () => void): () => void {
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && KEY in changes) listener();
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
