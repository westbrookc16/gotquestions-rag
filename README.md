# GotQuestions retrieval

The scraper saves GotQuestions articles and BibleRef.com commentary as Markdown. The retrieval CLI indexes those files alongside Trinity Gospel Church sermon transcripts in PostgreSQL and returns ranked passages with links to their original sources.

## Start here

```text
Build the index
  scrape.mjs → Markdown → npm run ingest → PostgreSQL + pgvector
                               └────────→ OpenAI embeddings

Answer a question
  Browser → Node /ask → Python Pydantic AI agent ↔ OpenAI answer model
                           └→ Node retrieval bridge → PostgreSQL
                                      └─────────────→ OpenAI query embedding (hybrid search)
  Browser ← Node /ask ← Python status and cited answer events

Read an answer aloud
  Browser → Node /speech → OpenAI speech → Browser audio
```

Start with [web/chat.js](web/chat.js) for the UI, [rag/server.mjs](rag/server.mjs) for HTTP, and [agent_search.py](agent_search.py) for how the agent answers. Read the indexing code when you need to change what search can find.

| What you want to understand | Where to look |
| --- | --- |
| How articles get into Postgres | [scrape.mjs](scrape.mjs) saves Markdown. [rag/cli.mjs](rag/cli.mjs) reads and indexes it. [rag/content.mjs](rag/content.mjs) splits answers into passages and extracts Bible references. |
| How a search ranks passages | [rag/retrieval.mjs](rag/retrieval.mjs) runs the queries. [rag/embeddings.mjs](rag/embeddings.mjs) creates vectors. [rag/search.sql](rag/search.sql) merges semantic and keyword/reference rankings. [rag/schema.sql](rag/schema.sql) defines the tables and indexes. |
| How OpenAI receives the evidence | Pydantic AI runs the tools defined in [agent_search.py](agent_search.py) and passes their results back to the model in its next request. [rag/python-retrieval.mjs](rag/python-retrieval.mjs) adapts those calls to the shared Node retrieval code. |
| How the answer reaches the page | Python writes one JSON event per line. Node relays tool statuses, cited paragraph previews, and the final answer. The browser saves only the completed answer and its sources. |

Run `uv run agent_search.py --demo "What is grace?"` to follow the three retrieval tools with one fixed example. The demo needs installed dependencies and works without PostgreSQL or OpenAI credentials.

## Setup

