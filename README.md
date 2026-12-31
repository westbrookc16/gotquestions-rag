# GotQuestions retrieval

The scraper writes question-and-answer Markdown to `data/gotquestions`. The retrieval CLI indexes those files in PostgreSQL and returns ranked passages with canonical source URLs.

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
- search_scripture_reference looks up indexed verses or ranges.
- read_article returns up to six passages from an article ID found earlier in the run.

The agent returns an answer with numbered citations or reports insufficient evidence. Python verifies that each numbered citation refers to a passage retrieved during the run. A separate model check verifies that the cited excerpts address the question before they appear in an answer. This can add latency and model usage. JSON output includes the cited excerpts and canonical URLs. Live questions and retrieved text are sent to OpenAI, and model and embedding requests can incur charges.

### Logfire

Add `LOGFIRE_TOKEN` from your Logfire project's write token to the project's `.env`, then run a live question from the CLI or web chat. In Logfire, look for the `gotquestions-rag` service for agent runs, model requests, and tool calls. Traces exclude prompts, responses, and tool arguments and results. The offline demo skips trace export. See the [Logfire setup guide](https://pydantic.dev/docs/ai/integrations/logfire/).

Set `LOGFIRE_TOOL_IO=1` alongside the token to capture retrieval arguments and results. Look for `retrieval` spans nested under the tool calls. These spans can contain user-derived search queries and retrieved article excerpts.

## Ask a question

```powershell
npm run ask -- "Can a Christian lose salvation?"
npm --silent run ask -- --json --limit 4 "What is grace?"
```

Both ask and chat use the existing index. An OpenAI model can correct spelling, resolve follow-ups and choose up to five retrieval calls. It evaluates new passages after each call and can stop early or change the query.

- `search_articles` runs hybrid search.
- `search_scripture_reference` matches indexed verse references and ranges such as Romans 9:10-16.
- `read_article` retrieves the indexed passages of a previously returned article by ID. It cannot open external URLs.

The default limit is six results per search. Article reads can add more. Repeated passages are removed and the evidence budget is 30,000 tokens across all calls, so very long articles can be truncated. The five-call limit applies to retrieval tools, not total API calls. Planning, embeddings and final generation incur API charges. Set OPENAI_ANSWER_MODEL in .env to override gpt-4.1-mini with a model supporting Chat Completions, function calling and strict JSON schemas.

The JSON result contains supported, answer and sources. Each bracketed number maps to a source ID and its article URL and passage number. Empty answers and missing or invalid citations return supported=false. Citation checks verify passage IDs only. Check the linked articles for accuracy. Use chat to inspect cited excerpts. The search command still runs one direct query and can return different results.

## Local chat

With Python 3.11+ and uv on PATH, run `npm start` and open http://127.0.0.1:3000. The first question may take longer while uv installs dependencies. Set PORT to change the port. This single-user server listens only on loopback. Stop it with Ctrl+C. Set `GOTQUESTIONS_DEMO=1` before starting the server to try the web chat with the fixed offline fixture.

For voice chat, tap the microphone, allow access and speak in English. A pause sends the transcript automatically. Tap again while listening to cancel or while speaking to stop playback. Tap once per follow-up. Browser speech support varies, and the browser may use online services for recognition.

Spoken and typed questions use the same /ask endpoint and Python agent. The browser sends the transcript as text. For voice questions only, the server sends the completed answer without citation numbers to OpenAI for MP3 playback using gpt-4o-mini-tts. Speech generation incurs additional charges. Set OPENAI_TTS_VOICE in .env to change the default coral voice, then restart the server. Source citations stay on screen.

Press Enter to send and Shift+Enter for a line break. Chat shows which retrieval tool is running and streams completed paragraphs after checking their citations. Select a citation to see the indexed passage and article link. New chat resets context. Completed chats and cited excerpts are saved in local storage for this browser and origin. Use Clear history to delete them.

Select **Play answer** under any completed or saved answer to read it aloud using the same OpenAI voice. Select **Stop playback** to stop it.

The agent receives up to four previous exchanges with the new question. Questions, history, and retrieved excerpts are shared with the OpenAI model. API keys and database credentials stay on the server.

Run `node --test rag/agent.test.mjs rag/answer.test.mjs` for offline checks.

## Render pilot

[render.yaml](render.yaml) defines a paid Starter Docker web service and a paid Basic PostgreSQL 17 database in Oregon with 5 GB of storage. Check the plan and region before creating the Blueprint. The image installs Node and locked Python dependencies at build time. The Blueprint connects the app to Postgres over Render's private network. Local Markdown, database dumps, and `.env` stay outside the image.

1. Push this configuration to the GitHub branch you want Render to track. In the Render Dashboard, create a Blueprint from that branch and enter `OPENAI_API_KEY` when prompted. Add `LOGFIRE_TOKEN` in the service's Environment settings if you want traces.
2. Open the HTTPS service URL. Sign in with username `pilot` and the generated `PILOT_PASSWORD` from the service's Environment settings. This is a shared pilot login for the chat and both API endpoints.
3. Seed the database before testing live retrieval. Temporarily allow your public IP in the database's Networking settings and use the external database URL over TLS. Restore an existing index into the new database, or set `DATABASE_URL` in a separate local PowerShell session to that external URL with `sslmode=require` and run `npm run ingest -- --dir data/gotquestions`. The ingestion command enables pgvector and initializes the schema. Remove the temporary IP rule after seeding.
4. Ask a known indexed question and verify that a cited answer streams. Use **Play answer** to check speech. If Logfire is enabled, check the resulting trace.

Render provides the default HTTPS origin automatically. For a custom domain, set `PUBLIC_ORIGIN` to its HTTPS origin. Render uses `/healthz` to check that the web process is responding.

