import { useEffect, useState } from 'react';
import { listAllClips, listAllSections, onChanged } from '../shared/db';
import type { Clip, Notebook, Section } from '../shared/types';

function sourceSite(clip: Clip): string {
  if (clip.source.site) return clip.source.site;
  try { return new URL(clip.source.url).hostname; } catch { return ''; }
}

/** Cross-notebook search data and filters, kept outside the main side-panel component. */
export function useSearch(notebooks: Notebook[]) {
  const [query, setQuery] = useState('');
  const [everyClip, setEveryClip] = useState<Clip[]>([]);
  const [everySection, setEverySection] = useState<Section[]>([]);
  const [searchNotebook, setSearchNotebook] = useState('all');
  const [searchSection, setSearchSection] = useState('all');
  const [searchTag, setSearchTag] = useState('all');
  const [searchKind, setSearchKind] = useState('all');
  const [searchSite, setSearchSite] = useState('all');
  const searching = query.trim().length > 0 || searchNotebook !== 'all' || searchSection !== 'all' || searchTag !== 'all' || searchKind !== 'all' || searchSite !== 'all';

  useEffect(() => {
    const load = (): void => void listAllSections().then(setEverySection);
    load();
    return onChanged(load);
  }, []);

  useEffect(() => {
    if (!searching) return;
    const load = (): void => void listAllClips().then(setEveryClip);
    load();
    return onChanged(load);
  }, [searching]);

  const sites = [...new Set(everyClip.map(sourceSite).filter(Boolean))].sort();
  const filterClips = (searchText: string): Clip[] => {
    const needle = searchText.trim().toLowerCase();
    const notebookIds = new Set(notebooks.map((n) => n.id));
    const sections = new Map(everySection.map((s) => [s.id, s]));
    return everyClip.filter((clip) => notebookIds.has(clip.notebookId) &&
      (!needle || `${clip.markdown}\n${clip.comment}\n${clip.source.title}\n${clip.source.site ?? ''}\n${clip.source.url}`.toLowerCase().includes(needle)) &&
      (searchNotebook === 'all' || clip.notebookId === searchNotebook) &&
      (searchSection === 'all' || clip.sectionId === searchSection) &&
      (searchTag === 'all' || clip.tag === searchTag) &&
      (searchKind === 'all' || clip.kind === searchKind) &&
      (searchSite === 'all' || sourceSite(clip) === searchSite) &&
      (!clip.sectionId || sections.get(clip.sectionId)?.notebookId === clip.notebookId));
  };

  return {
    query, setQuery, searching, everyClip, everySection,
    searchNotebook, setSearchNotebook, searchSection, setSearchSection,
    searchTag, setSearchTag, searchKind, setSearchKind, searchSite, setSearchSite,
    sites, filterClips,
  };
}
