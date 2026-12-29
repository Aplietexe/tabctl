---
name: tabctl
description: Use when driving Chrome with tabctl’s browser tool, especially for multi-step forms, large lists, multiple tabs, PDFs and remote files.
---

# Work in the background

- Start with `const p = await open(url)`. Continue by passing its ID as `tab`. For another tab, use `const other = await tab(id)`. Focus fields directly. `bringToFront()` leaves the tab in the background.
- Parallelize independent reads across a few tabs. Keep actions sequential in each tab. Record the IDs you opened and close only those.
- For visual-only tasks, automatic text can reveal answers. In a fresh tab, run `secret(page)` before navigation and return only permitted evidence. This also hides page diagnostics.

## Act, wait, check

- Group related actions and checks. Wait for the expected receipt, total or error. Fixed sleeps and network idle can miss late updates.
- Read changes and warnings before requesting another view. `look(page, {find: 'total|error'})` matches either literal. For a pattern use `{find: /total.*due/i}`. Continue with `{from: 'e80'}` or a line number. Refresh references after frame navigation.
- `<main>` in a view means `page.getByRole('main')`. For UI-only tasks, extract rendered rows and labels. Whole-page HTML can include application source.
- If a submit control is hidden, try Enter in the field only when ready to submit. Register a handler before the click. Match the authorized confirmation exactly.

```js
page.once('dialog', d =>
  d.type() === 'confirm' && d.message() === expected ? d.accept() : d.dismiss()
)
await page.getByRole('button', {name: 'Submit', exact: true}).click()
```

If the outcome is unclear, check saved state or receipt history before retrying.

## Long tasks and files

- Scroll with overlap. Preserve order, deduplicate by stable ID and wait for new rows or an end marker. Check for gaps against the displayed count.
- Keep loops outside `page.evaluate()`. Save plain data in `store` and `log` progress. Collect with `job`. After `stop`, page code may continue. Check for ongoing changes before reusing the page.
- Define `store.read = p => p.getByRole('main').innerText()` once. In later calls on the tab, use `return await store.read(page)`. Recreate functions after program updates.
- Use the site's own links for browser downloads. `page.request` runs through Node and can get a different response. Check for a viewer tab after a download timeout. For PDFs, try the file from `look` first. Select the page number with Home then Shift+End or a triple click. Verify the page. Ctrl+A can tint the viewer gray. In your own PDF tab with no selection to preserve, run `await page.evaluate(() => window.getSelection()?.removeAllRanges())` and recapture.
- For an inline image, use `return await page.screenshot()`. Set the viewport and capture in one script. Check `innerWidth` and `innerHeight` before reusing coordinates. Unchanged text can hide a different image.
- For large results use `await fs.promises.writeFile(path, data)` on Chrome's machine, then `return {file: await give(path)}`. Read the returned path or saved answer with your file tool if the shell cannot see it. Verify deliverable links locally.
