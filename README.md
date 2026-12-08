# Node CMS

A visual, node-based CMS that runs entirely in the browser:
**Document Source → Selector → Snippet → Output.**

- **Document Source** loads a `.html`, `.docx` or `.json` file (JSON fields are picked with JSONPath and read as
  text, HTML or Markdown).
- **Selector** picks parts of it: CSS selector, text pattern, the section under a heading, a JSON field, or text
  you select by hand in the preview. Hand-made selections follow the text when the file changes.
- **Snippet** wraps, adds to, replaces or adds attributes to the selection, using versioned snippets from a
  library (Handlebars templates with parameters, CSS and JavaScript).
- **Output** previews the result and exports it as an HTML page, or writes the changed fields back into the JSON file.
- **Update from new version** keeps a page made by hand from a document up to date: give it the page, the original
  document (e.g. a `.pptx`) and its new version, and it finds what changed between the two versions in the page and
  changes only those words there. The page’s own markup, scripts and extra text stay. New text and new slides go in
  as copies of the page’s own elements next to their neighbours (**Move** / **Pick a place** to put them elsewhere by
  clicking in the preview). What it cannot do safely (text it cannot find, text the page words differently) is listed
  as a problem, with **Skip** / **Apply anyway**; its preview’s **Changes** view shows what changed and **Recognised**
  which parts of the page it matched. In the Simple view the changes are listed under Additions, and **Make this the
  new baseline** keeps the result as the page for the next version. Try it with **Update a page**.

The project is saved in the browser, can be saved and opened as a project file, and has undo and redo.

**Simple view.** Switch **Nodes | Simple** (top left) for the same project without nodes, in three steps:

1. **Documents**: the original documents (Word, PowerPoint, HTML, JSON) and what each is for; replace a file, add
   or remove one.
2. **Additions**: the pictures, videos, text and other elements added to them, where they go ("Before the section
   “Rainfall”") and on which pages; edit, reorder or remove them, or add one by clicking in the page.
3. **Pages**: preview each page, see its problems, download it or all of them as a zip, and add a page.

Everything changed there is in the nodes too. **Open in new window** shows the Simple view next to the node editor.
An empty project offers **Start from**: one document → pages, or text into a developer’s page code, or a page made by hand updated from a new version of its document.

**Assistant.** **✦ Assistant** (bottom of the canvas) lets a language model on your own computer (Ollama, LM Studio,
llama.cpp, any OpenAI-compatible server) build the flow from a request. It is told what your files hold: their
headings, slides, classes, tables, picture names and alt text, and their text, shortened to the model’s **Context
size** (**Show what the assistant sees**). Names in your request that the project does not have are pointed out
(“did you mean …?”). Every plan is run on your documents before it is offered: a plan whose selectors find nothing,
whose nodes fail, or that breaks something that worked goes back to the model with the reasons, and if it still does
not work it is shown as **Not recommended** and cannot be applied. Plans that only need you to pick a point or upload
a file say so. Before sending anything to a server that is not on this computer, it asks.

Try it: https://jony00ff00.github.io/CMS-test/ (click **HTML example**, **Two documents** or **Two outputs**).

## Development

```bash
npm install
npm run dev        # dev server
npm test           # unit tests (Vitest)
npm run e2e        # browser tests (Playwright)
npm run build      # type check + production build
```

See `CLAUDE.md` for how the code is organised.
