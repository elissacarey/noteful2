# Noteful2

A handwritten notes app for iPad and Apple Pencil that runs in the browser, works offline, and backs up to a private GitHub repository as both editable data and readable PDFs.

## Set up

1. Open the GitHub Pages site in Safari on the iPad. Tap **Share**, then **Add to Home Screen**, and use it from there.
2. Create a **private** repository named `noteful-data`.
3. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) limited to that repository, with **Contents: Read and write**.
4. In the app, open **Settings and backup** and paste the token.

The token is stored on the device. Other GitHub Pages sites under the same account share the same web origin and could technically read it.

## Backup layout

```
Biology/Cells/Lecture 1.pdf   readable copy of each note, in your folders
_Trash/                       PDFs of notes in the trash
.noteful/                     editable ink, text, audio and original files
```

- Edits save on the device at once and sync shortly after you pause, at most every 25 seconds.
- A note's PDF updates when you close it, and about every 10 minutes while it stays open.
- Each sync is a normal commit. The branch is never force-pushed, so older versions stay in the history.
- To recover on a new device, connect it to the same repository. Without the app, download the repository as a ZIP and open the PDFs.

## Moving from Noteful

In Noteful, export your notes as an archive. In this app, open a folder (or stay at the top level), tap **Import** and choose the `.zip`, or a single `.noteful` file. Folders, page order, layers, bookmarks, outlines, recordings and typed text carry over, and ink stays editable. Importing the same archive again adds nothing twice. The first backup of a large library can take several hours, because GitHub limits how quickly files can be added: leave the app open, and it carries on where it stopped.

## Pencil and fingers

Only Apple Pencil (or a mouse) writes, erases and selects. The pen draws an even line however hard you press; the pencil and highlighter follow your pressure. One finger moves the page and two fingers zoom. Tap with two fingers to undo, three to redo.

Very light Pencil contact leaves no ink, so brushing the page between letters does not add stray marks. To change how hard you need to press, open a note's **More** menu and choose **Pencil touch**.

## Arrange folders

Press a folder for a moment, then drag it, in the sidebar or under **My notes**. Drop it between two folders to reorder, or onto a folder to put it inside. To take it out again, drop it on **My notes**. The folder's menu has **Move up**, **Move down** and **Move** as well. Folders you have not arranged are listed by name.

## Paste from another app or your computer

Inside a note, press and hold a finger where you want it until a ring closes around it, then lift your finger. For something copied in another app, iPadOS shows its own small **Paste** bubble: tap it. Text copied in this app pastes at once. You can also choose **Paste** from the **More** menu. If the iPad does not share what you copied, a box opens: tap it, tap **Paste**, and it goes onto the page. Text becomes a text box you can edit, and a picture can be moved and resized. Text too long for the space starts where you held and carries on over new pages straight after. iPadOS may ask once more before it shares what you copied. To paste something copied on a Mac, both devices need the same Apple Account, with Bluetooth, Wi-Fi and Handoff on.

## Add pages and sections

To add a page above the one you are on, open the **More** menu and choose **Add page above this one**, or use a page's **…** menu in the **Pages** list.

## Add a PDF to a note

Inside a note, tap the PDF button in the toolbar and choose one or more PDFs, for example from Downloads in the Files app. Their pages go after the page you are on, and you can write on them. You can also drag a PDF from the Files app onto the note. To make a new note from a PDF, use **Import** in the library.

**Add page** gives a sheet that is lined from top to bottom. In a grid, dotted or Cornell note, it keeps that paper.

Inside a note, open the **More** menu and choose **Start new section**. A lined page with a clear space at the top for a heading is added after the page you are on, whatever paper the note uses. **New section** under the last page adds one at the end.

## Delete a page

Inside a note, tap the trash button at the top to delete the page you are on, or the one under any page in the **Pages** list. Tap **Undo** in the message that appears to bring it back.

## Edit and arrange text and pictures

Tap typed or pasted text with your finger to select it. Drag it from anywhere to move it, and drag the dot at its corner to make it wider or narrower. The bar has **Edit**, **A−** and **A+** for the size, bold, italic, bullets, indent less and more, **Cut**, **Copy** and **Delete** for the whole box. Tap the text again to change the words. While editing, select part of the text and use **Cut**, **Copy** or **Separate** (which lifts that part into its own box, ready to drag). After **Cut** or **Copy**, tap where you want it, on any page or in another note. It works the same for pictures. **Paste** in the toolbar puts down another copy. Return carries a bulleted list on, and Return on an empty bullet ends it. Tap a picture or screenshot with your finger to select it: drag it to move it, and drag the dot at its corner to resize it. Pasted text is size 10 with normal line spacing. **Spacing** in the text bar offers tight, normal, wide, double, or one line of text to each ruled line, and a gap between paragraphs; the last line spacing chosen is used for the next paste. To move text or a picture to another page, drag it onto that page: near the top or bottom of the screen the note scrolls along with it.

## Scribble to delete

With the pen or pencil, scribble back and forth over writing (at least four strokes, in any direction; six for a single letter), then rest the tip for a moment (0.15 seconds) before lifting. The writing under the scribble disappears. Undo brings it back. The highlighter never deletes.

## Handwriting search

Optional, and turned on per device in **Settings and backup**. A handwriting model (about 79 MB, downloaded once) reads each line on the device itself. The recognised words are saved with the note, so they sync to your private repository and other devices can search them too. It works best with English and will misread some words, so search tolerates small mistakes.

## Development

Plain JavaScript modules with no build step: serve the folder with any static server. Change `VERSION` in `sw.js` with each release. `tests/fake-github.js` simulates GitHub for local sync testing.

PDF support uses [pdf.js](https://github.com/mozilla/pdf.js) 4.10.38 and [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1, stored in `vendor/` with their licenses. Handwriting uses [TrOCR small](https://huggingface.co/Xenova/trocr-small-handwritten) and [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1, in `vendor/ocr/`.
