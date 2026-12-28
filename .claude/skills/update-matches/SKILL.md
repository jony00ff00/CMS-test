---
name: update-matches
description: Place the changes an "Update from new version" node could not place. Use when the user asks Claude to match, place or find changed text for an update node, a project file (.node-cms.json), or a page made by hand from a deck or document that has a new version (page + original + new version files).
---

# Place an update's leftover changes

The app's "Update from new version" node finds each changed piece of the original document in the hand-made page and
makes the same change there. Some it cannot place: the page words them differently, or a script draws them. You place
those: you read a request, write an answer, and the script checks it and applies it. You only pair changes with places;
the script makes every edit itself.

## 1. Make the request

With a project file (saved from the app with "Save project file…"):

```bash
npm run matches -- prepare path/to/project.node-cms.json
```

Add `--node <id>` when the project has more than one update node. With the three files and no project:

```bash
npm run matches -- prepare --page page.html --original old.pptx --updated new.pptx --slides 1
```

`--slides` limits the decks to the slides the page covers (the same as "Which slides" in the app). Both forms write
`<name>.matches-request.json` next to the input, or nothing when every change was placed.

## 2. Write the answer

Read the whole request. Its `instructions` field is the task; follow it. In short, for each entry in `changes`:

- Find the block in `page.blocks` (`b1`, `b2`, …) or the string in `page.code` (`c1`, …) that holds the same content
  as `old`, even in other words. Use `before` / `after` (the original's neighbouring text and where it was found) and
  `guess` to narrow it down. Slides help: a change on slide 2 is near the other slide 2 text.
- Give `text` when the change is only part of a block: that part, copied exactly from the block.
- For a `changed` change, give `new_text`: the page's own wording with only the change made (the page says
  "Meet at 9 am", old "at 9:00", new "at 9:30" → "Meet at 9:30 am"). Keep its capitals, punctuation and units.
- Leave a change out if you are not fairly sure (below 0.5). Never use one place for two changes.

Write the answer as JSON next to the request, named `<name>.matches.json`:

```json
{
  "format": "node-cms-update-matches",
  "version": 1,
  "request": "<the request's id>",
  "matches": [
    { "change": "<change id>", "target": "b12", "text": "the exact part", "new_text": "what it says now", "reason": "One sentence", "confidence": 0.8 }
  ]
}
```

## 3. Apply it

```bash
npm run matches -- apply path/to/project.node-cms.json path/to/project.matches.json
```

This adds a Selector "Replace: …" per text place under the update node (into its Picked text input), stores the
script strings as pins, and saves the project in place (`--out` writes elsewhere). It prints any pairs it left out and
why, and the node's report after the change. Pairs under 0.5 are left out (`--min 0.7` to be stricter).

With the three files, pass the same `--page`, `--original`, `--updated` (and `--slides`) and the answer. It writes
`<page>.updated.html`, or the file given with `--out`.

Then tell the user what you placed and why, and what is still a problem in the report. With a project, tell them to
open it in the app ("Open project…"). There they can see each place in the preview, change it or remove it.
