import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createWindowPreviewPlayer } from '../../app/preview-player.mjs';
import { createPhonePort } from './phone-port.mjs';

function phone() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.send = (text) => socket.sent.push(JSON.parse(text));
  socket.terminate = () => { socket.readyState = 3; socket.emit('close'); };
  socket.say = (message) => socket.emit('message', Buffer.from(JSON.stringify(message)));
  return socket;
}

test('a phone that connects gets the room as it stands, newest state last', () => {
  const port = createPhonePort();
  port.postMessage({ type: 'ready', sessions: [] });
  port.postMessage({ type: 'status', model: 'a' });
  port.postMessage({ type: 'turn', state: 'start' });
  port.postMessage({ type: 'status', model: 'b' });
  const socket = phone();
  port.attach(socket);
  assert.deepEqual(socket.sent.map((m) => [m.type, m.model]), [['ready', undefined], ['status', 'b']]);
});

test('messages pass both ways, and the phone\'s log stays on the Mac', () => {
  const lines = [];
  const port = createPhonePort({ note: (text) => lines.push(text) });
  const heard = [];
  port.on('message', ({ data }) => heard.push(data.type));
  const socket = phone();
  port.attach(socket);
  socket.say({ type: 'prompt', text: 'hi' });
  socket.say({ type: 'log', text: 'queue set' });
  port.postMessage({ type: 'text', delta: 'hello' });
  assert.deepEqual(heard, ['prompt']);
  assert.ok(lines.includes('queue set'));
  assert.equal(socket.sent.at(-1).delta, 'hello');
});

test('music sent while the phone is away reaches it when it connects, once', () => {
  const port = createPhonePort();
  port.postMessage({ type: 'preview', id: 1, tracks: [{ title: 'A' }] });
  port.postMessage({ type: 'preview-enqueue', id: 1, track: { title: 'B' } });
  const socket = phone();
  port.attach(socket);
  assert.deepEqual(socket.sent.filter((m) => m.type.startsWith('preview')).map((m) => m.type), ['preview', 'preview-enqueue']);
  socket.terminate();
  const again = phone();
  port.attach(again);
  assert.equal(again.sent.filter((m) => m.type.startsWith('preview')).length, 0);
});

test('a phone that leaves tells the room it shows nothing', () => {
  const port = createPhonePort();
  const heard = [];
  port.on('message', ({ data }) => heard.push(data));
  const socket = phone();
  port.attach(socket);
  socket.terminate();
  assert.deepEqual(heard, [{ type: 'visible', visible: false }]);
});

test('a phone that connects gets the conversation shown as it stands now', () => {
  const port = createPhonePort();
  const heard = [];
  port.on('message', ({ data }) => heard.push(data));
  port.postMessage({ type: 'ready', current: 'a', transcript: [] });
  port.postMessage({ type: 'sessions', current: 'b' });
  port.attach(phone());
  assert.deepEqual(heard, [{ type: 'open', id: 'b' }]);
});

const song = (index) => ({ title: `Song ${index}`, artist_credit: 'Test Trio', catalog_id: String(900 + index), catalog_url: `https://music.apple.com/us/album/demo/800?i=${900 + index}` });

test('the player gets its answers from a phone that is connected', async () => {
  const port = createPhonePort();
  const player = createWindowPreviewPlayer(port);
  const socket = phone();
  port.attach(socket);
  const asked = player.checkWholeSongs();
  const question = socket.sent.find((m) => m.type === 'preview-capability');
  socket.say({ type: 'whole-songs', canPlay: true, request: question.request });
  assert.equal(await asked, true);
  // A song with no preview reaches the phone by its catalog id.
  player.play([song(1)]);
  const queue = socket.sent.at(-1);
  assert.equal(queue.tracks[0].catalog_id, '901');
  const adding = player.enqueuePreviews([song(2), song(3)]);
  const sent = socket.sent.at(-1);
  assert.deepEqual([sent.type, sent.id, sent.tracks.length], ['preview-enqueue', queue.id, 2]);
  socket.say({ type: 'preview-appended', request: sent.request, id: sent.id, result: 'queued', position: 2, added: [0, 1] });
  assert.equal((await adding).length, 2);
});

test('with the phone away the player is answered at once, and songs wait only with a queue that waits', async () => {
  const port = createPhonePort();
  const player = createWindowPreviewPlayer(port);
  assert.equal(await player.checkWholeSongs(), false);
  const socket = phone();
  port.attach(socket);
  socket.say({ type: 'whole-songs', canPlay: true });
  player.play([song(1)]);
  socket.terminate();
  // The phone has this queue but can't be reached.
  await assert.rejects(player.enqueuePreviews([song(2)]), { code: 'apple_music_queue_changed' });
  // This one waits for the phone, so what is added waits with it.
  player.play([song(3)]);
  assert.equal((await player.enqueuePreviews([song(4), song(5)])).length, 2);
  const again = phone();
  port.attach(again);
  assert.deepEqual(again.sent.filter((m) => m.type.startsWith('preview')).map((m) => [m.type, m.tracks.map((t) => t.title), m.replay]),
    [['preview', ['Song 3'], true], ['preview-enqueue', ['Song 4', 'Song 5'], true]]);
});

test('a room that starts over has the phone connect again, and shows it nothing of the old one', () => {
  const port = createPhonePort();
  port.postMessage({ type: 'ready', current: 'old' });
  port.postMessage({ type: 'on-air', view: {} });
  const before = phone();
  port.attach(before);
  port.renew();
  assert.equal(before.readyState, 3);
  port.postMessage({ type: 'ready', current: 'new' });
  const after = phone();
  port.attach(after);
  assert.deepEqual(after.sent.map((m) => [m.type, m.current]), [['ready', 'new']]);
});
