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

## Learn PydanticAI with ranked search

Run from the repository root with uv. The script declares its Python dependencies inline.

```powershell
uv run agent_search.py --demo "What is grace?"
uv run agent_search.py "How do grace and mercy differ?"
```

The demo uses PydanticAI's TestModel, which generates a placeholder query such as `a` and selects a fixed sample passage. After dependency installation it works offline.

The second command uses the existing PostgreSQL index and .env settings. OpenAI receives the question, search queries and retrieved passages. Embeddings and model requests incur charges.

Follow `agent_search.py` starting at `run()`. The model chooses a query for the decorated tool, which calls the Node search CLI. Each printed search gives the model up to four passages. It can refine its query up to twice. The output validator checks the selected IDs against this run's results, then Python prints the original passages in the model's preferred order. Compare with `npm run search` using the same question to see how the ranking changes.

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

Run `npm start` and open http://127.0.0.1:3000. Set PORT to change the port. This single-user server listens only on loopback. Stop it with Ctrl+C.

For voice chat, tap the microphone, allow access and speak in English. A pause sends the transcript automatically. Tap again while listening to cancel or while speaking to stop playback. Tap once per follow-up. Browser speech support varies, and the browser may use online services for recognition.

Spoken and typed questions use the same /ask endpoint and JavaScript agent. The browser sends the transcript as text. For voice questions only, the server sends the completed answer without citation numbers to OpenAI for MP3 playback using gpt-4o-mini-tts. Speech generation incurs additional charges. Set OPENAI_TTS_VOICE in .env to change the default coral voice, then restart the server. Source citations stay on screen. Python and uv are only needed for the separate PydanticAI example.

Press Enter to send and Shift+Enter for a line break. Answers stream a paragraph at a time after citation IDs are checked. Select a citation to see the indexed passage and article link. New chat resets context. Completed chats and cited excerpts are saved in local storage for this browser and origin. Use Clear history to delete them.

Chat sends up to four previous exchanges to OpenAI for context along with the new question. Retrieved excerpts are shared with the planner and answer model. API keys and database credentials stay on the server.

Run `node --test rag/agent.test.mjs rag/answer.test.mjs` for offline checks.

