// A slide template like the ones PowerPoint makes (fixture `template.pptx`, PowerPoint L6): a master with title and
// body placeholders, a coloured background and a bar, and typed layouts (Title Slide, Title and Content, Section
// Header, Two Content, Picture with Caption, Title Only). pptxgenjs writes the package (theme, notes master, one
// example slide that a new deck leaves out); its master and layouts are then replaced with these.
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { TEMPLATE_DECK } from '../src/samples';

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const IN = 914400;
const box = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${Math.round(x * IN)}" y="${Math.round(y * IN)}"/><a:ext cx="${Math.round(w * IN)}" cy="${Math.round(h * IN)}"/></a:xfrm>`;
let shapeId = 2;
const ph = (name: string, type: string | undefined, idx: string | undefined, xfrm: string, body = '<a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p>', pic = false) =>
  pic
    ? `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId++}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="pic"${idx ? ` idx="${idx}"` : ''}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`
    : `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId++}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${type ? ` type="${type}"` : ''}${idx ? ` idx="${idx}"` : ''}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;
const tree = (shapes: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree>`;
const bar = (y: number, h: number) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId++}" name="Bar"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${box(0, y, 13.333, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
const centred = '<a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr/></a:lvl1pPr></a:lstStyle><a:p><a:endParaRPr lang="en-US"/></a:p>';

const LAYOUTS: { name: string; type: string; shapes: () => string }[] = [
  { name: 'Title Slide', type: 'title', shapes: () => bar(4.6, 0.12) + ph('Title 1', 'ctrTitle', undefined, box(1, 1.6, 11.333, 2.2), centred.replace('<a:bodyPr anchor="ctr"/>', '<a:bodyPr anchor="b"/>')) + ph('Subtitle 2', 'subTitle', '1', box(1.5, 4.9, 10.333, 1.2), centred.replace('anchor="ctr"', 'anchor="t"')) },
  { name: 'Title and Content', type: 'obj', shapes: () => ph('Title 1', 'title', undefined, box(0.6, 0.4, 12.1, 1.1)) + ph('Content Placeholder 2', undefined, '1', box(0.6, 1.8, 12.1, 4.9)) },
  { name: 'Section Header', type: 'secHead', shapes: () => bar(3.9, 0.08) + ph('Title 1', 'title', undefined, box(0.9, 1.7, 11.5, 2.1), '<a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p>') + ph('Text Placeholder 2', 'body', '1', box(0.9, 4.1, 11.5, 1.4)) },
  { name: 'Two Content', type: 'twoObj', shapes: () => ph('Title 1', 'title', undefined, box(0.6, 0.4, 12.1, 1.1)) + ph('Content Placeholder 2', undefined, '1', box(0.6, 1.8, 5.9, 4.9)) + ph('Content Placeholder 3', undefined, '2', box(6.8, 1.8, 5.9, 4.9)) },
  { name: 'Picture with Caption', type: 'picTx', shapes: () => ph('Title 1', 'title', undefined, box(0.6, 0.5, 4.4, 1.6), '<a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p>') + ph('Picture Placeholder 2', undefined, '1', box(5.5, 0.5, 7.2, 6.2), undefined, true) + ph('Text Placeholder 3', 'body', '2', box(0.6, 2.3, 4.4, 4.4)) },
  { name: 'Title Only', type: 'titleOnly', shapes: () => ph('Title 1', 'title', undefined, box(0.6, 0.4, 12.1, 1.1)) },
];

export async function templateDeck(): Promise<Buffer> {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.theme = { headFontFace: 'Georgia', bodyFontFace: 'Arial' };
  const example = pres.addSlide();
  example.addText(TEMPLATE_DECK.exampleSlide, { x: 1, y: 1, w: 8, h: 1 });
  example.addNotes('Notes of the example slide');
  const zip = await JSZip.loadAsync((await pres.write({ outputType: 'nodebuffer' })) as Buffer);

  // The theme's accent 1 and fonts.
  const theme = await zip.file('ppt/theme/theme1.xml')!.async('string');
  zip.file('ppt/theme/theme1.xml', theme.replace(/<a:accent1>[\s\S]*?<\/a:accent1>/, `<a:accent1><a:srgbClr val="${TEMPLATE_DECK.accent}"/></a:accent1>`));

  // The master: background, a bar at the bottom, title and body placeholders.
  shapeId = 2;
  const masterPart = 'ppt/slideMasters/slideMaster1.xml';
  let master = await zip.file(masterPart)!.async('string');
  master = master.replace(/<p:cSld[^>]*>[\s\S]*?<\/p:cSld>/, `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${TEMPLATE_DECK.background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${tree(bar(7.3, 0.2) + ph('Title Placeholder 1', 'title', undefined, box(0.6, 0.4, 12.1, 1.1)) + ph('Text Placeholder 2', 'body', '1', box(0.6, 1.8, 12.1, 4.9)))}</p:cSld>`);
  // Layouts: as many as LAYOUTS, the old ones replaced.
  const ids = LAYOUTS.map((_, i) => 2147483649 + i);
  master = master.replace(/<p:sldLayoutIdLst>[\s\S]*?<\/p:sldLayoutIdLst>/, `<p:sldLayoutIdLst>${LAYOUTS.map((_, i) => `<p:sldLayoutId id="${ids[i]}" r:id="rIdL${i + 1}"/>`).join('')}</p:sldLayoutIdLst>`);
  zip.file(masterPart, master);
  let masterRels = await zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels')!.async('string');
  masterRels = masterRels.replace(/<Relationship [^>]*slideLayout"[^>]*\/>/g, '').replace(/<Relationship [^>]*\/slideLayout[^>]*\/>/g, '');
  masterRels = masterRels.replace('</Relationships>', `${LAYOUTS.map((_, i) => `<Relationship Id="rIdL${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${i + 1}.xml"/>`).join('')}</Relationships>`);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', masterRels);
  let types = await zip.file('[Content_Types].xml')!.async('string');
  types = types.replace(/<Override PartName="\/ppt\/slideLayouts\/[^>]*\/>/g, '');
  for (const name of Object.keys(zip.files)) if (name.startsWith('ppt/slideLayouts/')) zip.remove(name);
  LAYOUTS.forEach((layout, i) => {
    shapeId = 2;
    zip.file(`ppt/slideLayouts/slideLayout${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldLayout ${NS} type="${layout.type}" preserve="1"><p:cSld name="${layout.name}">${tree(layout.shapes())}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    zip.file(`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
    types = types.replace('</Types>', `<Override PartName="/ppt/slideLayouts/slideLayout${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/></Types>`);
  });
  zip.file('[Content_Types].xml', types);
  // The example slide uses Title and Content.
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(n))) {
    const rels = await zip.file(name)!.async('string');
    zip.file(name, rels.replace(/slideLayouts\/slideLayout\d+\.xml/, 'slideLayouts/slideLayout2.xml'));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
