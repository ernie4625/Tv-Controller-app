import { findShow, isButtonId, nameIn, showFor } from '@/firetv/shows';

const GTI = 'amzn1.dv.gti.b8a9f7a1-1234-4321-9999-0123456789ab';

it.each([
  [
    'https://www.netflix.com/us/title/81234567?s=i&trkid=1',
    'https://www.netflix.com/title/81234567',
  ],
  ['http://netflix.com/watch/81234567', 'https://www.netflix.com/title/81234567'],
  ['https://youtu.be/HGg77PwGJbY?si=abc', 'https://www.youtube.com/watch?v=HGg77PwGJbY'],
  ['https://m.youtube.com/watch?v=HGg77PwGJbY&t=3', 'https://www.youtube.com/watch?v=HGg77PwGJbY'],
  ['https://youtube.com/@SomeChannel?si=x', 'https://www.youtube.com/@SomeChannel'],
  ['Watch this: https://www.youtube.com/c/SomeName.', 'https://www.youtube.com/c/SomeName'],
  ['https://youtube.com/playlist?list=PL_123-x', 'https://www.youtube.com/playlist?list=PL_123-x'],
  [
    `https://watch.amazon.com/detail?gti=${GTI}&ref=x`,
    `https://app.primevideo.com/detail?gti=${GTI}`,
  ],
  [
    'https://www.primevideo.com/region/na/detail/0ABCDEFGHJKL12/ref=x',
    'https://www.primevideo.com/detail/0ABCDEFGHJKL12',
  ],
  [
    'https://play.hbomax.com/show/14f9834d-bc23?utm=1',
    'https://play.hbomax.com/show/14f9834d-bc23',
  ],
  [
    'https://www.paramountplus.com/shows/paw-patrol/',
    'https://www.paramountplus.com/shows/paw-patrol/',
  ],
  [
    'Check out "Bluey" on Disney+! https://www.disneyplus.com/series/bluey/1xy9TAOQ0M3r',
    'https://www.disneyplus.com/series/bluey/1xy9TAOQ0M3r',
  ],
])('finds the show in %s', (shared, url) => {
  expect(findShow(shared)?.url).toBe(url);
  expect(showFor(url)?.url).toBe(url);
  expect(isButtonId(url)).toBe(true);
});

it.each([
  '',
  'Bluey',
  'https://evil.com/title/81234567',
  'https://www.netflix.com.evil.com/title/81234567',
  'https://www.netflix.com/browse',
  'https://www.amazon.com/dp/B000000000',
  "https://www.hulu.com/series/x';reboot;'",
  'https://www.hulu.com/series/$(reboot)',
  'https://www.hulu.com/series/`reboot`',
  'https://youtube.com/watch?v=;reboot;abc',
  'file:///data/title/81234567',
])('refuses %s', (shared) => {
  const show = findShow(shared);
  // A cut-off link may still be a safe one, but nothing after the odd character may survive.
  expect(show?.url ?? '').not.toMatch(/[;$`'"()\s]|reboot|evil/);
  expect(isButtonId(shared)).toBe(false);
});

it('takes the name from the shared message', () => {
  expect(nameIn('Check out “Stranger Things” on Netflix https://netflix.com/title/80057281')).toBe(
    'Stranger Things',
  );
  expect(nameIn('Check out Bluey on Disney+ https://x')).toBe('Bluey');
  expect(nameIn('https://youtu.be/HGg77PwGJbY')).toBe('');
});
