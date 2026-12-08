import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GraphEvaluator, nodeRegistry, storeFile, type Graph, type StoredFile } from '../../src/engine';

export const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', name));

/** A 2×2 PNG. */
export const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64'));

export const GUIDE = `<!doctype html><html><head><title>Garden guide</title><style>.tip{color:green}</style></head><body>
<h1 id="top">Garden guide</h1>
<p class="intro">Plant in spring.</p>
<h2>Watering</h2><p class="tip">Water in the morning.</p>
<h2>Prices</h2>
<table><caption>Seed prices</caption><tr><th>Seed</th><th>Price</th></tr><tr><td>Bean</td><td>2</td></tr><tr><td>Pea</td><td>3</td></tr></table>
<figure><img src="https://example.com/img/beds.jpg" alt="Raised beds"><figcaption>Our beds</figcaption></figure>
<p>See <a href="https://garden.example.org/more">more</a>.</p>
<script>document.title = 'x'</script>
</body></html>`;

/** An HTML guide (with its code kept) into an Output, plus a picture file used by nothing yet. */
export async function project(): Promise<{ graph: Graph; files: Record<string, StoredFile>; results: Awaited<ReturnType<GraphEvaluator['evaluate']>>['results'] }> {
  const guide = storeFile('guide.html', GUIDE, 'guide-file');
  const picture = storeFile('beds.png', PNG, 'picture-file');
  const graph: Graph = {
    nodes: [
      { id: 'source', type: 'documentSource', name: 'Guide', config: { fileId: guide.id, html: { keepCode: true } }, position: { x: 0, y: 0 } },
      { id: 'out', type: 'output', config: {}, position: { x: 600, y: 0 } },
    ],
    edges: [{ id: 'e1', source: 'source', sourcePort: 'document', target: 'out', targetPort: 'document' }],
  };
  const files = { [guide.id]: guide, [picture.id]: picture };
  const { results } = await new GraphEvaluator(nodeRegistry).evaluate(graph, { files });
  return { graph, files, results };
}
