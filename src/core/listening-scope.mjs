// Only explicit directions for the current listen belong here. A song title, a dated fact,
// or a recurring habit can contain the same words. Keep the original offsets for exact quotes.
const QUOTED = /"[^"\n]+"|“[^”\n]+”|‘[^’\n]+’|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])|《[^》\n]+》|「[^」\n]+」|『[^』\n]+』|«[^»\n]+»/gu;
const BREAK = /[.!?;。！？；\n]+|[,，:：]+|\b(?:but|however|pero|mais|aber|and\s+(?=(?:I|remember|always|usually|never|please|no|skip|avoid|play|for now)\b))\b|(?:但是|不过|不過|可是|但|而且)/giu;
const SOFT_BREAK = /^(?:[,，:：]+|and\s+)$/iu;
const TIME = [
  /\b(?:for (?:right )?now|this (?:time(?: around)?|once)|(?:(?:for|during) )?(?:this|the current) (?:listening |work )?(?:session|conversation|mix|set)|for the rest of (?:this|the) session)\b/giu,
  /\b(?:(?:for )?(?:right now|tonight|this (?:morning|afternoon|evening))|for today|while I(?:['’]m| am)? (?:work(?:ing)?|study(?:ing)?|driv(?:e|ing)))\b/giu,
  /(?:这次|這次|这回|這回|这轮|這輪|本次)(?:对话|對話)?|(?:今晚|今早|暂时|暫時|今回(?:だけ)?|今だけ|이번만|이번에는)/gu,
  /\b(?:por (?:ahora|hoy|agora|hoje)|esta (?:vez|sesión)|(?:pour|pendant) cette (?:fois|séance)|pour le moment|cette fois|für (?:heute|diese sitzung)|diesmal|per (?:ora|oggi)|questa volta)\b/giu,
];
// A bare "now" or "today" scopes a request ("play something quiet today"), not a stated taste ("I like X now").
const NOW = /\b(?:now|today)\b|今天|现在|現在/giu;
const TASTE = /^i(?: (?:really|still|also|just|truly))?(?: (?:do not|don['’]t|really))* (?:like|love|hate|dislike|enjoy|adore|can['’]t stand)\b|^i(?:['’]m| am) (?:really )?into\b|^我(?:也|还|還|真的|很|超)?不?(?:喜欢|喜歡|爱|愛|讨厌|討厭)/iu;
const LASTING = /\b(?:always|usually|generally|normally|forever|permanently|in general|as a rule|from (?:now|here) on|all[- ]time favou?rite|ever|never|anymore|any more|no longer|nunca|jamais|nie (?:wieder|mehr))\b|\bmai più|(?:一向|一直|平时|平時|总是|總是|永远|永遠|以后都|以後都|以后不|以後不|再也不|いつも|もう二度と|다시는|앞으로)/iu;
const FILLER = /^(?:(?:just|only|for|during|please|solo|seulement|nur)\s*|[只就仅僅限先是的はだけ\s()（）-])*$/iu;
const POLITE = /^(?:(?:please|just|only|maybe|something|also|let['’]s|could you|can you|could we|can we)\s+)*/iu;
const DIRECTION = [
  /^(?:(?:do not|don['’]t)\s+)?(?:play|put on|give me|go with|queue|keep|leave|skip|avoid|exclude|try|make|recommend|suggest|no|not|without|more|less|some|prefer)\s+(?!(?:by|from)\b)\S/iu,
  /^i(?: (?:(?:do not|don['’]t) )?(?:want|prefer|like|love|need|feel like)|(?:['’]d| would) (?:like|prefer|love|rather))\s+(?!(?:by|from)\b)\S/iu,
  /^(?:instrumentals?|vocals?|quieter|louder|quiet music|soft music|music for|background music)\b|^i(?:['’]m| am) (?:working|studying|driving|in the mood)\b/iu,
  /^(?:别|別|不(?:要|听|聽|想听|想聽|放|播)|跳过|跳過|先|只|请|請|听|聽|放|播|来|來|想|要|给我|給我|我(?:想|要|在|喜欢|喜歡|不想|只|更想)|安静|安靜|纯音乐|純音樂)/u,
  /^(?:sin|evita|pon|prefiero|sans|évite|mets|ohne|spiele|bitte|sem|toque|senza|metti)\s+\S|(?:なし|抜き|かけて|流して|避けて|いらない|없이|빼고|틀어)/iu,
];
const NAMED_TITLE = /\b(?:this time|right now|tonight|today)\b(?=\s+by\b)|\b(?:called|named|titled) (?:this time|right now|tonight|today)\b/giu;
const DATED_EVENT = /\b(?:found|heard|bought|discovered|released|met|learned)\s+(?:[\p{L}'’-]+\s+){0,3}(?:today|tonight|this morning)\b|(?:今天|今晚)(?:刚|剛)?(?:发行|發行|听到|聽到|买|買)的/giu;
const NEXT_DIRECTION = /^(?:no|without|just|only|more|less|skip|avoid|play)\b|^(?:不要|不放|别|別|只|先)/iu;

function clausesFor(message) {
  const maskTitle = (title) => "x".repeat(title.length);
  const masked = message.replace(QUOTED, maskTitle).replace(NAMED_TITLE, maskTitle).replace(DATED_EVENT, maskTitle);
  const clauses = [];
  let start = 0;
  let group = 0;
  function add(end) {
    const clause = masked.slice(start, end).trim();
    if (!clause) return;
    const words = [];
    const strip = (text, limit) => text.replace(limit, (word) => { words.push(word.trim()); return ""; }).trim();
    const fixed = TIME.reduce(strip, clause);
    const rest = strip(fixed, NOW);
    const lasting = LASTING.test(clause);
    const request = rest.replace(POLITE, "");
    const timed = !lasting && (fixed !== clause || (rest !== fixed && !TASTE.test(request)));
    const direction = !lasting && DIRECTION.some((pattern) => pattern.test(request));
    clauses.push({ start, end, group, lasting, direction, words, scoped: timed && (direction || /^not$/iu.test(rest)),
      qualifier: timed && FILLER.test(rest), continuation: direction && NEXT_DIRECTION.test(rest) });
  }
  for (const match of masked.matchAll(BREAK)) {
    add(match.index);
    if (!SOFT_BREAK.test(match[0])) group++;
    start = match.index + match[0].length;
  }
  add(message.length);
  // A fronted or trailing qualifier can sit across a comma: "For this session, no vocals."
  for (const [i, clause] of clauses.entries()) {
    if (clause.qualifier) {
      const neighbour = [clauses[i + 1], clauses[i - 1]].find((part) => part?.group === clause.group && part.direction);
      if (neighbour) clause.scoped = neighbour.scoped = true;
    }
    const previous = clauses[i - 1];
    if (clause.continuation && previous?.group === clause.group && previous.scoped) clause.scoped = true;
    if (clause.scoped && previous?.group === clause.group && previous.continuation) previous.scoped = true;
  }
  return clauses;
}

function occurrences(message, quote) {
  const ranges = [];
  const words = typeof quote === "string" ? quote.trim() : "";
  if (!words) return ranges;
  for (let start = message.indexOf(words); start >= 0; start = message.indexOf(words, start + words.length)) {
    ranges.push({ start, end: start + words.length });
  }
  return ranges;
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

/**
 * A quote that includes a session direction cannot authorize a lasting write. Returns the
 * listener's words that scoped it ("tonight", "for now"), or null when the quote may be lasting.
 */
export function sessionOnlyWords(message, quote) {
  const ranges = occurrences(message, quote);
  if (!ranges.length) return null;
  const scoped = clausesFor(message).filter((clause) => clause.scoped);
  if (!ranges.every((range) => scoped.some((clause) => overlaps(range, clause)))) return null;
  // A qualifier across a comma scopes its neighbour, so name the time words of the whole sentence.
  const groups = new Set(scoped.filter((clause) => ranges.some((range) => overlaps(range, clause))).map((clause) => clause.group));
  return [...new Set(scoped.filter((clause) => groups.has(clause.group)).flatMap((clause) => clause.words))];
}

export const isSessionOnlyQuote = (message, quote) => sessionOnlyWords(message, quote) !== null;

/** Keep only the listener's unscoped words in the copy available to memory and reflection. */
export function listenerWordsForMemory(message, markedQuotes = []) {
  const clauses = clausesFor(message);
  const marks = markedQuotes.flatMap((quote) => {
    const matches = occurrences(message, quote);
    if (matches.length < 2) return matches;
    // A short mark may name the same artist twice: a temporary skip and a lasting Like.
    const scoped = matches.filter((mark) => clauses.some((clause) => clause.scoped && overlaps(mark, clause)));
    if (scoped.length) return scoped;
    const unqualified = matches.filter((mark) => !clauses.some((clause) => clause.lasting && overlaps(mark, clause)));
    return unqualified.length ? unqualified : matches;
  });
  const removed = new Set(clauses.filter((clause) => clause.scoped));
  for (const mark of marks) {
    const hits = clauses.filter((clause) => overlaps(mark, clause));
    const broad = hits.length > 1;
    if (broad && (hits.some((clause) => clause.scoped) ||
        marks.some((narrow) => narrow !== mark && narrow.start >= mark.start && narrow.end <= mark.end &&
          (narrow.start > mark.start || narrow.end < mark.end)))) continue;
    for (const clause of hits) if (!broad || !clause.lasting) removed.add(clause);
  }
  if (!removed.size) return message;
  const kept = [];
  for (let i = 0; i < clauses.length;) {
    const first = i++;
    if (removed.has(clauses[first])) continue;
    while (i < clauses.length && !removed.has(clauses[i])) i++;
    const last = clauses[i - 1];
    const punctuation = message.slice(last.end).match(/^([.!?。！？]+)/u)?.[1] ?? "";
    kept.push(message.slice(clauses[first].start, last.end).trim() + punctuation);
  }
  return kept.join(" ");
}
