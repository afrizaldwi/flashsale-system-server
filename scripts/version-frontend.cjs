'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname,'../frontend');
const manifest = path.join(root,'asset-manifest.sha256');
const rows = fs.readFileSync(manifest,'utf8').trim().split(/\r?\n/).filter(line => !line.includes(' bundle/'));
const bundles = new Map();
for (const html of ['index.html','monitor.html']) {
  const file = path.join(root,html);
  const updated = fs.readFileSync(file,'utf8').replace(/(href|src)="\/(?:assets\/bundle\/)?([a-z-]+)(?:\.[0-9a-f]{16})?\.(css|js)"/g, (_, attr, name, ext) => {
    const filename=name+'.'+ext;
    const source = fs.existsSync(path.join(root,'release',filename)) ? 'release/'+filename : filename;
    const hash = createHash('sha256').update(fs.readFileSync(path.join(root,source))).digest('hex');
    const key = 'bundle/'+name+'.'+hash.slice(0,16)+'.'+ext;
    bundles.set(source,[hash,source,key].join(' '));
    return attr+'="/assets/'+key+'"';
  });
  fs.writeFileSync(path.join(root,'release',html),updated);
}
fs.writeFileSync(manifest,[...rows,...bundles.values()].join('\n')+'\n');
