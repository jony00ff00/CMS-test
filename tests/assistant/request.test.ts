import { describe, expect, it } from 'vitest';
import { buildInventory } from '../../src/assistant/inventory';
import { checkRequest, closest, projectIssues } from '../../src/assistant/request';
import { storeFile } from '../../src/engine';
import { fixture, project } from './helpers';

async function inventory() {
  const { graph, files, results } = await project();
  const deck = storeFile('deck.pptx', new Uint8Array(fixture('sample.pptx')), 'deck');
  return buildInventory(graph, { ...files, deck }, results);
}

describe('checking the person’s request against the project', () => {
  it('finds file names the project does not have, with the closest one', async () => {
    const inv = await inventory();
    expect(checkRequest('Load guide.html and add beds.png after the intro', inv)).toEqual([]);
    expect(checkRequest('Load guid.html please', inv)).toEqual([{ message: 'There is no file “guid.html” in the project', suggestion: 'guide.html' }]);
    expect(checkRequest('Use report.docx', inv)[0].message).toMatch(/upload it in a Document Source/);
  });

  it('finds quoted headings, classes, ids and slides that are not there', async () => {
    const inv = await inventory();
    expect(checkRequest('Wrap the “Prices” section and the "Watering" one', inv)).toEqual([]);
    expect(checkRequest('Wrap the “Waterng” section', inv)).toEqual([{ message: 'Nothing in the documents is called “Waterng”', suggestion: 'Watering' }]);
    // Quoted text to add is not a name for anything: nothing to report.
    expect(checkRequest('Add the text “Thank you for reading, see you soon!”', inv)).toEqual([]);
    expect(checkRequest('Make every .tip green and #top bigger', inv)).toEqual([]);
    expect(checkRequest('Make every .tips green', inv)).toEqual([{ message: 'No document has the class “.tips”', suggestion: '.tip' }]);
    expect(checkRequest('Show slide 99', inv)[0].message).toMatch(/^There is no slide 99: deck.pptx has \d+ slides$/);
  });

  it('lists problems already in the project', async () => {
    const { graph, files, results } = await project();
    const broken = storeFile('broken.json', '{ "a": ', 'broken');
    const withBroken = { ...graph, nodes: [...graph.nodes, { id: 'bad', type: 'documentSource', config: { fileId: 'broken' } }] };
    const inv = await buildInventory(withBroken, { ...files, broken }, { ...results, bad: { status: 'error', message: 'broken.json: line 1, column 8: the text ends too early', outputs: {}, warnings: [], info: {}, key: '', cached: false, duration: 0 } });
    expect(projectIssues(inv)).toEqual([
      'broken.json could not be read: broken.json: line 1, column 8: the text ends too early',
      'bad fails: broken.json: line 1, column 8: the text ends too early',
    ]);
  });

  it('suggests only close names', () => {
    expect(closest('Wattering', ['Watering', 'Prices'])).toBe('Watering');
    expect(closest('Zebra', ['Watering', 'Prices'])).toBeUndefined();
  });
});
