export const SIMILARITY_THRESHOLD = 0.9;

function termVector(text) {
  const vector = new Map();
  for (const token of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []) {
    vector.set(token, (vector.get(token) || 0) + 1);
  }
  return vector;
}

export function cosineSimilarity(left, right) {
  const a = termVector(left);
  const b = termVector(right);
  let dot = 0;
  for (const [token, count] of a) dot += count * (b.get(token) || 0);
  const norm = (vector) => Math.sqrt([...vector.values()].reduce((sum, count) => sum + count * count, 0));
  const denominator = norm(a) * norm(b);
  return denominator ? dot / denominator : 0;
}

export function demandText({ title = "", description = "", answers = {}, documents = [] }) {
  return [title, description, ...Object.values(answers), ...documents.map((document) => document.text || "")].join("\n");
}

// Lexical comparison against committee-approved demands; the best match at or above the threshold is returned.
export function findSimilarApproved(demand, history, threshold = SIMILARITY_THRESHOLD) {
  const text = demandText(demand);
  let match = null;
  for (const candidate of history) {
    const similarity = cosineSimilarity(text, demandText(candidate));
    if (similarity >= threshold && (!match || similarity > match.similarity)) match = { ...candidate, similarity };
  }
  return match;
}
