const { deflateRawSync } = require('node:zlib');
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const locals = [], central = []; let offset = 0;
  for (const [name, value, stored = false] of entries) {
    const filename = Buffer.from(name), data = Buffer.from(value);
    const compressed = stored ? data : deflateRawSync(data), method = stored ? 0 : 8;
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x800, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(data), 16); entry.writeUInt32LE(compressed.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(filename.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, filename, compressed); central.push(entry, filename); offset += local.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function contents(version = 3) {
  const identifier = `urn:uuid:library-hm-generated-${version}`;
  const xhtml = (title, text) => `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title><link rel="stylesheet" href="../style.css"/></head><body><h1>${title}</h1><img alt="测试插图" src="../images/sample.svg"/>${text}</body></html>`;
  const paragraphs = prefix => Array.from({ length: 160 }, (_, i) => `<p id="p${i}">${prefix}第 ${i + 1} 段。这是为 Library-HM 阅读验收编写的原创测试文字，用于观察字号、主题、滚动和阅读位置恢复。调整窗口和字号后，仍应定位到正在阅读的这段内容。</p>`).join('');
  return new Map([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['OPS/package.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${identifier}</dc:identifier><dc:title>EPUB ${version} 阅读验收</dc:title><dc:language>zh-CN</dc:language></metadata><manifest><item id="one" href="text/first.xhtml" media-type="application/xhtml+xml"/><item id="two" href="text/second.xhtml" media-type="application/xhtml+xml"/><item id="three" href="text/%E7%AC%AC%E4%B8%89%E7%AB%A0.xhtml" media-type="application/xhtml+xml"/><item id="style" href="style.css" media-type="text/css"/><item id="image" href="images/sample.svg" media-type="image/svg+xml"/>${version === 3 ? '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' : '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'}</manifest><spine${version === 2 ? ' toc="ncx"' : ''}><itemref idref="one"/><itemref idref="two"/><itemref idref="three"/></spine></package>`],
    ['OPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="text/first.xhtml">第一章 开始阅读</a></li><li><a href="text/second.xhtml">第二章 调整视图</a><ol><li><a href="text/second.xhtml#p80">第二章中段</a></li></ol></li><li><a href="text/%E7%AC%AC%E4%B8%89%E7%AB%A0.xhtml">第三章 结束</a></li></ol></nav></body></html>'],
    ['OPS/toc.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${identifier}"/><meta name="dtb:depth" content="2"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>EPUB ${version} 阅读验收</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>第一章 开始阅读</text></navLabel><content src="text/first.xhtml"/></navPoint><navPoint id="n2" playOrder="2"><navLabel><text>第二章 调整视图</text></navLabel><content src="text/second.xhtml"/><navPoint id="n21" playOrder="3"><navLabel><text>第二章中段</text></navLabel><content src="text/second.xhtml#p80"/></navPoint></navPoint><navPoint id="n3" playOrder="4"><navLabel><text>第三章 结束</text></navLabel><content src="text/%E7%AC%AC%E4%B8%89%E7%AB%A0.xhtml"/></navPoint></navMap></ncx>`],
    ['OPS/text/first.xhtml', xhtml('第一章 开始阅读', paragraphs('第一章：'))],
    ['OPS/text/second.xhtml', xhtml('第二章 调整视图', paragraphs('第二章：'))],
    ['OPS/text/第三章.xhtml', xhtml('第三章 结束', '<p>这是最后一章。本页没有长滚动区域，前后章节按钮仍应正确反映边界。</p>')],
    ['OPS/style.css', 'body{font-family:serif}h1{color:#305b80}p{text-indent:2em}img{width:240px;display:block;margin:1em auto}'],
    ['OPS/images/sample.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect width="300" height="120" rx="14" fill="#c5d9db"/><circle cx="85" cy="60" r="30" fill="#496e83"/><path d="M145 85 L185 30 L230 85Z" fill="#6b917a"/></svg>']
  ]);
}
function makeEpub(version = 3, modify = () => {}) {
  const files = contents(version); modify(files);
  return zip(Array.from(files, ([name, data]) => [name, data, name === 'mimetype']));
}
module.exports = { zip, contents, makeEpub, crc32 };
