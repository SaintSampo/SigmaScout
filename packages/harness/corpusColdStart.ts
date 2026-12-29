/** Builds the corpus wide cold start index from the whole corpus. */
import { buildColdStartIndex } from "../core/scoring/coldStart.js";
import { selectMatchesChronological, type Corpus } from "../corpus/db.js";

const indexByCorpus = new WeakMap<Corpus, ReadonlySet<string>>();

/**
 * Memoized per corpus handle. Offseason and preseason matches are included on
 * purpose: an offseason debut is still a debut.
 */
export function corpusColdStartIndex(db: Corpus): ReadonlySet<string> {
  const cached = indexByCorpus.get(db);
  if (cached !== undefined) return cached;

  const wholeCorpusPlayedStream = selectMatchesChronological(db, {});
  const index = buildColdStartIndex(wholeCorpusPlayedStream);
  indexByCorpus.set(db, index);
  return index;
}