Use Node.js 22 or newer, a PostgreSQL database with [pgvector](https://github.com/pgvector/pgvector) available, and an [OpenAI API key](https://developers.openai.com/api/docs/quickstart). The first ingestion creates the `gotquestions_rag` schema and tables. If the database user cannot enable extensions, have a database administrator run `CREATE EXTENSION IF NOT EXISTS vector;` first.

For a new local database, this Docker command starts PostgreSQL with pgvector available. The named volume keeps the index across container restarts. The sample password is for local use.

```powershell
docker run --name gotquestions-pg -e POSTGRES_PASSWORD=rag-local -e POSTGRES_DB=gotquestions -p 127.0.0.1:5432:5432 -v gotquestions-pg-data:/var/lib/postgresql/data -d pgvector/pgvector:pg17
$env:DATABASE_URL = 'postgresql://postgres:rag-local@localhost:5432/gotquestions'
$env:OPENAI_API_KEY = '<your API key>'
npm ci
```

You can also put both settings in a `.env` file in the project root. The ingestion and search commands load it automatically, and Git ignores it. Values already set in your shell take precedence.

```dotenv
DATABASE_URL=postgresql://postgres:rag-local@localhost:5432/gotquestions
OPENAI_API_KEY=your-api-key
```

## Index and search

```powershell
npm run ingest -- --dry-run
npm run ingest
npm run search -- "What does Jn 3:16 mean?"
npm --silent run search -- --json --limit 5 "What is the difference between grace and mercy?"
```

- The dry run validates the local files and reports article, passage, and embedding token counts without requiring PostgreSQL or an API key.
- Use `npm run ingest -- --dir data/gotquestions --limit 25` for a small initial import. The limit applies to Markdown files in filename order.
- Live ingestion sends article questions and passages to OpenAI for embeddings. Repeat ingestion skips unchanged articles and atomically replaces passages for changed articles. Files missing from a later run stay indexed, so a limited run leaves the rest of the index intact.
- Search embeds the question, combines exact cosine similarity with PostgreSQL keyword and Bible-reference matching, and returns up to six passages by default, with at most two per article. Scores are reciprocal rank fusion scores. The command returns retrieval results even when the corpus has no direct answer.

## Import Trinity Gospel Church sermons

Save one UTF-8 Markdown file per sermon under `data/trinity-gospel-church`, using the video title and either its page on the church website or its YouTube link. Paste the spoken transcript or caption export into the file.

```markdown
# The Powerful Love of God

Source: https://trinitygospelchurch.org/media/829jtt7/the-powerful-love-of-god
Author: Trinity Gospel Church

## Transcript

Paste the spoken transcript here.
```

The importer accepts church media pages and YouTube watch, share, and livestream links. It strips standalone timecodes such as `0:07` and `1:02:15` from the transcript. Citations open the video at its source page.

```powershell
npm run ingest -- --dir data/trinity-gospel-church --dry-run
npm run ingest -- --dir data/trinity-gospel-church
```

The dry run checks the files without using OpenAI or touching the database. The second command indexes them alongside the articles using the current `DATABASE_URL`. Use the Render database connection when you want the deployed chat to find the sermons. Article ingestion still defaults to `data/gotquestions`. The importer uses the local transcript files and does not pull videos from YouTube.

Retrieval ranks sermons, GotQuestions articles, and BibleRef.com commentary together by relevance. The agent leads with the sources that answer the question most directly, prefers sermons when sources are equally direct, and follows explicit requests for a specific source.

## Import BibleRef.com commentary

To collect commentary automatically, run `npm run scrape -- --source bibleref`. The crawler checks robots.txt, reads the site's sitemap, and saves chapter overviews before verse commentary. It skips existing files when restarted and omits the separate Bible translation blocks. Use `--limit 25` for a small batch or repeat `--url URL` for specific chapter and verse pages.

Save one UTF-8 Markdown file per chapter or verse commentary under `data/bibleref`. Copy the commentary text and credit its original page. BibleRef.com describes its noncommercial reuse and attribution conditions on its [About page](https://www.bibleref.com/about.html). Keep separately credited Bible translation text out of the import unless you have permission to use it.

```markdown
# What does Romans chapter 8 mean?

Source: https://www.bibleref.com/Romans/8/Romans-chapter-8.html
Author: BibleRef.com

## Answer

Paste the commentary text here.
```

```powershell
node move-bibleref-placeholders.mjs --dry-run
node move-bibleref-placeholders.mjs
npm run ingest -- --dir data/bibleref --dry-run
npm run ingest -- --dir data/bibleref
```

The cleanup script moves Markdown files whose entire answer is “Coming Soon!” to `data/bibleref-coming-soon`.

### Refresh and reconcile indexed articles

To refresh an existing Markdown file from its source, pass its URL with `--refresh`. Then run the usual import for that directory.

```powershell
npm run scrape -- --source bibleref --refresh --url https://www.bibleref.com/Romans/8/Romans-chapter-8.html
npm run ingest -- --dir data/bibleref
```

The crawler and importer skip “Coming Soon” placeholders. To remove rows already indexed whose URLs are absent from your source files, use a **complete** directory for one source and the `DATABASE_URL` for the intended database.

```powershell
npm run reconcile -- --source bibleref --dir data/bibleref
npm run --silent reconcile -- --source bibleref --dir data/bibleref --json > bibleref-removals.json
```

Review every URL in the plan. Entries uploaded through the web page may appear if you do not have their Markdown files locally. Remove any entries you want to keep from the plan’s `entries` list. To delete the remaining reviewed articles and their passages, run:

```powershell
npm run reconcile -- --source bibleref --dir data/bibleref --apply bibleref-removals.json
```

## Upload one Markdown file

Set a strong `UPLOAD_ADMIN_PASSWORD` in the web service’s Render Environment settings or in your ignored local `.env`. Open `/upload` and sign in with username `admin` and that password. Select the source, choose a Markdown file in the same format as the CLI importer, and select **Import file**. The page reports whether the file was imported, already indexed, or rejected. Files for an existing URL update the indexed passages when their content changes.

The second command adds the commentary to the same index as sermons and GotQuestions articles. Citations identify BibleRef.com and link to the original page. The importer reads local files.

## Python agent

Run from the repository root with Python 3.11 or newer and uv. The script declares its Python dependencies inline.

```powershell
uv run agent_search.py --demo "What is grace?"
uv run agent_search.py "How do grace and mercy differ?"
uv run agent_search.py --json "What does Romans 9:10-16 mean?"
```

The demo uses a fixed question and sample passage to exercise all three tools without a database or API key. It works offline after dependency installation.

For live questions, follow the setup and ingestion steps above. The agent loads the same .env file and uses OPENAI_ANSWER_MODEL when set. Python runs the Pydantic AI workflow and calls the existing Node retrieval code against PostgreSQL. The model can make up to five tool calls.

- search_articles combines embeddings, keywords, and Bible references.
- search_scripture_reference looks up indexed chapters, verses, or ranges.
- read_article returns up to six passages from an article ID found earlier in the run.

The agent returns an answer with numbered citations or reports insufficient evidence. Citation numbers refer to passage snapshots from the current run. A separate model checks each draft paragraph against its cited excerpts for relevance and support for its claims. That check can add latency and model usage. JSON output includes the cited excerpts and canonical URLs. Live questions and retrieved text are sent to OpenAI, and model and embedding requests can incur charges.

### Logfire

Add `LOGFIRE_TOKEN` from your Logfire project's write token to the project's `.env`, then run a live question from the CLI or web chat. In Logfire, look for the `gotquestions-rag` service for agent runs, model requests, and tool calls. Traces exclude prompts, responses, and tool arguments and results. The offline demo skips trace export. See the [Logfire setup guide](https://pydantic.dev/docs/ai/integrations/logfire/).

Set `LOGFIRE_TOOL_IO=1` alongside the token to capture retrieval arguments and results. Look for `retrieval` spans nested under the tool calls. These spans can contain user-derived search queries and retrieved article excerpts.

## Local chat

With Python 3.11+ and uv on PATH, run `npm start` and open http://127.0.0.1:3000. The first question may take longer while uv installs dependencies. Set PORT to change the port. This single-user server listens only on loopback. Stop it with Ctrl+C. Set `GOTQUESTIONS_DEMO=1` before starting the server to try the web chat with the fixed offline fixture.

For voice chat, open **Voice Assistant** from the chat page, select **Start voice**, and allow microphone access. Ask questions aloud and select **End voice** when finished.

The **Source** dropdown on both pages defaults to **All**. Select GotQuestions, BibleRef.com, or Trinity Gospel Church to restrict the next answer’s search and citations to that library.

Spoken and typed questions use the same `/ask` endpoint and Python agent. The Voice Assistant reads the final answer through OpenAI Realtime. The chat page’s **Play answer** button sends the answer text to `/speech` without citation numbers. The server generates an MP3 using `gpt-4o-mini-tts`. Speech generation incurs additional charges. Set `OPENAI_TTS_VOICE` in `.env` to change the default coral playback voice, then restart the server.

Set `GOTQUESTIONS_VOICE_FAST_PATH=1` on the server to try one hybrid search before falling back to the full research agent when the initial evidence is insufficient. Both paths check citations and source relevance. The browser console’s **Voice answer timing (ms)** entry reports lookup stages and the elapsed time from speech-end detection to the start of the Realtime audio stream.

Set `GOTQUESTIONS_TEXT_FAST_PATH=1` to try the same approach on the first question in a text chat. Validated paragraphs still stream as they become available. Follow-ups use the full agent. The browser console’s **Text answer timing (ms)** entry reports the time from sending the question to the first cited paragraph and to the complete answer.

Press Enter to send and Shift+Enter for a line break. Chat shows which retrieval tool is running and streams completed paragraphs after checking their citations. Select a citation to see the indexed passage and article link. New chat resets context. Completed chats and cited excerpts are saved in local storage for this browser and origin. Use Clear history to delete them.

Select **Play answer** under any completed or saved answer to read it aloud using the same OpenAI voice. Select **Stop playback** to stop it.

The agent receives up to four previous exchanges with the new question. Questions, history, and retrieved excerpts are shared with the OpenAI model. API keys and database credentials stay on the server.

## Render pilot

[render.yaml](render.yaml) defines a paid Starter Docker web service and a paid Basic PostgreSQL 18 database in Oregon with 5 GB of storage. Check the plan and region before creating the Blueprint. The image installs Node and locked Python dependencies at build time. The Blueprint connects the app to Postgres over Render's private network. Local Markdown, database dumps, and `.env` stay outside the image.

1. Push this configuration to the GitHub branch you want Render to track. In the Render Dashboard, create a Blueprint from that branch and enter `OPENAI_API_KEY` when prompted. Add `LOGFIRE_TOKEN` in the service's Environment settings if you want traces.
2. The Blueprint sets the existing [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/get-started/) public site key. Confirm that the widget allows the service's HTTPS hostname. Add `TURNSTILE_SECRET_KEY` in the Render service's Environment settings before deploying the integration. If the service isn't managed by the Blueprint, set `TURNSTILE_SITE_KEY` there as well. The chat and voice pages are public. On the first API request, the browser completes verification and receives a 30-minute session. The hosted APIs require both keys to be configured.
3. Seed the database before testing live retrieval. Temporarily allow your public IP in the database's Networking settings and use the external database URL over TLS. Restore an existing index into the new database, or set `DATABASE_URL` in a separate local PowerShell session to that external URL with `sslmode=require` and run `npm run ingest -- --dir data/gotquestions`. The ingestion command enables pgvector and initializes the schema. Remove the temporary IP rule after seeding.
4. Ask a known indexed question and verify that a cited answer streams. Use **Play answer** to check speech. If Logfire is enabled, check the resulting trace.

Render provides the default HTTPS origin automatically. For a custom domain, set `PUBLIC_ORIGIN` to its HTTPS origin. Render uses `/healthz` to check that the web process is responding.

The hosted pilot allows 30 chat requests, 60 speech requests, and 30 voice session starts per rolling hour, with up to two active HTTP requests per route. These budgets are shared across visitors. Set `PILOT_ASK_PER_HOUR`, `PILOT_SPEECH_PER_HOUR`, or `PILOT_VOICE_SESSIONS_PER_HOUR` in Render to change the hourly defaults. Each accepted request counts, including failed or canceled requests and each speech chunk for a long answer.

Limits are tracked in memory per web process and reset on restart. Keep this setup on one instance for a shared pilot budget. Loopback development is unrestricted by these pilot limits.

