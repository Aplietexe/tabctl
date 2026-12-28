---
name: tabctl
description: Use when driving Chrome with tabctl’s browser tool, especially for multi-step forms, large lists, multiple tabs, PDFs and remote files.
---

# Work in the background

- Start with `const p = await open(url)`. Continue by passing its ID as `tab`. For another tab, use `const other = await tab(id)`. Focus fields directly. `bringToFront()` does nothing.
- Parallelize independent reads across a few tabs. Keep actions sequential within each tab. Close tabs you opened when finished.

## Act, wait, check

- Group related actions and checks in one script. Wait for the new receipt, settled total or error. Fixed sleeps and network idle can miss late updates.
- Read the reply's changes and warnings before requesting another view. Narrow searches with `look(page, {find: 'total|error'})`. For UI-only tasks, extract rendered rows and labels. Whole-page HTML can include application source.
- `look` shows roles. For `<main>`, try `page.getByRole('main')`. Reuse helpers across calls on the same tab by passing the current page, e.g. `store.read = p => p.getByRole('main').innerText()`, then `return await store.read(page)`.
- If the submit button is hidden, try Enter in the text field only when ready to submit. Register a handler **before** clicking to accept only the authorized confirmation.

```js
page.once('dialog', d =>
  d.type() === 'confirm' && d.message() === 'Confirm W01?' ? d.accept() : d.dismiss()
)
await page.getByRole('button', {name: 'Send evaluation', exact: true}).click()
```

If the outcome is unclear, check saved state or receipt history before retrying.

## Long tasks and files

- Scroll lists with overlap. Preserve order, deduplicate by stable ID and wait for more rows or an explicit end marker. Check for gaps against the displayed count.
- Keep loops in the outer script. Use short `page.evaluate()` calls, checkpoint in `store` and `log` progress. Collect a slow job with `job`. After `stop`, code already running inside the page can continue. Check for ongoing changes before reusing it.
- For PDFs, try the file from `look` first. In Chrome's page-number field, use Home then Shift+End or triple-click. Ctrl+A can tint the whole viewer gray. In your own PDF tab, if there's no selection to preserve, run `await page.evaluate(() => window.getSelection()?.removeAllRanges())` and retake the screenshot. Verify the page number and colors.
- Set the viewport and capture in the same script. An unchanged text view can hide a different image.
- `fs` runs on Chrome’s machine. Use `await fs.promises.writeFile(path, data)`, then `return await give(path)` to bring the file back. Check the returned path before repeating a download. Build reports locally when possible.
