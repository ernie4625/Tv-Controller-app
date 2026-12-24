import { DEFAULT_APPS } from '@/firetv/apps';
import { runsByItself, understand } from '@/firetv/voice';

const APPS = [...DEFAULT_APPS, { id: 'org.example.kids', name: 'Home Videos' }];
const said = (s: string) => {
  const c = understand(s, APPS);
  if (!c) return null;
  if (c.do === 'press') return `${c.key} ${c.times}`;
  if (c.do === 'open') return c.app.name;
  return c.do === 'settings' ? `settings ${c.page}` : c.do === 'sleep' ? c.minutes : c.text;
};

it.each([
  ['Open Netflix.', 'Netflix'],
  ['Hey Alexa, open Netflix on the TV please', 'Netflix'],
  ['go to YouTube', 'YouTube'],
  ['put on HBO', 'HBO Max'],
  ['open Paramount Plus', 'Paramount+'],
  ['Open paramount', 'Paramount+'],
  ['Prime', 'Prime Video'],
  ['launch the Home Videos app', 'Home Videos'],
  ['Volume up', 'volumeUp 2'],
  ['turn it down by five', 'volumeDown 5'],
  ['Volume up 100', 'volumeUp 20'],
  ['Mute', 'mute 1'],
  ['Pause the movie', 'playPause 1'],
  ['play', 'playPause 1'],
  ['go home', 'home 1'],
  ['Go back two times', 'back 2'],
  ['down 3', 'down 3'],
  ['OK', 'select 1'],
  ['Turn off the TV', 'sleep 1'],
  ['Turn the TV on', 'wake 1'],
  ['Sleep in 30 minutes', 30],
  ['turn off in forty five minutes', 45],
  ['Set a sleep timer for an hour', 60],
  ['sleep in an hour and a half', 90],
  ['sleep in half an hour', 30],
  ['Cancel the sleep timer', 'null'],
  ['Turn the timer off', 'null'],
  ['Turn off the TV in 30 minutes', 30],
  ['turn the TV off in an hour', 60],
  ['Put the TV to sleep in 20 minutes', 20],
  ['Set a timer for 30 minutes', 30],
  ['Put the TV to sleep', 'sleep 1'],
  ['Turn the TV up', 'volumeUp 2'],
  ['Turn down the TV', 'volumeDown 2'],
  ['Turn it up a little', 'volumeUp 2'],
  ['Open Max', 'HBO Max'],
  ['Put Netflix on', 'Netflix'],
  ['put Netflix on the TV', 'Netflix'],
  ['open settings', 'settings main'],
  ['open Wi-Fi settings', 'settings network'],
  ['Search for Moana 2.', 'Moana 2'],
  ['type Bob’s Burgers', 'Bob’s Burgers'],
])('understands "%s"', (sentence, expected) => {
  expect(String(said(sentence))).toBe(String(expected));
  expect(understand(sentence, APPS)).not.toBeNull();
});

it.each([
  '',
  'how are you',
  'open',
  'open the door',
  'sleep in 9 hours',
  'a',
  'play Moana',
  'volume up 0',
])('does nothing for "%s"', (sentence) => expect(understand(sentence, APPS)).toBeNull());

it.each([
  'Open Netflix.',
  'open HBO',
  'Open Paramount on the TV please',
  'volume up',
  'turn it down by five',
  'Pause',
  'go down 3',
  'sleep in 30 minutes',
  'cancel the timer',
  'Turn off the TV in 30 minutes',
  'Open Max',
  'Put Netflix on',
  'open Wi-Fi settings',
])('runs "%s" after a pause', (s) => expect(runsByItself(s, APPS)).toBe(true));

it.each([
  'Sleep',
  'Turn off',
  'Turn off the TV',
  'Turn off the TV in',
  'Put the TV to sleep',
  'Search for the',
  'You',
  'open you',
  'Netflix',
  'Home',
  'Up',
  'Play',
  'Stop',
  'Go back',
  'Mute',
  'how are you',
])('waits for a tap on "%s"', (s) => expect(runsByItself(s, APPS)).toBe(false));

it('finds names that start with "The" or "My", said with or without it', () => {
  const office = { id: 'https://www.netflix.com/title/70136120', name: 'The Office' };
  const videos = { id: 'org.example.videos', name: 'My Videos' };
  const apps = [...DEFAULT_APPS, office, videos];
  for (const s of ['Watch The Office', 'open office', 'Open the office on the TV']) {
    expect(understand(s, apps)).toEqual({ do: 'open', app: office });
    expect(runsByItself(s, apps)).toBe(true);
  }
  expect(understand('The Office', apps)).toEqual({ do: 'open', app: office });
  expect(runsByItself('The Office', apps)).toBe(false);
  expect(understand('open my videos', apps)).toEqual({ do: 'open', app: videos });
  expect(runsByItself('open the', apps)).toBe(false);
});
