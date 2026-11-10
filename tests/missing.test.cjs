const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const translation = fs.readFileSync(path.join(__dirname, '../my_translate.user.js'), 'utf8');
const exporter = fs.readFileSync(path.join(__dirname, '../snapshot-export.user.js'), 'utf8');
const key = 'my_translate:missing';
const tick = dom => new Promise(resolve => dom.window.setTimeout(resolve, 0));
const create = (html, route) => new JSDOM(html, {
    url: `https://greencloudvps.com/billing/${route}`, runScripts: 'outside-only',
});
const stored = dom => JSON.parse(dom.window.localStorage.getItem(key) || '[]');

test('收集范围内词库没有的界面文字，附带页面和位置线索', async () => {
    const dom = create(`<section id="main-menu"><a>Services</a><a>Brand New Menu</a></section>
        <section id="main-body"><div id="panel"><h3 class="panel-title big">Upgrade Options</h3></div>
        <input name="q" value="typed by user" placeholder="Find a server">
        <p>Upgrade Options</p></section>`, 'clientarea.php?action=productdetails&id=123');
    dom.window.eval(translation);
    assert.deepEqual(stored(dom), [
        { text: 'Brand New Menu', kind: 'text', page: '/billing/clientarea.php?action=productdetails&id=…', at: '#main-menu a' },
        { text: 'Upgrade Options', kind: 'text', page: '/billing/clientarea.php?action=productdetails&id=…', at: '#panel h3.panel-title.big' },
        { text: 'Find a server', kind: 'placeholder', page: '/billing/clientarea.php?action=productdetails&id=…', at: '#main-body input' },
    ]);
    assert.equal(dom.window.document.querySelector('#main-menu a').textContent, '服务');
    const added = dom.window.document.createElement('button');
    added.textContent = 'Reinstall System';
    dom.window.document.querySelector('#main-body').append(added);
    await tick(dom);
    assert.deepEqual(stored(dom).map(entry => entry.text), ['Brand New Menu', 'Upgrade Options', 'Find a server', 'Reinstall System']);
    dom.window.close();
});

test('不收集数据区域、表格正文、下拉选项、输入内容、范围外文字和疑似隐私', () => {
    const dom = create(`<div id="extension">Other Extension Text</div><section id="main-body">
        <span class="price">Custom Price Text</span><div class="div-service-name">My Private Server</div>
        <table><thead><tr><th>Brand New Column</th></tr></thead><tbody><tr><td>Customer Row Data</td></tr></tbody></table>
        <select name="plan"><option value="1">Plan Option Text</option></select>
        <textarea>Typed Message</textarea><input name="note" value="Typed Value"><code>Some Code</code>
        <p>alice@example.invalid wrote</p><p>Server 192.0.2.10 online</p><p>Order 1234567 placed</p>
        <p>已经是中文</p><p>42</p><p>Active</p></section>`, 'clientarea.php');
    dom.window.eval(translation);
    assert.deepEqual(stored(dom).map(entry => entry.text), ['Brand New Column']);
    dom.window.close();
});

test('路径中的编号和复杂参数值不写入页面线索，重复文字只记一次，数量有上限', () => {
    const dom = create(`<section id="main-body">${'<p>Repeated Text</p>'.repeat(3)}${Array.from({ length: 520 }, (_, i) =>
        `<p>Label ${'abcdefghij'[Math.floor(i / 100) % 10]}${'abcdefghij'[Math.floor(i / 10) % 10]}${'abcdefghij'[i % 10]}</p>`).join('')}</section>`,
    'viewinvoice/98765/items?token=AbC123xyz&view=summary');
    dom.window.eval(translation);
    const entries = stored(dom);
    assert.equal(entries.length, 500);
    assert.equal(entries.filter(entry => entry.text === 'Repeated Text').length, 1);
    assert.equal(entries[0].page, '/billing/viewinvoice/…/items?token=…&view=summary');
    dom.window.close();
});

test('其他域名不收集；存储不可用时翻译照常工作', () => {
    const other = new JSDOM('<section id="main-body"><p>Some Text</p></section>', { url: 'https://example.invalid/billing/', runScripts: 'outside-only' });
    other.window.eval(translation);
    assert.equal(other.window.localStorage.getItem(key), null);
    other.window.close();

    const dom = create('<section id="main-body"><p>Active</p><p>Unknown Label</p></section>', 'clientarea.php');
    dom.window.Storage.prototype.setItem = () => { throw new Error('quota'); };
    dom.window.eval(translation);
    assert.equal(dom.window.document.querySelector('p').textContent, '使用中');
    dom.window.close();
});

function withExporter(html, route) {
    const dom = create(html, route);
    const downloads = [], alerts = [];
    let exportMissing, content;
    dom.window.GM_registerMenuCommand = (label, action) => { if (label.includes('导出未翻译文字')) exportMissing = action; };
    dom.window.Blob = class { constructor(parts) { content = parts.join(''); } };
    dom.window.URL.createObjectURL = () => 'blob:missing';
    dom.window.URL.revokeObjectURL = () => {};
    dom.window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
    dom.window.alert = message => alerts.push(message);
    dom.window.eval(translation);
    dom.window.eval(exporter);
    return { dom, downloads, alerts, exportMissing: () => exportMissing(), content: () => content };
}

test('导出未翻译文字：下载 JSON、过滤已识别的隐私值并清空记录', () => {
    const { dom, downloads, alerts, exportMissing, content } = withExporter(`<section id="main-menu"><li id="Secondary_Navbar-Account"><a>Hello, Alice Example!</a></li></section>
        <section id="main-body"><h2>Upgrade Options</h2><p>Account of Alice Example</p><button>Reinstall System</button></section>`, 'clientarea.php?action=productdetails');
    const before = dom.window.document.body.innerHTML;
    assert.equal(stored(dom).length, 3);
    exportMissing();
    assert.equal(downloads.length, 1);
    assert.match(downloads[0], /^greencloudvps\.com-missing-\d+\.json$/);
    const file = JSON.parse(content());
    assert.equal(file.site, 'https://greencloudvps.com');
    assert.deepEqual(file.missing.map(entry => entry.text), ['Upgrade Options', 'Reinstall System']);
    assert.ok(!content().includes('Alice'));
    assert.equal(dom.window.localStorage.getItem(key), null);
    assert.equal(dom.window.document.body.innerHTML, before);
    exportMissing();
    assert.equal(downloads.length, 1);
    assert.equal(alerts.length, 1);
    dom.window.close();
});

test('导出未翻译文字：记录损坏或为空时只提示，不下载', () => {
    const { dom, downloads, alerts, exportMissing } = withExporter('<section id="main-body"><p>Active</p></section>', 'clientarea.php');
    dom.window.localStorage.setItem(key, '{broken');
    exportMissing();
    dom.window.localStorage.setItem(key, '{"not":"a list"}');
    exportMissing();
    assert.equal(downloads.length, 0);
    assert.equal(alerts.length, 2);
    dom.window.close();
});
