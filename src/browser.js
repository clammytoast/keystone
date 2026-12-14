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
    const username = String(request.username || ''), password = String(request.password || '');
    if (!password || !/^https:\/\//i.test(page)) return { error: 'There is nothing to save.' };
    if (S.editing) return { error: 'Finish editing in Keystone first, then save again.' };
    const known = found.find((e) => e.username === username);
    if (known && known.password === password) return { saved: true };
    const site = siteOf(page);
    const yes = await confirmBox({
      title: known ? 'Update this password?' : 'Save this login?',
      message: (known ? 'Your browser sent a new password for ' : 'Your browser wants to add a login for ') + site + (username ? ' (' + username + ').' : '.') + (known ? ' The old one stays in the entry’s history.' : ''),
      confirmLabel: known ? 'Update' : 'Save',
    });
    if (!yes || S.vault !== v) return { saved: false };
    if (known) v.updateEntry(known.id, Object.assign(v.draftOf(known), { password }));
    else v.addEntry(Object.assign(v.emptyDraft(), { title: site, username, password, url: 'https://' + new URL(page).host }));
    refresh();
    return { saved: await saveVault() };
  }
  return { error: 'Unknown request.' };
}

// Turns the connection on or off in the host.
function setBrowserLink(on) { if (host) host.call('browserEnable', { on }).catch(() => {}); }

function watchBrowser() {
  host.on('browserRequest', async ({ rid, request }) => {
    let reply;
    try { reply = await answerBrowser(request || {}); } catch (e) { reply = { error: 'Keystone could not do that.' }; }
    host.call('browserReply', { rid, reply }).catch(() => {});
  });
  if (S.set.browser) setBrowserLink(true);
}
