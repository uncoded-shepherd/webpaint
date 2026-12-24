# webpaint

A small paint and screenshot-markup program that runs in the browser. Open a
picture, draw or write on it, crop it, and download the result.

Your pictures stay on your computer. The app never uploads anything: there is no
account, no tracking and no server that could take a file.

## What it can do

- **Draw:** pencil and brush with round, square and calligraphy tips, a spray
  can, highlighter, eraser, fill, 15 shapes, step badges, and text that stays
  editable.
- **Fix up a picture:** clone and soften, pixelate, spotlight, crop, trim,
  resize, rotate, flip, remove a plain background.
- **Select:** box, ellipse, lasso, or everything of one color. Move it, resize
  it, copy and paste it.
- **Sign:** draw a signature or take one from a photo, and place it on a page.
- **Pages:** a PDF opens with every page in a list. Add, duplicate, move, rotate
  and delete pages, or add the pages of another PDF or a picture. Each page keeps
  its own Undo, and saving as PDF or as a project writes every page. Turn the
  page with the large buttons at the sides, Page Up and Page Down, Alt and the
  arrows, or the list behind "Page 2 of 5". An All pages view is a trial, off.
- **Open:** PNG, JPEG, GIF, WebP, AVIF, BMP, TIFF, ICO, PDF, and HEIC in Safari.
- **Save** as PNG, JPEG, PDF, GIF, AVIF, TIFF, BMP, ICO, WebP where the browser
  can write it, or as a webpaint project, which keeps text editable.
- **Work offline** after the first visit, over HTTPS or on `localhost`. It can
  be installed as an app.

It runs in current Chrome, Edge, Firefox and Safari. A phone works too, but the
app is made for a mouse or a pen.

Pixelate is a mosaic and not secure redaction. To hide a secret, draw a filled
rectangle over it.

## What it never does

- It sends nothing anywhere. It loads its own files, and its security policy
  makes the browser refuse every other address.
- It writes no files on its own. Every save is a normal download.
- The server holds only the app's own files, answers only GET and HEAD, and can
  store nothing.

The browser itself does keep two things: a copy of unsaved work for seven days,
in case the page closes by accident, and the signatures you ask it to keep. Help,
then "Remove what is kept on this computer…", deletes them.

## Run it with Docker

```bash
git clone https://github.com/uncoded-shepherd/webpaint
cd webpaint
docker compose up --build
```

Then open <http://localhost:8080>. Others on your network can open it too;
`APP_BIND=127.0.0.1 docker compose up --build` keeps it to this machine.

Without Compose:

```bash
docker build -t webpaint .
docker run --rm --read-only --cap-drop=ALL -p 127.0.0.1:8080:8080 webpaint
```

To put it on the internet, read [deploy/README.md](deploy/README.md) first. It
needs HTTPS, a host name of its own, and a proxy that limits each visitor. The
same build also runs on Cloudflare Pages, or S3 with CloudFront.

## Run it from source

You need Node 22.23 or newer. In your copy of this repository:

```bash
corepack enable
pnpm install
pnpm dev
```

Then open <http://localhost:5173>. `pnpm build` writes the finished files to
`apps/web/dist`.

Before a change goes in:

```bash
pnpm lint && pnpm typecheck && pnpm test
pnpm exec playwright install --with-deps   # once
pnpm test:e2e
```

The server is in `server/`, needs Go, and is tested with `go test ./...`.

## Find your way

| Where | What |
|---|---|
| `packages/engine/` | The paint engine: plain TypeScript, no browser needed |
| `packages/codecs/` | Reading and writing picture files, PDF and `.webpaint` |
| `apps/web/` | The app itself |
| `server/`, `deploy/` | The static file server, and everything about hosting |
| `docs/` | [SPEC](docs/SPEC.md), [ARCHITECTURE](docs/ARCHITECTURE.md), [DECISIONS](docs/DECISIONS.md), [TESTING](docs/TESTING.md), and [PARITY](docs/PARITY.md): what works, and the test that proves it |
| `AGENTS.md` | The rules every change has to keep |

## License

MIT, see [LICENSE](LICENSE).

The paint engine is a port of the one in
[ItsPaint](https://github.com/joshlin2201/itspaint), Copyright (c) 2026 Josh Lin,
MIT, and the tests follow its tests. This is a separate project, not made or
endorsed by its author. That notice, and those of everything else that ships,
are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
