import { useCallback, useEffect, useState } from 'react';
import { getActiveNotebook, listClips, listNotebooks, listSections, onChanged } from '../shared/db';
import type { Clip, Notebook, Section } from '../shared/types';

export interface Data {
  notebooks: Notebook[];
  active: Notebook;
  sections: Section[];
  clips: Clip[];
}

/** Loads the active notebook and reloads whenever any part of the extension changes the stored notes. */
export function useData(): Data | null {
  const [data, setData] = useState<Data | null>(null);

  const load = useCallback(async () => {
    const active = await getActiveNotebook();
    const [notebooks, sections, clips] = await Promise.all([
      listNotebooks(),
      listSections(active.id),
      listClips(active.id),
    ]);
    setData({ notebooks, active, sections, clips });
  }, []);

  useEffect(() => {
    void load();
    return onChanged(() => void load());
  }, [load]);

  return data;
}
