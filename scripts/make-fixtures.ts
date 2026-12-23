// Generates the test documents in tests/fixtures. Run with `npm run fixtures`.
// The same content (src/samples.ts, also used by the app's example) is written as HTML, DOCX and JSON
// so tests can compare sources.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Document, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType,
} from 'docx';
import PptxGenJS from 'pptxgenjs';
import { LOGO_PNG, LOOK_DECK, PNG_BASE64, SAMPLE_CONTENT as content, SAMPLE_DECK, sampleHtml as html, sampleJson as json, UPDATE_DECK_ORIGINAL, UPDATE_DECK_UPDATED, updatePageHtml } from '../src/samples';
import { mediaDeck } from './media-deck';
import { templateDeck } from './template-deck';
import { updateDeck } from './update-deck';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');

async function docx(): Promise<Buffer> {
  const cell = (text: string, bold = false) =>
    new TableCell({ children: [new Paragraph({ children: [new TextRun({ text, bold })] })] });
  const doc = new Document({
    styles: {
      paragraphStyles: [{ id: 'Quote', name: 'Quote', basedOn: 'Normal', run: { italics: true } }],
    },
    numbering: {
      config: [{ reference: 'steps', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.' }] }],
    },
    sections: [{
      children: [
        new Paragraph({ text: content.title, heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          children: [
            new TextRun('Node gardens '),
            new TextRun({ text: 'grow best', italics: true }),
            new TextRun(' in '),
            new TextRun({ text: 'well-structured', bold: true }),
            new TextRun(' documents.'),
          ],
        }),
        ...content.sections.flatMap((s) => [
          new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_2 }),
          new Paragraph({ text: s.body }),
        ]),
        new Paragraph({ text: content.quote, style: 'Quote' }),
        new Paragraph({
          children: [new ImageRun({
            type: 'png',
            data: Buffer.from(PNG_BASE64, 'base64'),
            transformation: { width: 32, height: 32 },
            altText: { name: 'Logo', title: 'Logo', description: 'Logo' },
          })],
        }),
        ...content.steps.map((s) => new Paragraph({ text: s, numbering: { reference: 'steps', level: 0 } })),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: content.table.map((r, i) => new TableRow({ children: r.map((c) => cell(c, i === 0)) })),
        }),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

type Bullets = (string | Bullets)[];

/** The sample deck, with real title / body placeholders from a slide master (as PowerPoint makes them). */
async function pptx(): Promise<Buffer> {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_16x9';
  pres.defineSlideMaster({
    title: 'TITLE_AND_CONTENT',
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1 }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.5, y: 1.5, w: 9, h: 3.5 }, text: '' } },
    ],
  });
  const first = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
  first.addText(SAMPLE_DECK.title, { placeholder: 'title' });
  first.addText(SAMPLE_DECK.subtitle, { x: 0.5, y: 2, w: 9, h: 1 });
  const items = (list: Bullets, level = 0): PptxGenJS.TextProps[] =>
    list.flatMap((b) => (typeof b === 'string' ? [{ text: b, options: { bullet: true, indentLevel: level, breakLine: true } }] : items(b, level + 1)));
  for (const s of SAMPLE_DECK.slides) {
    const slide = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
    if ('hidden' in s && s.hidden) slide.hidden = true;
    slide.addText(s.title, { placeholder: 'title' });
    if ('numbered' in s && s.numbered) {
      slide.addText(s.numbered.map((t) => ({ text: t, options: { bullet: { type: 'number' }, breakLine: true } })), { placeholder: 'body' });
    } else if (s.bullets?.length) slide.addText(items(s.bullets as Bullets), { placeholder: 'body' });
    if ('link' in s && s.link) {
      slide.addText(
        [{ text: 'More: ', options: { bold: true } }, { text: s.link.text, options: { hyperlink: { url: s.link.url } } }],
        { x: 0.5, y: 4.5, w: 9, h: 0.6 },
      );
    }
    if (s.notes) slide.addNotes(s.notes);
  }
  const { table, picture, chart } = SAMPLE_DECK.extras;
  const tableSlide = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
  tableSlide.addText(table.title, { placeholder: 'title' });
  tableSlide.addTable(
    [
      ...table.rows.map((r, i) => r.map((text) => ({ text, options: { bold: i === 0 } }))),
      [{ text: table.merged, options: { colspan: 3 } }],
    ],
    { x: 0.5, y: 1.5, w: 9 },
  );
  const pictureSlide = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
  pictureSlide.addText(picture.title, { placeholder: 'title' });
  pictureSlide.addImage({ data: `image/png;base64,${PNG_BASE64}`, x: 1, y: 1.5, w: 2, h: 2, altText: picture.alt, hyperlink: { url: picture.link } });
  const chartSlide = pres.addSlide({ masterName: 'TITLE_AND_CONTENT' });
  chartSlide.addText(chart.title, { placeholder: 'title' });
  chartSlide.addChart(pres.ChartType.bar, [{ name: chart.name, labels: chart.categories, values: chart.values }], {
    x: 1, y: 1.5, w: 8, h: 3.5, showTitle: true, title: chart.title,
  });
  return (await pres.write({ outputType: 'nodebuffer' })) as Buffer;
}

