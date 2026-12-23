// Slides from another deck (PowerPoint L7): a slide part copied into a deck with everything it needs — its layout,
// that layout's master (with all its layouts) and theme, its pictures, media, charts (with their workbooks) and
// SmartArt parts — each copied once per deck, renamed so nothing clashes, with its relationships pointing at the
// copies. The master is added to the deck's master list with fresh ids. The slide's notes page comes along when the
// deck has a notes master (its relationship is pointed at the deck's own).
import { addRel, ContentTypes, freePart, PKG_NS, relativeTarget, relList, root, type Package } from './pptx-package';
import { attr, kid, kids, relsPathOf, type XmlElement } from './pptx-xml';

type XmlDocument = Document;

/** What one source deck has copied so far (source part → part in the deck written). */
export interface CopyState {
  src: Package;
  srcTypes: ContentTypes;
  dst: Package;
  dstTypes: ContentTypes;
  pres: XmlDocument;
  presRels: XmlDocument;
  copied: Map<string, string>;
  taken: Set<string>;
}

const BINARY = /\.(png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|mp4|m4v|mov|webm|wmv|avi|mp3|m4a|wav|wma|ogg|xlsx|xlsm|xls|bin|docx|pptx)$/i;

/** "ppt/charts/chart3.xml" → "ppt/charts/chart#.xml"; "ppt/media/logo.png" → "ppt/media/logo#.png". */
const patternOf = (part: string) => (/\d+(\.[^./]+)$/.test(part) ? part.replace(/\d+(\.[^./]+)$/, '#$1') : part.replace(/(\.[^./]+)$/, '#$1'));

async function copyBytes(state: CopyState, from: string, to: string) {
  const file = state.src.zip.file(from);
  if (!file) return;
  state.dst.zip.file(to, BINARY.test(from) ? await file.async('uint8array') : await file.async('string'));
  state.dstTypes.copyFrom(state.srcTypes, from, to);
}

/**
 * Copy a part and (recursively) what it refers to. `kind` says what it is, for parts with special handling.
 * Returns the part's name in the deck written.
 */
async function copyPart(state: CopyState, from: string, kind: string): Promise<string> {
  const done = state.copied.get(from);
  if (done) return done;
  const to = kind === 'slideMaster' ? freePart(state.dst, 'ppt/slideMasters/slideMaster#.xml', state.taken) : kind === 'slideLayout' ? freePart(state.dst, 'ppt/slideLayouts/slideLayout#.xml', state.taken) : freePart(state.dst, patternOf(from), state.taken);
  state.copied.set(from, to);
  await copyBytes(state, from, to);
  const srcRels = state.src.zip.file(relsPathOf(from)) ? await state.src.rels(from) : undefined;
  if (!srcRels) return to;
  const rels = state.dst.parse(await state.src.zip.file(relsPathOf(from))!.async('string'));
  for (const rel of relList(srcRels, from)) {
    const el = kids(root(rels), 'Relationship').find((r) => attr(r, 'Id') === rel.id);
    if (!el || rel.external) continue;
    if (rel.type === 'notesSlide' || rel.type === 'slide' || rel.type === 'notesMaster' || rel.type === 'handoutMaster') {
      // Handled by the caller (notes), or would point outside what is copied: dropped below or retargeted.
      continue;
    }
    if (!state.src.zip.file(rel.target)) {
      root(rels)!.removeChild(el);
      continue;
    }
    const target = await copyPart(state, rel.target, rel.type);
    el.setAttribute('Target', relativeTarget(to, target));
  }
  if (kind === 'slideMaster') await registerMaster(state, to);
  state.dst.save(relsPathOf(to), rels);
  return to;
}

