// ---------------------------------------------------------------------- passwords from a browser
// Chrome, Edge, Brave and Firefox can each export their saved passwords as a CSV file.

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// The logins in an exported file, or null if it isn't one.
function readLogins(text) {
  const rows = parseCsv(text);
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const column = (...names) => head.findIndex((h) => names.includes(h));
  const url = column('url', 'login_uri', 'website'), user = column('username', 'login_username'), password = column('password', 'login_password');
  const name = column('name', 'title'), note = column('note', 'notes');
  if (password < 0 || (url < 0 && user < 0)) return null;
  return rows.map((r) => ({ title: r[name] || '', url: r[url] || '', username: r[user] || '', password: r[password] || '', notes: r[note] || '' }))
    .filter((l) => l.password);
}

// Those not already saved: same site, name and password.
function newLogins(vault, logins) {
  const key = (l) => [siteOf(l.url) || l.url, l.username, l.password].join('\n');
  const have = new Set(vault.allEntries.filter((e) => !e.group.inBin).map(key));
  return logins.filter((l) => !have.has(key(l)) && have.add(key(l)));
}

function importPasswords() {
  const picker = h('input', { type: 'file', accept: '.csv,text/csv', onchange: () => addPasswords(picker.files[0]) });
  picker.click();
}

async function addPasswords(file) {
  const v = S.vault;
  if (!v || !file) return;
  const logins = file.size > 20e6 ? null : readLogins(await file.text());
  if (!logins) { toast('That isn’t a password export. It needs columns for the website, username and password.', { error: true }); return; }
  const added = newLogins(v, logins);
  if (!added.length) { toast('Every password in that file is already saved.'); return; }
  const skipped = logins.length - added.length;
  const count = added.length + (added.length === 1 ? ' password' : ' passwords');
  if (!(await confirmBox({ title: 'Import ' + count + '?', confirmLabel: 'Import', message: (skipped ? skipped + ' already saved will be skipped. ' : '') + 'The file you picked holds your passwords as plain text, so delete it once they are in.' }))) return;
  if (S.vault !== v) return;
  const group = [...v.groups.values()].find((g) => g.name === 'Imported' && !g.inBin);
  const groupId = group ? group.id : v.addGroup(v.root.id, 'Imported');
  v.addEntries(added.map((l) => Object.assign(v.emptyDraft(groupId), l, { title: l.title || siteOf(l.url) || l.url || l.username })));
  refresh();
  if (await saveVault()) toast('Imported ' + count + '. Now delete ' + file.name + '.');
}