/** A deck with a look of its own: a branded master (background, bar, logo, footer text), shapes, colours, a table. */
async function lookDeck(): Promise<Buffer> {
  const d = LOOK_DECK;
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_16x9';
  pres.theme = { headFontFace: 'Georgia', bodyFontFace: 'Arial' };
  pres.defineSlideMaster({
    title: 'BRANDED',
    background: { color: 'F4F1EA' },
    objects: [
      { rect: { x: 0, y: 0, w: '100%', h: 0.25, fill: { color: '2E6B3F' } } },
      { image: { x: 9.1, y: 0.35, w: 0.6, h: 0.6, data: `image/png;base64,${LOGO_PNG}` } },
      { text: { text: d.club, options: { x: 0.5, y: 5.2, w: 4, h: 0.3, fontSize: 10, color: '6B6B6B' } } },
      { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.4, w: 8.4, h: 0.9, fontFace: 'Georgia', fontSize: 32, color: '2E6B3F', bold: true }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.5, y: 1.5, w: 5.5, h: 3.5, fontSize: 20, color: '333333' }, text: '' } },
    ],
  });
  const first = pres.addSlide({ masterName: 'BRANDED' });
  first.addText(d.title, { placeholder: 'title' });
  first.addText(d.subtitle, { x: 0.5, y: 1.6, w: 6, h: 0.6, fontSize: 22, italic: true, color: 'A0522D' });
  first.addShape(pres.ShapeType.ellipse, { x: 7, y: 2, w: 2, h: 2, fill: { color: 'F2C14E' }, line: { color: 'A0522D', width: 2 } });
  first.addShape(pres.ShapeType.line, { x: 0.5, y: 2.4, w: 6, h: 0, line: { color: '2E6B3F', width: 3, endArrowType: 'triangle' } });

  const beds = pres.addSlide({ masterName: 'BRANDED' });
  beds.addText(d.beds.title, { placeholder: 'title' });
  beds.addText(
    d.beds.bullets.map((b, i) => (i === 0
      ? [{ text: 'Tomatoes along the ', options: { bullet: true } }, { text: d.beds.highlight, options: { color: 'C0392B', bold: true, breakLine: true } }]
      : [{ text: b, options: { bullet: true, breakLine: true } }])).flat(),
    { placeholder: 'body' },
  );
  beds.addText(d.callout, { shape: pres.ShapeType.roundRect, x: 6.4, y: 1.6, w: 3, h: 1, fill: { color: '2E6B3F' }, color: 'FFFFFF', fontSize: 20, bold: true, align: 'center', valign: 'middle', rectRadius: 0.2 });
  beds.addText(d.arrow, { shape: pres.ShapeType.rightArrow, x: 6.4, y: 3, w: 3, h: 1, fill: { color: 'F2C14E' }, color: '333333', fontSize: 16, align: 'center', valign: 'middle', rotate: 10 });

  const table = pres.addSlide({ masterName: 'BRANDED' });
  table.addText(d.table.title, { placeholder: 'title' });
  table.addTable(
    d.table.rows.map((r, i) => r.map((text) => ({ text, options: i === 0 ? { bold: true, color: 'FFFFFF', fill: { color: '2E6B3F' } } : { fill: { color: i % 2 ? 'FFFFFF' : 'E8F0E3' } } }))),
    { x: 0.5, y: 1.5, w: 6, fontSize: 16 },
  );
  table.background = { color: 'FFFFFF' };

  const long = pres.addSlide({ masterName: 'BRANDED' });
  long.addText(d.long.title, { placeholder: 'title' });
  long.addText(d.long.text, { x: 0.5, y: 1.5, w: 4, h: 1, fontSize: 18 });
  return (await pres.write({ outputType: 'nodebuffer' })) as Buffer;
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const files: Record<string, string | Buffer> = {
    'sample.html': html(),
    'sample.docx': await docx(),
    'sample.pptx': await pptx(),
    'look.pptx': await lookDeck(),
    'template.pptx': await templateDeck(),
    'media.pptx': await mediaDeck(),
    'sample.json': json(),
    'update-original.pptx': await updateDeck(UPDATE_DECK_ORIGINAL),
    'update-updated.pptx': await updateDeck(UPDATE_DECK_UPDATED),
    'update-page.html': updatePageHtml(),
    // Deliberately broken: trailing comma and an unclosed string.
    'sample-invalid.json': '{ "title": "Broken, "articles": [1, 2,] \n',
  };
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(outDir, name), data);
    console.log(`wrote tests/fixtures/${name}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