/** A copied master joins the deck's master list; its layout ids are renumbered so no id is used twice. */
async function registerMaster(state: CopyState, part: string) {
  const pres = root(state.pres)!;
  let list = kid(pres, 'sldMasterIdLst');
  if (!list) {
    list = state.pres.createElementNS(PKG_NS.p, 'p:sldMasterIdLst');
    pres.insertBefore(list, pres.firstChild);
  }
  // Master and layout ids share one range (from 2147483648) across the deck.
  const used: number[] = kids(list, 'sldMasterId').map((m) => Number(attr(m, 'id') ?? 0));
  for (const name of Object.keys(state.dst.zip.files).filter((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(n) && n !== part)) {
    const other = root(await state.dst.read(name));
    for (const l of kids(kid(other, 'sldLayoutIdLst'), 'sldLayoutId')) used.push(Number(attr(l, 'id') ?? 0));
  }
  let next = Math.max(2147483647, ...used) + 1;
  const master = await state.dst.read(part);
  if (master) {
    for (const l of kids(kid(root(master), 'sldLayoutIdLst'), 'sldLayoutId')) l.setAttribute('id', String(++next));
    state.dst.save(part, master);
  }
  const rid = addRel(state.presRels, 'ppt/presentation.xml', 'slideMaster', part);
  const el = state.pres.createElementNS(PKG_NS.p, 'p:sldMasterId');
  el.setAttribute('id', String(++next));
  el.setAttributeNS(PKG_NS.r, 'r:id', rid);
  list.appendChild(el);
}

/** Copy one slide (and its notes page, when both decks can hold one). Returns the new slide part. */
export async function copySlide(state: CopyState, slidePart: string): Promise<{ part: string; notes?: string }> {
  const part = freePart(state.dst, 'ppt/slides/slide#.xml', state.taken);
  state.copied.set(slidePart, part);
  await copyBytes(state, slidePart, part);
  const srcRels = await state.src.rels(slidePart);
  const rels = state.dst.parse(state.src.zip.file(relsPathOf(slidePart)) ? await state.src.zip.file(relsPathOf(slidePart))!.async('string') : `<Relationships xmlns="${PKG_NS.rels}"/>`);
  let notesPart: string | undefined;
  const dstPresRels = relList(state.presRels, 'ppt/presentation.xml');
  const dstNotesMaster = dstPresRels.find((r) => r.type === 'notesMaster')?.target;
  for (const rel of relList(srcRels, slidePart)) {
    const el = kids(root(rels), 'Relationship').find((r) => attr(r, 'Id') === rel.id);
    if (!el || rel.external) continue;
    if (rel.type === 'notesSlide') {
      if (!dstNotesMaster || !state.src.zip.file(rel.target)) {
        root(rels)!.removeChild(el);
        continue;
      }
      notesPart = freePart(state.dst, 'ppt/notesSlides/notesSlide#.xml', state.taken);
      await copyBytes(state, rel.target, notesPart);
      const notesRels = state.dst.parse(`<Relationships xmlns="${PKG_NS.rels}"/>`);
      const srcNotesRels = await state.src.rels(rel.target);
      // A notes page refers to its slide and the notes master (other parts, e.g. pictures in notes, are copied).
      for (const r of relList(srcNotesRels, rel.target)) {
        if (r.type === 'slide') addRelWithId(notesRels, r.id, r.el, relativeTarget(notesPart, part));
        else if (r.type === 'notesMaster') addRelWithId(notesRels, r.id, r.el, relativeTarget(notesPart, dstNotesMaster));
        else if (r.external) addRelWithId(notesRels, r.id, r.el, attr(r.el, 'Target') ?? '');
        else if (state.src.zip.file(r.target)) addRelWithId(notesRels, r.id, r.el, relativeTarget(notesPart, await copyPart(state, r.target, r.type)));
      }
      state.dst.save(relsPathOf(notesPart), notesRels);
      el.setAttribute('Target', relativeTarget(part, notesPart));
      continue;
    }
    if (rel.type === 'slide') {
      // A link to another slide of that deck: it now points at this slide (the other one may not be in the deck).
      el.setAttribute('Target', relativeTarget(part, part));
      continue;
    }
    if (!state.src.zip.file(rel.target)) {
      root(rels)!.removeChild(el);
      continue;
    }
    el.setAttribute('Target', relativeTarget(part, await copyPart(state, rel.target, rel.type)));
  }
  state.dst.save(relsPathOf(part), rels);
  return { part, notes: notesPart };
}

/** A relationship copied with its id and type (and target mode), pointing at `target`. */
function addRelWithId(rels: XmlDocument, id: string, like: XmlElement, target: string) {
  const el = rels.createElementNS(PKG_NS.rels, 'Relationship');
  el.setAttribute('Id', id);
  el.setAttribute('Type', attr(like, 'Type') ?? '');
  el.setAttribute('Target', target);
  if (attr(like, 'TargetMode')) el.setAttribute('TargetMode', attr(like, 'TargetMode')!);
  root(rels)!.appendChild(el);
}
