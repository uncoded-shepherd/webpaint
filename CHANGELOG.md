# Changes

## 0.1.5

- A document can have many pages. A PDF opens with all its pages in a list beside the picture, each drawn small; click one, or press Page Up and Page Down, to go to it. Each page keeps its own Undo, so going to another page and back loses nothing. The new Pages menu adds a blank page (as large as this one, Letter or A4), duplicates, rotates, moves (or drag a page in the list) and deletes pages, and adds the pages of another PDF or a picture; Undo takes each of these back. Saving as PDF writes every page, and pages not drawn on stay exactly as they were. A picture saved as PNG, JPEG or another kind is the page shown only, which the Save dialog says. A new picture can have pages too, and saves as one PDF. Help lists the new keys.
- Projects of more than one page are saved as format version 3, with every page and the PDFs they came from. A project of one picture is written as before, so older versions still open it.
- A large PDF takes little memory: a page is drawn when it is first shown, and pages not drawn on are let go again once they are a few pages back.
- A project of pages opens again at the page that was shown when it was saved. A project saved before this opens at its first page.
- For a PDF of many pages the Save dialog says that Page and Scale apply to the page shown, and that the other pages keep their own size.
- Help has a new entry, Working with pages.
- Not done yet: saving every page as a picture file of its own, and a size for each page in Export size (it shows the size of the whole file).

## 0.1.4

- The canvas can be sized by dragging: three small squares beside the picture, on the right edge, the bottom edge and the corner. Shift on the corner keeps the shape, Escape lets go, and each change is one undo step. By the keyboard they come after the canvas, and the arrows change the size. View > Canvas handles turns them off.
- Saving a PDF shows how large the file will be, and how to make it smaller: pictures as JPEG at four steps, a lower resolution, gray, or black and white. Each choice shows the real size of the file, and "Fit under a size" finds one that is under 1, 2, 5 or 10 MB, or a size typed in. A preview shows part of the page as it will look. Help has a new entry, Make a PDF smaller.
- Saving as JPEG or WebP shows the real size of the file at the quality chosen.

## 0.1.3

- A PDF page made of many small shapes opens quickly in Chrome and other Chromium browsers, in well under a second instead of up to 20 seconds.
- Pages with very large pictures open on phones: a large picture is now read at the size it is drawn at, so it takes far less memory.
- Some pages that were wrongly refused as too slow to draw now open.
- A very large picture is a little softer when the page is zoomed in past its own size.
