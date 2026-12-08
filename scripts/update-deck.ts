// A plain deck (title, subtitle, bullets, a table per slide) for "Update from new version": the test fixtures and
// the example use it.
import PptxGenJS from 'pptxgenjs';
import type { UpdateDeckSlide } from '../src/samples';

export async function updateDeck(slides: UpdateDeckSlide[]): Promise<Buffer> {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_16x9';
  pres.defineSlideMaster({
    title: 'TITLE_AND_CONTENT',
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1 }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.5, y: 1.5, w: 9, h: 3.5 }, text: '' } },
    ],
  });
  for (const s of slides) {
    const slide = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
    slide.addText(s.title, { placeholder: 'title' });
    if (s.subtitle) slide.addText(s.subtitle, { x: 0.5, y: 2, w: 9, h: 1 });
    if (s.bullets) slide.addText(s.bullets.map((text) => ({ text, options: { bullet: true, breakLine: true } })), { placeholder: 'body' });
    if (s.table) slide.addTable(s.table.map((r, i) => r.map((text) => ({ text, options: { bold: i === 0 } }))), { x: 0.5, y: 1.5, w: 9 });
  }
  return (await pres.write({ outputType: 'nodebuffer' })) as Buffer;
}
