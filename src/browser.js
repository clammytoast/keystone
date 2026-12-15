/* ===================================================================== Browser connection
 * What a paired browser may ask of the open vault (see docs/browser-connection.md). The host has already checked
 * who is asking; this decides what they get. Passwords leave one at a time, only for the site their entry names.
 */
'use strict';

// The site an address belongs to: its host (and port, if unusual), ignoring a leading "www.".
function siteOf(address) {
  try {
    const u = new URL(/:\/\//.test(address) ? address : 'https://' + address);
    return /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, '') : '';
  } catch (e) { return ''; }
}

function entriesFor(vault, page) {
  if (!/^https:\/\//i.test(page)) return [];                       // secure pages only
  const site = siteOf(page);
  return site ? vault.allEntries.filter((e) => !e.group.inBin && e.url && siteOf(e.url) === site) : [];
}

async function answerBrowser(request) {
  const v = S.vault;
  if (!v || S.locking) return { locked: true };
  const page = String(request.url || ''), found = entriesFor(v, page);
  if (request.type === 'logins') return { logins: found.map((e) => ({ id: e.id, title: e.title, username: e.username })) };
  if (request.type === 'fill') {
    const e = found.find((x) => x.id === request.id);
    return e ? { username: e.username, password: e.password } : { error: 'That login isn’t for this site.' };
  }
  if (request.type === 'save') {
    let username = String(request.username || ''), known = found.find((e) => e.username === username);
    const password = String(request.password || '');
    if (!password || !/^https:\/\//i.test(page)) return { error: 'There is nothing to save.' };
    if (S.editing) return { error: 'Finish editing in Keystone first, then save again.' };
    // With no username to go by, a password already kept for this site is the same login.
    if (found.some((e) => e.password === password && (!username || e.username === username))) return { saved: true };
    const site = siteOf(page);
    if (username && known) {
      if (!(await confirmBox({ title: 'Update this password?', message: 'Your browser sent a new password for ' + site + ' (' + username + '). The old one stays in the entry’s history.', confirmLabel: 'Update' }))) return { saved: false };
    } else {
      // Sign-ins that ask for the name on one screen and the password on the next often leave the browser without it.
      username = await promptBox({
        title: 'Save this login?', label: 'Username or email', value: username, optional: true, confirmLabel: 'Save',
        message: 'Your browser wants to save a login for ' + site + '.' + (found.length ? ' A username already saved for this site gets the new password, and keeps the old one in its history.' : ''),
      });
      if (username === null) return { saved: false };
      known = found.find((e) => e.username === username);
    }
    if (S.vault !== v) return { saved: false };
    if (known) v.updateEntry(known.id, Object.assign(v.draftOf(known), { password }));
    else v.addEntry(Object.assign(v.emptyDraft(), { title: site, username, password, url: 'https://' + new URL(page).host }));
    refresh();
    return { saved: await saveVault() };
  }
  if (request.type === 'new') return newPassword(v, page, found, String(request.username || ''), Number(request.max) || 0);
  return { error: 'Unknown request.' };
}

// A new account: makes a password with the generator's settings, saves it, and only then hands it over. The user has
// already chosen this in the browser, so a new entry needs no question. An existing one is never replaced without one.
async function newPassword(v, page, found, username, max) {
  if (!/^https:\/\//i.test(page)) return { error: 'Passwords are only made for secure pages.' };
  if (S.editing) return { error: 'Finish editing in Keystone first, then try again.' };
  const site = siteOf(page);
  if (!username) {
    attention();
    username = await promptBox({ title: 'New password for ' + site, label: 'Username or email', optional: true, confirmLabel: 'Save', message: 'Keystone will make a strong password and save it with this name.' });
    if (username === null) return { saved: false };
  }
  const known = username && found.find((e) => e.username === username);
  if (known) {
    attention();
    if (!(await confirmBox({ title: 'Replace this password?', message: 'Keystone already has a login for ' + site + ' (' + username + '). A new password takes its place, and the old one stays in the entry’s history.', confirmLabel: 'Replace' }))) return { saved: false };
  }
  if (S.vault !== v) return { saved: false };
  const password = Util.generatePassword(Object.assign({}, S.set.gen, max > 0 && max < S.set.gen.length ? { length: max } : null));
  let added = null;
  if (known) v.updateEntry(known.id, Object.assign(v.draftOf(known), { password }));
  else added = v.addEntry(Object.assign(v.emptyDraft(), { title: site, username, password, url: 'https://' + new URL(page).host }));
  refresh();
  if (!S.backupDone && S.set.backupMode === 'ask') attention();     // the first save of a session asks about a backup
  if (await saveVault()) return { password };
  // Nothing is filled, so nothing should stay changed either.
  if (added) v.deleteEntry(added); else v.restoreVersion(known.id, 0);
  refresh();
  return { error: 'Keystone couldn’t save, so no password was filled in.' };
}

// Brings Keystone forward when it has something to ask.
function attention() { if (host) host.call('browserAttention').catch(() => {}); }

// Turns the connection on or off in the host.
function setBrowserLink(on) { if (host) host.call('browserEnable', { on }).catch(() => {}); }

// Drops the pairing key, so a browser has to pair again with a new code.
function forgetBrowser() {
  host.call('browserForget').then(() => toast('Paired browser forgotten'), () => toast('Keystone couldn’t forget the browser', { error: true }));
}

function watchBrowser() {
  host.on('browserRequest', async ({ rid, request }) => {
    let reply;
    try { reply = await answerBrowser(request || {}); } catch (e) { reply = { error: 'Keystone could not do that.' }; }
    host.call('browserReply', { rid, reply }).catch(() => {});
  });
  if (S.set.browser) setBrowserLink(true);
}
