// The Telegram side of the lab: what a person sees in their chats, and what they can do there.
const $ = (id) => document.getElementById(id);
const here = { as: '', chat: 0, thread: undefined, chats: [] };
let context = null;
let drawn = '';
let noticeTimer;

async function call(path, body) {
  const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

function make(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') node.addEventListener(name, value);
    else if (value !== undefined) node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($('notice').hidden = true), 6000);
}

const attempt = (work) => async (event) => {
  event?.preventDefault?.();
  try {
    await work(event);
  } catch (error) {
    notice(error.message);
  }
};

const opened = (url) => `/open?${new URLSearchParams({ as: here.as, url })}`;

function words(message) {
  const node = make('div', { class: 'words' });
  // The stand-in for Telegram has checked this HTML against the tags Telegram allows; the page's policy runs no script in it.
  if (message.html !== undefined) node.innerHTML = message.html;
  else node.textContent = message.text;
  for (const link of node.querySelectorAll('a[href]')) {
    link.title = link.href;
    link.href = opened(link.getAttribute('href'));
    link.target = '_blank';
    link.rel = 'noopener';
  }
  return node;
}

function fileOf({ file }) {
  const address = `/api/file?${new URLSearchParams({ id: file.id, type: file.type })}`;
  if (file.type.startsWith('image/')) return make('img', { src: address, alt: file.name });
  if (file.type.startsWith('audio/')) return make('audio', { src: address, controls: '' });
  return make('a', { href: address, download: file.name }, `${file.name} (${file.size} bytes)`);
}

const button = (message, key) =>
  key.data === undefined
    ? make('a', { href: opened(key.webApp ?? key.url), target: '_blank', rel: 'noopener' }, key.text)
    : make(
        'button',
        {
          type: 'button',
          click: attempt(async () => {
            const { notice: said } = await call('/api/press', { as: here.as, chat: here.chat, id: message.id, data: key.data });
            if (said !== null) notice(said.text);
            await draw();
          }),
        },
        key.text,
      );

function bubble(message, all) {
  const inside = make('div', { class: 'bubble' });
  if (!message.from.bot || here.chat < 0) inside.append(make('div', { class: 'who' }, message.from.name));
  if (message.forwardFrom !== undefined) inside.append(make('div', { class: 'from' }, `Forwarded from ${message.forwardFrom}`));
  const replied = all.find((each) => each.id === message.replyTo);
  if (replied !== undefined) inside.append(make('div', { class: 'quote' }, replied.text));
  if (message.file !== undefined) inside.append(fileOf(message));
  if (message.text !== '') inside.append(words(message));
  if (message.poll !== undefined) {
    message.poll.options.forEach((option, at) => {
      const choose = attempt(async () => {
        await call('/api/vote', { as: here.as, chat: here.chat, id: message.id, option: at });
        await draw();
      });
      inside.append(make('div', { class: 'keys' }, make('button', { type: 'button', click: choose, ...(message.poll.closed ? { disabled: '' } : {}) }, `${option.text} (${option.voters.length})`)));
    });
  }
  const marks = [new Date(message.date * 1000).toLocaleString(), ...(message.edited ? ['edited'] : []), ...(message.pinned ? ['pinned'] : []), ...(message.reaction === undefined ? [] : [message.reaction])];
  inside.append(make('div', { class: 'when' }, marks.join(' · ')));
  const pick = (kind) => () => {
    context = { kind, chat: here.chat, id: message.id };
    $('context-text').textContent = `${kind === 'reply' ? 'Reply to' : 'Forward'}: ${message.text.slice(0, 60)}`;
    $('context').hidden = false;
  };
  return make(
    'article',
    { 'data-id': String(message.id), 'data-from': message.from.bot ? 'bot' : 'person', ...(String(message.from.id) === here.id ? { class: 'mine' } : {}) },
    inside,
    ...(message.buttons.length === 0 ? [] : [make('div', { class: 'keys' }, ...message.buttons.map((row) => make('div', {}, ...row.map((key) => button(message, key)))))]),
    make('div', { class: 'tools' }, make('button', { type: 'button', click: pick('reply') }, 'Reply'), make('button', { type: 'button', click: pick('forward') }, 'Forward')),
  );
}

async function draw() {
  const { as, chat, thread } = here;
  const all = await call(`/api/messages?${new URLSearchParams({ as, chat })}`);
  if (as !== here.as || chat !== here.chat || thread !== here.thread) return;
  const own = here.chats.find((each) => each.chatId === chat).topics.length === 0 ? all : all.filter((message) => message.threadId === thread);
  const now = JSON.stringify([as, chat, thread, own]);
  if (now === drawn) return;
  const box = $('messages');
  const atEnd = drawn === '' || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  drawn = now;
  box.replaceChildren(...own.map((message) => bubble(message, all)));
  if (atEnd) box.scrollTop = box.scrollHeight;
}

function go(chat, thread) {
  Object.assign(here, { chat, thread });
  drawn = '';
  const entry = (title, chatId, topic) =>
    make('button', { type: 'button', ...(topic === undefined ? {} : { class: 'topic' }), 'aria-current': String(chatId === here.chat && topic === here.thread), click: attempt(() => go(chatId, topic)) }, title);
  $('chats').replaceChildren(...here.chats.flatMap((each) => [entry(each.title, each.chatId), ...each.topics.map((topic) => entry(topic.name, each.chatId, topic.id))]));
  location.hash = new URLSearchParams({ as: here.as, chat: String(chat), ...(thread === undefined ? {} : { thread: String(thread) }) });
  return draw();
}

const clear = () => {
  context = null;
  $('context').hidden = true;
};

async function become(person, chat, thread) {
  here.as = person.key;
  here.id = String(person.id);
  here.chats = await call(`/api/chats?as=${person.key}`);
  $('person').value = person.key;
  $('app').href = `/as/${person.key}`;
  clear();
  const known = here.chats.find((each) => each.chatId === chat);
  await go(known === undefined ? person.id : chat, known === undefined ? undefined : thread);
}

async function base64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

$('context-clear').addEventListener('click', clear);
$('write').addEventListener(
  'submit',
  attempt(async () => {
    const file = $('file').files[0];
    const kind = $('voice').checked ? 'voice' : file?.type.startsWith('image/') ? 'photo' : 'document';
    await call('/api/say', {
      as: here.as,
      chat: here.chat,
      text: $('text').value,
      thread: here.thread,
      ...(context?.kind === 'reply' && context.chat === here.chat ? { replyTo: context.id } : {}),
      ...(context?.kind === 'forward' ? { forward: { chat: context.chat, id: context.id } } : {}),
      ...(file === undefined ? {} : { file: { kind, name: file.name, type: file.type || 'application/octet-stream', base64: await base64(file) } }),
    });
    $('write').reset();
    clear();
    $('messages').scrollTop = $('messages').scrollHeight;
    await draw();
  }),
);
$('text').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  $('write').requestSubmit();
});

const people = await call('/api/people');
$('person').append(...people.map((person) => make('option', { value: person.key }, `${person.name} · ${person.role} · ${person.country}`)));
$('person').addEventListener('change', attempt(() => become(people.find((person) => person.key === $('person').value))));
const start = new URLSearchParams(location.hash.slice(1));
await become(people.find((person) => person.key === start.get('as')) ?? people[0], Number(start.get('chat')), start.has('thread') ? Number(start.get('thread')) : undefined);
// The page asks again after each answer, so a slow lab is never asked twice at once.
const follow = async () => {
  await draw().catch((error) => notice(error.message));
  setTimeout(follow, 1000);
};
void follow();
