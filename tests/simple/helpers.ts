import { readFileSync } from 'node:fs';
import { createEditorStore } from '../../src/store/editor-store';
import { describeProject, type Results } from '../../src/simple/model';

export async function openExample(name: 'ge16-scrolly' | 'two-outputs' | 'update-from-deck') {
  const store = createEditorStore({ storage: null, evaluateDelay: 0 });
  store.getState().openExampleProject(readFileSync(`examples/${name}.node-cms.json`, 'utf8'));
  await store.getState().whenIdle();
  return store;
}

export type Store = Awaited<ReturnType<typeof openExample>>;

export const resultsOf = (store: Store): Results => ({ base: store.getState().baseResults, variants: store.getState().variantResults });

export const summaryOf = (store: Store) => describeProject(store.getState().graph, resultsOf(store), store.getState().files);
