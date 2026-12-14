// node tests/import.js: reading the files browsers export.
const assert = require('assert');
const src = require('fs').readFileSync(__dirname + '/../src/import.js', 'utf8');
const { readLogins, newLogins } = new Function('siteOf', src + 'return { readLogins, newLogins };')((u) => u.replace(/^https:\/\/(www\.)?/, '').split('/')[0]);
const chrome = '﻿name,url,username,password,note\r\nShop,https://shop.test/in,ann@x.test,"a,b""c",\r\n"Two\nlines",https://b.test,bo,pw,"n, one"\r\nNo password,https://c.test,cy,,\r\n';
const got = readLogins(chrome);
assert.deepStrictEqual(got.map((l) => [l.title, l.username, l.password, l.notes]), [['Shop', 'ann@x.test', 'a,b"c', ''], ['Two\nlines', 'bo', 'pw', 'n, one']]);
const firefox = readLogins('"url","username","password","httpRealm"\n"https://www.shop.test","ann@x.test","a,b""c",""');
assert.strictEqual(firefox[0].url, 'https://www.shop.test');
assert.strictEqual(readLogins('a,b\n1,2'), null);
const vault = { allEntries: [{ url: 'https://shop.test', username: 'ann@x.test', password: 'a,b"c', group: {} }] };
assert.deepStrictEqual(newLogins(vault, got.concat(got)).map((l) => l.username), ['bo']);
console.log('import: ok');
