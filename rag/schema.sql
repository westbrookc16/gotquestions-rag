CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS gotquestions_rag;

CREATE TABLE IF NOT EXISTS gotquestions_rag.articles (
    url text PRIMARY KEY,
    question text NOT NULL,
    answer text NOT NULL,
    index_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS gotquestions_rag.passages (
    article_url text NOT NULL REFERENCES gotquestions_rag.articles(url) ON DELETE CASCADE,
    position integer NOT NULL,
    body text NOT NULL,
    embedding vector(1536) NOT NULL,
    keywords tsvector NOT NULL,
    bible_refs tsvector NOT NULL,
    PRIMARY KEY (article_url, position)
);

CREATE INDEX IF NOT EXISTS passages_keywords_idx ON gotquestions_rag.passages USING gin (keywords);
CREATE INDEX IF NOT EXISTS passages_bible_refs_idx ON gotquestions_rag.passages USING gin (bible_refs);
