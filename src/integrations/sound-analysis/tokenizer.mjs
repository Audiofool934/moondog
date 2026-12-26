// The words CLAP2 reads: GPT-2's byte pairs (r50k_base), with a mark at each end.
const START = 50259;
const END = 50257;
const LONGEST = 256;
const PIECES = /'(?:[sdmt]|ll|ve|re)| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;

/** ranks is the text of r50k_base.tiktoken: a piece in base64 and its number on each line. Pieces are kept as latin1. */
export function createTokenizer(ranks) {
  const numbers = new Map();
  for (const line of ranks.split("\n")) {
    const [piece, number] = line.split(" ");
    if (number) numbers.set(Buffer.from(piece, "base64").toString("latin1"), Number(number));
  }
  return (text) => {
    const tokens = [];
    for (const [word] of text.matchAll(PIECES)) {
      const pieces = [...Buffer.from(word, "utf8").toString("latin1")];
      while (pieces.length > 1) {
        let best = Infinity;
        let at = -1;
        for (let n = 0; n + 1 < pieces.length; n += 1) {
          const number = numbers.get(pieces[n] + pieces[n + 1]);
          if (number < best) { best = number; at = n; }
        }
        if (at < 0) break;
        pieces.splice(at, 2, pieces[at] + pieces[at + 1]);
      }
      for (const piece of pieces) tokens.push(numbers.get(piece));
    }
    return [START, ...tokens.slice(0, LONGEST - 2), END];
  };
}
