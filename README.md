# 5etools MCP server

An MCP server (Streamable HTTP) over a self-hosted copy of [5etools](https://5e.tools). On first start it shallow-clones the 5etools source repo, indexes its `data/` folder, and serves the site itself at `/`.

## Tools

| Tool | Does |
| --- | --- |
| `search` | Name search across every category, optionally filtered by category and source |
| `get` | Full text of one entry as Markdown: spell, stat block, item, class with features, subclass, feat… |
| `list_spells` | Filter by class, level, school, source, ritual, concentration |
| `list_monsters` | Filter by CR range, type, size, environment, source |
| `list_sources` | Source abbreviations, book names, entry counts |
| `list_books` | Sourcebooks and adventures, plus the Quick Reference and DM Screen |
| `book_contents` | Chapters and section headings of one book |
| `read_book` | Text of a chapter or section, in parts for long chapters |
| `search_books` | Full-text search across book and adventure text |
| `get_image` | A token, art, book illustration or map, fetched from the 5etools image repo |

When an entry has several printings (PHB 2014 and XPHB 2024, say), `get` returns the newest unless you pass `source`.

## Run

```bash
docker build -t 5etools-mcp .
docker run -d -p 3000:3000 -v 5etools-data:/data -e MCP_TOKEN=change-me 5etools-mcp
```

Or without Docker (needs `git` and Node 20+):

```bash
npm ci && npm run build && MCP_TOKEN=change-me npm start
```

Then point your MCP client at `http://<host>:3000/mcp` with header `Authorization: Bearer change-me`.

## Nix

`packages.<system>.default` in [flake.nix](flake.nix) builds the server; `git` is on its `PATH`. When bumping dependencies, update `npmDepsHash` in [package.nix](package.nix).

For claude.ai, set `MCP_PATH` to a secret path such as `/mcp/<random hex>`: custom connectors can't send an `Authorization` header.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3000` | |
| `HOST` | `0.0.0.0` | |
| `MCP_TOKEN` | unset | Bearer token required on `/mcp`. Unset means no auth. |
| `MCP_PATH` | `/mcp` | Endpoint path |
| `ALLOWED_HOSTS` | unset | Comma-separated `Host` header allowlist (DNS-rebinding protection) |
| `REPO_URL` | `https://github.com/5etools-mirror-3/5etools-src.git` | |
| `REPO_BRANCH` | `main` | |
| `REPO_DIR` | `./5etools` (`/data/5etools` in Docker) | Where the clone lives |
| `REFRESH_HOURS` | `24` | `git pull` interval; `0` disables |
| `SERVE_SITE` | `true` | Serve the 5etools site at `/` |
| `IMG_DIR` | next to `REPO_DIR`, in `img` | Cache of downloaded images |
| `IMG_BASE` | `https://raw.githubusercontent.com/5etools-mirror-3/5etools-img/main/` | Where images are fetched from |
| `PAGE_CHARS` | `30000` | Longest single tool result before it is split into parts |

Images live in a separate repo (`5etools-img`) and aren't cloned, so the hosted site shows text without art.

## Tests

```sh
DATA_DIR=path/to/5etools/data npm test
```

Renders every entry and every book chapter and fails on leftover markup. Without data, only the unit tests run.
