WITH input AS (
    SELECT websearch_to_tsquery('english', $1) AS keywords,
           to_tsquery('simple', $2) AS bible_refs,
           websearch_to_tsquery('english', $6) AS chapter_keywords
),
semantic_candidates AS (
    SELECT candidate.*, source.is_sermon
    FROM (VALUES (true), (false)) AS source(is_sermon)
    CROSS JOIN LATERAL (
        SELECT article_url, position, embedding <=> $3::vector AS distance
        FROM gotquestions_rag.passages
        WHERE (article_url LIKE 'https://www.youtube.com/watch?v=%') = source.is_sermon
        ORDER BY distance, article_url, position
        LIMIT $4
    ) AS candidate
),
lexical_candidates AS (
    SELECT candidate.*, source.is_sermon
    FROM (VALUES (true), (false)) AS source(is_sermon)
    CROSS JOIN LATERAL (
        SELECT article_url, position,
               ts_rank_cd(p.keywords, i.keywords)
                   + ts_rank_cd(p.keywords, i.chapter_keywords)
                   + CASE WHEN p.bible_refs @@ i.bible_refs THEN 1 ELSE 0 END AS relevance
        FROM gotquestions_rag.passages p CROSS JOIN input i
        WHERE (p.keywords @@ i.keywords OR p.keywords @@ i.chapter_keywords OR p.bible_refs @@ i.bible_refs)
          AND (p.article_url LIKE 'https://www.youtube.com/watch?v=%') = source.is_sermon
        ORDER BY relevance DESC, article_url, position
        LIMIT $4
    ) AS candidate
),
ranked AS (
    -- Rank each source and match type independently before combining scores.
    SELECT article_url, position,
           1.0 / (60 + row_number() OVER (PARTITION BY is_sermon ORDER BY distance, article_url, position)) AS score
    FROM semantic_candidates
    UNION ALL
    SELECT article_url, position,
           1.0 / (60 + row_number() OVER (PARTITION BY is_sermon ORDER BY relevance DESC, article_url, position))
    FROM lexical_candidates
),
fused AS (
    SELECT article_url, position, sum(score) AS score
    FROM ranked
    GROUP BY article_url, position
),
diverse AS (
    SELECT *, row_number() OVER (PARTITION BY article_url ORDER BY score DESC, position) AS article_rank
    FROM fused
),
source_ranked AS (
    SELECT *, row_number() OVER (
        PARTITION BY article_url LIKE 'https://www.youtube.com/watch?v=%'
        ORDER BY score DESC, article_url, position
    ) AS source_rank
    FROM diverse
    WHERE article_rank <= 2
)
SELECT a.question, a.url, d.position + 1 AS passage, d.score::float8 AS score, p.body AS text
FROM source_ranked d
JOIN gotquestions_rag.articles a ON a.url = d.article_url
JOIN gotquestions_rag.passages p USING (article_url, position)
ORDER BY (d.article_url LIKE 'https://www.youtube.com/watch?v=%'
          AND d.source_rank <= LEAST(2, GREATEST(1, $5 / 2))) DESC,
         d.score DESC, d.article_url, d.position
LIMIT $5;
