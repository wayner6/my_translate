// 各站点共用的翻译引擎：站点只提供范围、词库和少量规则，遍历、匹配和动态监听都在这里。
const siteKit = (() => {
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    // 任何站点都不翻译的区域。没有显式 value 的 option 以文字作为提交值，必须保留原文。
    const neverTranslated = 'script, style, noscript, textarea, option:not([value]), pre, code, [contenteditable]:not([contenteditable="false"]), .notranslate, [translate="no"]';
    const unnamedButtons = 'input[type="submit"]:not([name]), input[type="button"]:not([name]), input[type="reset"]:not([name])';
    const namedSubmits = 'input[type="submit"][name]';

    // 合并同一批变动；范围外的节点只检查其中新出现的翻译区域，不逐个遍历文字。
    function observe(scope, translate, attributeFilter) {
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

        function translateText(node) {
            const parent = node.parentElement;
            if (!parent) return;
            const original = normalize(node.data);
            // 先查词库：绝大多数文字不在词库中，不必再做选择器判断。
            const translated = original && lookup(original, parent);
            if (!translated || translated === original || !allowed(parent, true)) return;
            // 只替换首尾空白之间的文字，保留原有缩进和换行。
            translationState.text(node, node.data.replace(/\S(?:[\s\S]*\S)?/, () => translated));
        }

        function translateElement(element) {
            for (const name of attributes) {
                const original = normalize(element.getAttribute(name) || '');
                const translated = original && lookup(original, element, name);
                if (translated && allowed(element)) translationState.attribute(element, name, translated);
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
        observe(scope, translate, [...attributes, 'value']);
    }

    return { normalize, start };
})();
