'use strict';

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** Decodes valid text. A run of escapes that is not valid stays as it is. Never throws on a string. */
module.exports = function decodeComponent(encoded) {
  if (typeof encoded !== 'string') throw new TypeError('Expected a string');
  const text = encoded.replace(/\+/g, ' ');
  return decode(text) ?? text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => decode(run) ?? run);
};
