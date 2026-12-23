import { execFileSync } from 'child_process';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const decode = require('decode-uri-component') as (s: string) => string;

it('decodes normally and survives malformed input quickly', () => {
  expect(decode('a+b%20caf%C3%A9')).toBe('a b café');
  expect(decode('%zz%20%41')).toBe('%zz A');
  const start = Date.now();
  decode('%ea%ba'.repeat(20000) + '%');
  expect(Date.now() - start).toBeLessThan(1000);
});

it('is the copy Expo Router really loads', () => {
  // Plain Node, because Jest resolves packages differently and would hide a broken install.
  const out = execFileSync('node', [
    '-p',
    `const r = require('module').createRequire(require.resolve('query-string'));
     r.resolve('decode-uri-component') + require('query-string').parse('a=%zz%20x').a`,
  ]).toString();
  expect(out.trim()).toMatch(/vendor\/decode-uri-component\/index\.js%zz x$/);
});
