import table from '../resources/resume-unicode-14.json' with { type: 'json' };

// Shared generated Unicode 14 ranges. Compile once using scalar escapes so
// non-BMP endpoints denote a single character in the regular expression.
function characterClass(ranges: string) {
  return ranges.split(' ').map(interval =>
    interval.split('-').map(endpoint => `\\u{${endpoint}}`).join('-'),
  ).join('');
}
const whitespace = characterClass(table.whiteSpace);
const unassigned = characterClass(table.unassigned);
const spaces = new RegExp(`[${whitespace}]`, 'gu');
const supportedRuns = new RegExp(`[^${unassigned}]+`, 'gu');
const forbiddenEmail = new RegExp(`[${unassigned}${characterClass(table.emailForbidden)}]`, 'u');
const nonDecoration = new RegExp(`[^${whitespace}${characterClass(table.decoration)}]`, 'u');
const cased = new RegExp(`[${characterClass(table.cased)}]`, 'u');
const ignorable = new RegExp(`[${characterClass(table.caseIgnorable)}]`, 'u');
const lower: Record<string, string> = table.lower;

export function normalizeEvidence(text: string) {
  // A character unassigned in Unicode 14 stays literal and delimits NFKC runs.
  return text.replace(supportedRuns, chunk => chunk.normalize('NFKC'));
}

export function removeWhitespace(text: string) {
  return text.replace(spaces, '');
}

export function decorationOnly(text: string) {
  return !nonDecoration.test(text);
}

export function comparableEmail(text: string) {
  return !forbiddenEmail.test(text);
}

export function lowercaseEmail(text: string) {
  const chars = Array.from(text);
  let precedingCased = false;
  const output = chars.map((char, i) => {
    let result = lower[char] ?? char;
    if (char === 'Σ' && precedingCased) {
      let pos = i + 1;
      while (pos < chars.length && ignorable.test(chars[pos])) pos++;
      result = pos === chars.length || !cased.test(chars[pos]) ? 'ς' : 'σ';
    }
    if (!ignorable.test(char)) precedingCased = cased.test(char);
    return result;
  });
  return output.join('');
}
