// The media deck (fixture `media.pptx`, PowerPoint L7): pptxgenjs writes a video, a sound, a line chart and a pie
// chart; SmartArt (its data model and the drawing PowerPoint saves with it) is added to a fifth slide with JSZip.
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { MEDIA_DECK } from '../src/samples';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DGM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const IN = 914400;

export async function mediaDeck(): Promise<Buffer> {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  const video = pres.addSlide();
  video.addText(MEDIA_DECK.videoTitle, { x: 0.5, y: 0.3, w: 12, h: 0.9, fontSize: 32 });
  video.addMedia({ type: 'video', data: `video/mp4;base64,${MEDIA_DECK.mp4}`, x: 1, y: 1.5, w: 8, h: 4.5 });
  const audio = pres.addSlide();
  audio.addText(MEDIA_DECK.audioTitle, { x: 0.5, y: 0.3, w: 12, h: 0.9, fontSize: 32 });
  audio.addMedia({ type: 'audio', data: `audio/wav;base64,${MEDIA_DECK.wav}`, x: 1, y: 1.5, w: 1, h: 1 });
  const line = pres.addSlide();
  line.addChart(pres.ChartType.line, [
    { name: '2025', labels: ['Jan', 'Feb', 'Mar', 'Apr'], values: [12, 18, 25, 31] },
    { name: '2026', labels: ['Jan', 'Feb', 'Mar', 'Apr'], values: [15, 22, 30, 41] },
  ], { x: 0.5, y: 0.5, w: 12, h: 6.3, showTitle: true, title: MEDIA_DECK.lineTitle, showLegend: true, chartColors: ['1F77B4', 'FF7F0E'] });
  const pie = pres.addSlide();
  pie.addChart(pres.ChartType.pie, [{ name: 'Harvest', labels: ['Kept', 'Given away', 'Sold'], values: [50, 30, 20] }], { x: 2, y: 0.5, w: 9, h: 6.3, showTitle: true, title: MEDIA_DECK.pieTitle, showLegend: true });
  const art = pres.addSlide();
  art.addText(MEDIA_DECK.smartArtTitle, { x: 0.5, y: 0.3, w: 12, h: 0.9, fontSize: 32 });
  const zip = await JSZip.loadAsync((await pres.write({ outputType: 'nodebuffer' })) as Buffer);

  // SmartArt on slide 5: the data model (the text and how it hangs together) and the saved drawing (three boxes).
  const slidePath = 'ppt/slides/slide5.xml';
  const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="40" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${IN}" y="${1.6 * IN}"/><a:ext cx="${11 * IN}" cy="${4 * IN}"/></p:xfrm><a:graphic><a:graphicData uri="${DGM}"><dgm:relIds xmlns:dgm="${DGM}" r:dm="rIdDm" r:lo="rIdLo" r:qs="rIdQs" r:cs="rIdCs"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const slide = await zip.file(slidePath)!.async('string');
  zip.file(slidePath, slide.replace('</p:spTree>', `${frame}</p:spTree>`));
  const pts = MEDIA_DECK.smartArt.map((t, i) => `<dgm:pt modelId="${i + 1}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>${t}</a:t></a:r></a:p></dgm:t></dgm:pt>`).join('');
  const cxns = MEDIA_DECK.smartArt.map((_, i) => `<dgm:cxn modelId="c${i + 1}" srcId="0" destId="${i + 1}" srcOrd="${i}" destOrd="0"/>`).join('');
  zip.file(
    'ppt/diagrams/data1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="${A}"><dgm:ptLst><dgm:pt modelId="0" type="doc"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:p><a:endParaRPr lang="en-US"/></a:p></dgm:t></dgm:pt>${pts}</dgm:ptLst><dgm:cxnLst>${cxns}</dgm:cxnLst><dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" relId="rIdDr" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>`,
  );
  const w = 3.2 * IN;
  const boxes = MEDIA_DECK.smartArt
    .map(
      (t, i) =>
        `<dsp:sp modelId="{0000000${i}-0000-0000-0000-000000000000}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr><a:xfrm><a:off x="${Math.round(i * 3.9 * IN)}" y="${IN}"/><a:ext cx="${Math.round(w)}" cy="${2 * IN}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${MEDIA_DECK.smartArtColor}"/></a:solidFill><a:ln><a:noFill/></a:ln></dsp:spPr><dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="2400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></dsp:txBody></dsp:sp>`,
    )
    .join('');
  zip.file(
    'ppt/diagrams/drawing1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<dsp:drawing xmlns:dgm="${DGM}" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="${A}"><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>${boxes}</dsp:spTree></dsp:drawing>`,
  );
  zip.file('ppt/diagrams/layout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<dgm:layoutDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="urn:microsoft.com/office/officeart/2005/8/layout/default"><dgm:title val=""/><dgm:desc val=""/><dgm:layoutNode name="diagram"/></dgm:layoutDef>`);
  zip.file('ppt/diagrams/quickStyle1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<dgm:styleDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1"><dgm:title val=""/><dgm:desc val=""/><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d></dgm:styleDef>`);
  zip.file('ppt/diagrams/colors1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<dgm:colorsDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="urn:microsoft.com/office/officeart/2005/8/colors/accent1_2"><dgm:title val=""/><dgm:desc val=""/></dgm:colorsDef>`);
  const relsPath = 'ppt/slides/_rels/slide5.xml.rels';
  const rels = await zip.file(relsPath)!.async('string');
  zip.file(
    relsPath,
    rels.replace(
      '</Relationships>',
      `<Relationship Id="rIdDm" Type="${REL}/diagramData" Target="../diagrams/data1.xml"/><Relationship Id="rIdLo" Type="${REL}/diagramLayout" Target="../diagrams/layout1.xml"/><Relationship Id="rIdQs" Type="${REL}/diagramQuickStyle" Target="../diagrams/quickStyle1.xml"/><Relationship Id="rIdCs" Type="${REL}/diagramColors" Target="../diagrams/colors1.xml"/><Relationship Id="rIdDr" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/></Relationships>`,
    ),
  );
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const ct = (part: string, type: string) => `<Override PartName="/ppt/diagrams/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`;
  zip.file(
    '[Content_Types].xml',
    types.replace(
      '</Types>',
      ct('data1.xml', 'drawingml.diagramData+xml') +
        ct('layout1.xml', 'drawingml.diagramLayout+xml') +
        ct('quickStyle1.xml', 'drawingml.diagramStyle+xml') +
        ct('colors1.xml', 'drawingml.diagramColors+xml') +
        '<Override PartName="/ppt/diagrams/drawing1.xml" ContentType="application/vnd.ms-office.drawingml.diagramDrawing+xml"/></Types>',
    ),
  );
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}
