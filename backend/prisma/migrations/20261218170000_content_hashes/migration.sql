-- Content fingerprints maintained by PostgreSQL on every write. The similarity index cache compares
-- these instead of hashing every stored text on each report.
ALTER TABLE "documents" ADD COLUMN "content_hash" TEXT GENERATED ALWAYS AS (md5("text_content")) STORED;

ALTER TABLE "corpus_documents" ADD COLUMN "content_hash" TEXT GENERATED ALWAYS AS (
  md5("text") || md5("title") || md5("author") || md5(coalesce("source_url", ''))
) STORED;
