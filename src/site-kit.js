// 各站点共用的翻译引擎：站点只提供范围、词库和少量规则，遍历、匹配和动态监听都在这里。
const siteKit = (() => {
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    // 任何站点都不翻译的区域。没有显式 value 的 option 以文字作为提交值，必须保留原文。
    const neverTranslated = 'script, style, noscript, textarea, option:not([value]), pre, code, [contenteditable]:not([contenteditable="false"]), .notranslate, [translate="no"]';
    const unnamedButtons = 'input[type="submit"]:not([name]), input[type="button"]:not([name]), input[type="reset"]:not([name])';
    const namedSubmits = 'input[type="submit"][name]';
    // 未翻译的界面文字记在本站的 localStorage 里，由导出脚本取走；不上传，也不记录输入内容。
    const missingKey = 'my_translate:missing';
    const missingLimit = 500;
    // 像界面文字才收集：有连续字母、还不是中文，且不含邮箱、IP 或长数字。
    const collectable = text => text.length <= 300 && /\p{L}{2}/u.test(text) && !/[\u3400-\u9fff]/.test(text)
        && !/@|\d{5}|(?:\d{1,3}\.){3}\d{1,3}/.test(text);

    // 页面线索只保留路径和参数名；参数值是简单单词才保留，编号和令牌一律隐藏。
    function describePage() {
        const path = location.pathname.replace(/\/\d+(?=\/|$)/g, '/…');
        const params = [...new URLSearchParams(location.search)].map(([key, value]) => `${key}=${/^[a-z_-]{1,30}$/i.test(value) ? value : '…'}`);
        return params.length ? `${path}?${params.join('&')}` : path;
    }

    // 位置线索：所在元素的标签、id 和类名，以及最近一个带 id 的祖先。
    function describeElement(element) {
        const own = element.localName + (element.id ? `#${element.id}` : '') + [...element.classList].slice(0, 3).map(name => `.${name}`).join('');
        const anchor = element.id ? null : element.parentElement?.closest('[id]');
        return anchor ? `#${anchor.id} ${own}` : own;
    }

    // 合并同一批变动；范围外的节点只检查其中新出现的翻译区域，不逐个遍历文字。
    function observe(scope, translate, attributeFilter, done) {
        new MutationObserver(records => {
            const pending = new Set();
            for (const record of records) {
                if (record.type === 'childList') for (const node of record.addedNodes) pending.add(node);
                else pending.add(record.target);
            }
            for (const node of pending) {
                if (!node.isConnected) continue;
                const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
                if (!element) continue;
                if (element.closest(scope)) translate(node);
                else if (node === element) for (const root of element.querySelectorAll(scope)) translate(root);
            }
            done();
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
    }

    // site.scope      允许翻译的区域（选择器）
    // site.skipped    站点自己的数据区域，整块不翻译
    // site.data       [{ within, except }]：within 内的文字只有位于 except 中才翻译，属性不受影响
    // site.eligible   可选，element => boolean，用于选择器表达不了的规则
    // site.terms      全站词库，在 scope 内的任何页面生效
    // site.scoped     [{ page, within, terms }]：只在某个页面或区域才成立的译法，优先于全站词库
    // site.patterns   [{ page, within, attribute, match, replace }]：含变量的句子，只替换固定部分
    // page 是站点根据网址算出的布尔值，省略表示所有页面。
    // 需要保持原样的词（如产品名）可以写成译文与原文相同，这样就不会被当作未翻译文字收集。
    function start(site) {
        const { scope, data = [], eligible, attributes = ['title', 'placeholder', 'aria-label'], namedSubmitHints = false } = site;
        const skipped = site.skipped ? `${neverTranslated}, ${site.skipped}` : neverTranslated;
        const terms = new Map(Object.entries(site.terms));
        const scoped = (site.scoped || []).filter(entry => entry.page !== false)
            .map(entry => ({ within: entry.within, terms: new Map(Object.entries(entry.terms)) }));
        const patterns = (site.patterns || []).filter(entry => entry.page !== false);
        const word = text => terms.get(text);
        const marked = [...attributes.map(name => `[${name}]`), unnamedButtons, namedSubmits].join(', ');

        function lookup(text, element, attribute) {
            for (const entry of scoped) {
                const translated = entry.terms.get(text);
                if (translated && (!entry.within || element.closest(entry.within))) return translated;
            }
            const translated = terms.get(text);
            if (translated) return translated;
            for (const pattern of patterns) {
                if (pattern.attribute !== attribute) continue;
                const match = pattern.match.exec(text);
                if (match && (!pattern.within || element.closest(pattern.within))) return pattern.replace(match, word);
            }
            return undefined;
        }

        function allowed(element, isText) {
            if (!element.closest(scope) || element.closest(skipped)) return false;
            if (isText && data.some(rule => element.closest(rule.within) && !(rule.except && element.closest(rule.except)))) return false;
            return !eligible || eligible(element);
        }

        const page = describePage();
        const seen = new Set();
        let fresh = [];

        // 记录范围内、可翻译位置上词库没有的文字。表格正文和下拉选项多为数据，不收集。
        function collect(text, element, kind) {
            if (seen.has(text) || !collectable(text)) return;
            seen.add(text);
            if (element.closest('tbody, option') || !allowed(element, kind === 'text')) return;
            fresh.push({ text, kind, page, at: describeElement(element) });
        }

        function flush() {
            if (!fresh.length) return;
            const added = fresh;
            fresh = [];
            try {
                const parsed = JSON.parse(localStorage.getItem(missingKey) || '[]');
                const stored = Array.isArray(parsed) ? parsed : [];
                const known = new Set(stored.map(entry => entry.text));
                for (const entry of added) if (stored.length < missingLimit && !known.has(entry.text)) stored.push(entry);
                localStorage.setItem(missingKey, JSON.stringify(stored));
            } catch { /* 存储不可用时放弃收集，不影响翻译。 */ }
        }

        function translateText(node) {
            const parent = node.parentElement;
            if (!parent) return;
            const original = normalize(node.data);
            if (!original) return;
            // 先查词库：绝大多数文字不在词库中，不必再做选择器判断。
            const translated = lookup(original, parent);
            if (!translated) { collect(original, parent, 'text'); return; }
            if (translated === original || !allowed(parent, true)) return;
            // 只替换首尾空白之间的文字，保留原有缩进和换行。
            translationState.text(node, node.data.replace(/\S(?:[\s\S]*\S)?/, () => translated));
        }

        function translateElement(element) {
            for (const name of attributes) {
                const original = normalize(element.getAttribute(name) || '');
                if (!original) continue;
                const translated = lookup(original, element, name);
                if (translated && allowed(element)) translationState.attribute(element, name, translated);
                else if (!translated && name === 'placeholder') collect(original, element, name);
            }
            const button = element.matches(unnamedButtons);
            if (!button && !(namedSubmitHints && element.matches(namedSubmits))) return;
            const translated = lookup(normalize(element.value), element, 'value');
            if (!translated || !allowed(element)) return;
            if (button) translationState.attribute(element, 'value', translated);
            // 具名提交按钮的 value 会参与提交，只增加中文提示，不改变业务值。
            else for (const name of ['title', 'aria-label']) {
                if (!element.hasAttribute(name)) translationState.attribute(element, name, translated);
            }
        }

        function translate(root) {
            if (root.nodeType === Node.TEXT_NODE) { translateText(root); return; }
            if (root.nodeType !== Node.ELEMENT_NODE || root.closest(skipped)) return;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) translateText(walker.currentNode);
            if (root.matches(marked)) translateElement(root);
            for (const element of root.querySelectorAll(marked)) translateElement(element);
        }

        // 只处理站点自身的区域，不扫描其他扩展注入的界面。
        for (const root of document.querySelectorAll(scope)) translate(root);
        flush();
        observe(scope, translate, [...attributes, 'value'], flush);
    }

    return { normalize, start };
})();
