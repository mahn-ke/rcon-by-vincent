const $ = (selector) => document.querySelector(selector);
let state = { keys: [], audit: [] };

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/admin${path}`, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 401) {
    location.href = '/admin/login';
    throw new Error('Signing in again…');
  }
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

const formatTime = (time) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function row(...cells) {
  const tr = document.createElement('tr');
  for (const cell of cells) {
    const td = document.createElement('td');
    td.append(cell ?? '');
    tr.append(td);
  }
  return tr;
}

function emptyRow(text, columns) {
  const tr = row(text);
  tr.firstChild.colSpan = columns;
  tr.firstChild.className = 'empty';
  return tr;
}

const actions = {
  key_added: () => 'Key created',
  key_removed: () => 'Key removed',
  player_added: ({ player, status }) => ({
    done: `${player} added`,
    failed: `${player}: adding failed`,
    pending: `${player}: adding did not finish`
  })[status]
};

function renderAudit() {
  const search = $('#filter').value.trim().toLowerCase();
  const entries = state.audit.filter((entry) =>
    (!$('#players-only').checked || entry.event === 'player_added') &&
    `${entry.player ?? ''} ${entry.keyName}`.toLowerCase().includes(search));
  $('#audit').replaceChildren(...entries.map((entry) => {
    const tr = row(formatTime(entry.at), actions[entry.event](entry), entry.keyName, entry.admin);
    if (entry.status !== 'done') tr.children[1].className = 'failed';
    if (entry.playerUuid) tr.children[1].title = entry.playerUuid;
    return tr;
  }));
  if (!entries.length) $('#audit').append(emptyRow(search ? 'No matches.' : 'Nobody has been added yet.', 4));
}

function renderKeys() {
  $('#keys').replaceChildren(...state.keys.map((key) => {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove the key for ${key.name}`);
    remove.addEventListener('click', () => {
      if (!confirm(`Remove the key for ${key.name}? It stops working right away. Players it added stay.`)) return;
      run(async () => {
        await api(`/api/keys/${key.id}`, { method: 'DELETE' });
        $('#new-key').hidden = true;
        await load();
      }, remove);
    });
    const tr = row(key.name, formatTime(key.createdAt), String(key.players), remove);
    tr.lastChild.className = 'action';
    return tr;
  }));
  if (!state.keys.length) $('#keys').append(emptyRow('No keys yet, so nobody can add themselves.', 4));
}

async function load() {
  state = await api('/api/state');
  $('#user').textContent = state.user;
  renderKeys();
  renderAudit();
}

async function run(action, button) {
  $('#error').hidden = true;
  if (button) button.disabled = true;
  try {
    await action();
  } catch (error) {
    $('#error').textContent = error.message;
    $('#error').hidden = false;
  } finally {
    if (button) button.disabled = false;
  }
}

$('#key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  run(async () => {
    const key = await api('/api/keys', { method: 'POST', body: { name: form.elements.name.value } });
    $('#new-key-name').textContent = key.name;
    $('#new-key-secret').textContent = key.secret;
    $('#copy').textContent = 'Copy';
    $('#new-key').hidden = false;
    form.reset();
    await load();
  }, form.querySelector('button'));
});
$('#copy').addEventListener('click', () => run(async () => {
  await navigator.clipboard.writeText($('#new-key-secret').textContent);
  $('#copy').textContent = 'Copied';
}));
$('#filter').addEventListener('input', renderAudit);
$('#players-only').addEventListener('change', renderAudit);
$('#logout').addEventListener('click', () => run(async () => {
  await api('/logout', { method: 'POST' });
  location.href = '/';
}));
run(load);
