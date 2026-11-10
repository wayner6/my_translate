// ==UserScript==
// @name         my_translate
// @namespace    local.my-translate
// @version      0.10.0
// @description  指定网站界面的本地简体中文汉化，按站点选择规则，保留用户数据及产品名称。
// @homepageURL  https://github.com/wayner6/my_translate
// @supportURL   https://github.com/wayner6/my_translate/issues
// @downloadURL  https://raw.githubusercontent.com/wayner6/my_translate/main/my_translate.user.js
// @updateURL    https://raw.githubusercontent.com/wayner6/my_translate/main/my_translate.user.js
// @match        https://www.customercontrolpanel.de/*
// @match        https://greencloudvps.com/billing/*
// @run-at       document-end
// @grant        none
// @noframes
// ==/UserScript==

// 由 scripts/build.cjs 自动生成，请修改 src/ 中的源码。

(() => {
'use strict';
// 只记录本脚本修改过的界面文案，不记录用户输入。
const translationState = (() => {
    const texts = new WeakMap();
    const attributes = new WeakMap();
    let depth = 0;
    let pending = [];

    function text(node, value) {
        if (depth || node.data === value) return;
        const previous = texts.get(node);
        texts.set(node, {
            original: previous && node.data === previous.translated ? previous.original : node.data,
            translated: value,
        });
        node.data = value;
    }

    function attribute(element, name, value) {
        if (depth || element.getAttribute(name) === value) return;
        let records = attributes.get(element);
        if (!records) { records = new Map(); attributes.set(element, records); }
        const previous = records.get(name);
        const current = element.getAttribute(name);
        records.set(name, {
            original: previous && current === previous.translated ? previous.original : current,
            translated: value,
        });
        element.setAttribute(name, value);
    }

    function setAttribute(element, name, value) {
        if (value === null) element.removeAttribute(name);
        else element.setAttribute(name, value);
    }

    document.addEventListener('my_translate:export-start', () => {
        if (depth++ > 0) return;
        pending = [];
        const root = document.body || document.documentElement;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const record = texts.get(node);
            if (record && node.data === record.translated) {
                pending.push({ node, record });
                node.data = record.original;
            }
        }
        for (const element of [root, ...root.querySelectorAll('*')]) {
            const records = attributes.get(element);
            if (!records) continue;
            for (const [name, record] of records) {
                if (element.getAttribute(name) !== record.translated) continue;
                pending.push({ node: element, name, record });
                setAttribute(element, name, record.original);
            }
        }
    });

    document.addEventListener('my_translate:export-end', () => {
        if (!depth || --depth > 0) return;
        for (const { node, name, record } of pending) {
            if (!node.isConnected) continue;
            if (name) {
                if (node.getAttribute(name) === record.original) setAttribute(node, name, record.translated);
            } else if (node.data === record.original) node.data = record.translated;
        }
        pending = [];
    });

    return { text, attribute };
})();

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

// netcup CCP
(() => {
    'use strict';
    if (location.origin !== 'https://www.customercontrolpanel.de') return;

    // 全站词库：在翻译范围内的任何页面都生效。只在个别页面成立的译法放到下面的 scoped。
    const terms = {
        // 导航
        'Overview': '概览',
        'Products': '产品',
        'Domains': '域名',
        'Invoice': '账单',
        'Abuse Notices': '滥用通知',
        'Affiliate Program': '推广联盟',
        'Contact': '联系我们',
        'Master Data': '基本资料',
        'Logged in as': '当前登录用户',
        'netcup Help Center': 'netcup 帮助中心',
        'Log out': '退出登录',
        'netcup Shop': 'netcup 商店',
        'netcup Customer Forum': 'netcup 用户论坛',
        // 列表和弹窗的通用文字
        'Search': '搜索',
        'Reset Search': '重置搜索',
        'Explanation': '说明',
        'Result': '结果',
        'Entries per Page': '每页条数',
        'All': '全部',
        'Hosting': '主机',
        'Order': '订购',
        'Error': '错误',
        'Close': '关闭',
        // 概览 start.php
        'Welcome to the Customer Control Panel. Here you can get an overview of your domains, hosting packages and invoices. We also provide you with a contact form.':
            '欢迎使用客户控制面板。您可以在这里查看域名、主机套餐和账单概况，也可以通过联系表单与我们联系。',
        'Outstanding invoices': '待付账单',
        'You currently have no outstanding invoices stored in our system.': '您目前没有待付账单。',
        'Log in to other panels': '登录其他面板',
        'Connect your Forum account with your Customer account to receive additional permission in the netcup Customer Forum!':
            '将论坛账号与客户账号关联，即可获得 netcup 用户论坛的额外权限！',
        'The netcup Customer Forum enables you to exchange information with other Customers on topics such as Server Administration, Website Development, Programming Languages and much more. Once you have created our netcup Customer Forum account, you can link your Forum account here to receive additional permissions.':
            '您可以在 netcup 用户论坛与其他用户交流服务器管理、网站开发、编程语言等话题。创建 netcup 用户论坛账号后，可在此关联账号以获得额外权限。',
        'Our registration guide': '注册指南',
        'Your netcup Forum username:': 'netcup 论坛用户名：',
        'Your netcup Forum password:': 'netcup 论坛密码：',
        'Link CCP account with Forum account': '关联 CCP 账号与论坛账号',
        'Your rating on Trustpilot helps us': '您在 Trustpilot 上的评价对我们很有帮助',
        'We would be delighted if you would take a moment to share': '欢迎您抽空分享',
        '. Your feedback will help others and show us what we can do better. To ensure that the review is based on a genuine customer experience, clicking the button will submit your name and email address to Trustpilot for review submission. Thank you for your support!':
            '。您的反馈可以帮助其他用户，也能帮助我们改进服务。为确保评价来自真实客户，点击按钮会将您的姓名和电子邮箱地址提交给 Trustpilot，用于发布评价。感谢您的支持！',
        'Submit Trustpilot rating': '提交 Trustpilot 评价',
        'Information: Data Verification for Domain Owners': '通知：域名持有人资料核验',
        'As part of the implementation of the EU NIS2 Directive, we may contact domain owners to verify their information.':
            '为落实欧盟 NIS2 指令，我们可能会联系域名持有人核验其资料。',
        'Please complete the necessary verification steps after receiving an email from': '收到以下邮箱的邮件后，请完成必要的核验步骤：',
        '. If you have any questions, our support team is always happy to assist you.': '。如有疑问，请联系我们的支持团队。',
        '5€ Voucher + Insider Access': '5 欧元优惠券及独家资讯',
        'Get insider knowledge on exclusive news, tips, and offers and secure a 5 euro welcome voucher by subscribing to our newsletter.':
            '订阅我们的邮件通讯，获取独家资讯、实用技巧及优惠信息，并领取一张 5 欧元迎新优惠券。',
        'Learn more': '了解更多',
        // 产品 produkte.php
        'Change of ownership': '所有权转移',
        'Category': '类别',
        'All Categories': '所有类别',
        'Web hosting': '网站托管',
        'Reseller Web Hosting': '分销网站托管',
        'managed private server': '托管私有服务器',
        'managed Cloud Cluster': '托管云集群',
        'Server': '服务器',
        'Software': '软件',
        'Network': '网络',
        'Service Level': '服务等级',
        'Reseller Level': '分销商等级',
        'GPU Server': 'GPU 服务器',
        'Storage Server': '存储服务器',
        'Here you will find an overview of your currently booked products.': '您可以在这里查看当前已订购的产品。',
        'You have not ordered any products in this category.': '您尚未订购此类别的产品。',
        // 域名 domains.php
        'External domains': '外部域名',
        'Domain': '域名',
        'Unassigned': '未分配',
        'Here you get an overview of your currently registered domains. Here you can make settings for your domains and order further domains.':
            '您可以在这里查看当前已注册的域名、修改域名设置，以及订购更多域名。',
        'You have not ordered any domains.': '您尚未订购任何域名。',
        'Order Domain': '订购域名',
        // 账单 rechnungen.php
        'Future invoice items': '待出账项目',
        'Invoice number': '账单编号',
        'Invoice Number': '账单编号',
        'Period from': '起始日期',
        'Period until': '结束日期',
        'Here you get an Overview of your Invoices and can view them in detail.': '您可以在这里查看账单概况和详细信息。',
        'Status': '状态',
        'Date': '日期',
        'Amount': '金额',
        'paid': '已支付',
        'Show Invoice Details': '查看账单详情',
        'Download PDF for invoice': '下载账单 PDF',
        // 滥用通知 abuse.php
        'Here you will find your Abuse Notices.': '您可以在这里查看滥用通知。',
        'You currently have no outstanding abuse notices.': '您目前没有待处理的滥用通知。',
        // 推广联盟 partnerprogramm.php
        'Affiliate program': '推广联盟',
        'Terms of contract': '合同条款',
        'Contractual conditions for participation in the partner program of netcup GmbH': '参与 netcup GmbH 推广联盟的合同条款',
        "Registration and participation in the affiliate program is free of charge. If you accept the rules and explanations mentioned here, check the box to accept these contractual terms and then click 'Sign up'. If you wish to cancel the registration, simply select another area in the menu on the left.":
            '注册及参与推广联盟均免费。如果您接受此处列出的规则和说明，请勾选复选框以接受合同条款，然后点击注册按钮。如果您不想注册，可直接选择左侧菜单中的其他栏目。',
        'Every customer of netcup GmbH and also external affiliates can participate in this affiliate program. The latter must be able to pay VAT.':
            'netcup GmbH 的所有客户及外部推广合作伙伴均可参与此推广联盟。外部推广合作伙伴须具备缴纳增值税的能力。',
        'The partner program can be used to recruit new customers for netcup GmbH. The partner program enables the recruiter of a new customer to automatically receive a 10% share of the revenue that the recruited customer brings to netcup GmbH. These revenues represent a commission that the referrer benefits from as a credit on his own invoices.':
            '您可以通过推广联盟为 netcup GmbH 推荐新客户。推荐人可自动获得被推荐客户为 netcup GmbH 带来收入的 10% 作为佣金，用于抵扣推荐人自己的账单。',
        'The recruited customers are assigned to the advertiser via a link in the form https://www.netcup.com/en?ref=IHREKUNDENNUMMER or vouchers.':
            '被推荐客户通过 https://www.netcup.com/en?ref=IHREKUNDENNUMMER 格式的链接或优惠券归属至推荐人（IHREKUNDENNUMMER 代表您的客户编号）。',
        'The advertiser can recruit customers via vouchers. For this purpose, the advertiser can create codes in the partner program, which the prospective customer can redeem with his first order. These codes are unique, so that the new customer can be assigned to his advertiser in the affiliate program.':
            '推荐人也可以通过优惠券吸引客户。您可以在推广联盟中创建优惠码，供潜在客户在首次下单时使用。每个优惠码都是唯一的，以便将新客户归属至相应推荐人。',
        'The allocation of the commission takes place automatically as soon as the recruited customer has paid his invoice.':
            '被推荐客户支付账单后，系统会自动分配相应佣金。',
        'The advertiser can view all the final amounts of the invoices of his recruited customers online and individually determine the timing of the settlement of his commissions.':
            '推荐人可以在线查看被推荐客户各笔账单的最终金额，并自行决定佣金结算时间。',
        "If the commission received by the Referrer is higher than the final amount of the Referrer's invoice, the difference can only be distributed to the Referrer if the latter is registered as a company with netcup GmbH. In the case of an end consumer, the excess commission will be forfeited in this case.":
            '如果推荐人获得的佣金高于其账单最终金额，仅当推荐人在 netcup GmbH 登记为企业时，超出部分才可支付给推荐人。如果推荐人为个人消费者，超出部分的佣金将作废。',
        'The Referrer will participate in the revenues of the Referred Customer as long as he and the Referred Customer are customers of netcup GmbH.':
            '只要推荐人和被推荐客户均仍是 netcup GmbH 的客户，推荐人就可以持续获得被推荐客户带来收入的相应分成。',
        'I accept the terms of the contract': '我接受合同条款',
        'You must agree to the terms of the contract by confirming the checkbox.': '请勾选复选框以同意合同条款。',
        // 基本资料 daten_aendern.php
        'Payment provider': '支付服务商',
        'Order processing': '数据处理委托',
        'How to change ownership': '如何变更所有权',
        'Street and house number': '街道及门牌号',
        'Postcode, Town / City': '邮政编码、城镇 / 城市',
        'Country': '国家 / 地区',
        'Contract Partner Mail address': '合同联系邮箱',
        'E-mail address for communication with our support relating all contractual topics, accounting department, confidential data, settings and password requests. Confidential details regarding your contract and your products are only communicated to this e-mail address. The specified e-mail address is also registered as owner and admin-c data for your domain registration.':
            '此邮箱用于与支持团队沟通合同、账务、机密资料、设置及密码请求等事宜。有关您的合同和产品的机密信息仅发送至此邮箱。该邮箱也会用于域名注册中的持有人及管理联系人（admin-c）资料。',
        'E-mail address invoices': '账单邮箱',
        'E-mail address for different invoicing': '用于单独接收账单的电子邮箱',
        'Invoice reference': '账单参考信息',
        'Invoice reference is displayed in the invoice and can be used for internal allocation in companies, for example.':
            '账单参考信息会显示在账单上，例如可用于企业内部的费用归属。',
        'Telephone': '电话',
        'Please include the country code. Example: +44123456789': '请包含国际区号，例如：+44123456789',
        'Fax': '传真',
        'Interface language': '界面语言',
        'Deutsch': '德语',
        'English (US)': '英语（美国）',
        '* Required fields': '* 必填项',
        'Edit data': '修改资料',
        'Change Password': '修改密码',
        'Current Password': '当前密码',
        'Your new Password': '新密码',
        'Confirm your new Password': '确认新密码',
        'Two-factor authentication (2FA)': '双重身份验证（2FA）',
        'Two-factor Authentication (2FA) is enabled.': '双重身份验证（2FA）已启用。',
        'Disable Two-factor Authentication': '停用双重身份验证',
    };
    const pageName = /^\/(?:run\/)?([a-z_]+)\.php$/.exec(location.pathname)?.[1];

    siteKit.start({
        scope: '#navbarbase, #sidebar, #footer, #sitecontents, #modalTermination, #modalRevokeTermination, #modal_hostingOwnerchange_incoming, #modal_hostingOwnerchange_outgoing, #modal_order, #modal_checkAgreement',
        // 表格里是客户数据，只允许状态标签匹配词库。
        data: [{ within: 'tbody', except: 'span.text-success, span.text-warning, span.text-danger' }],
        attributes: ['title'],
        terms,
        scoped: [
            // 一句话被链接拆成几段，译文只在这句话里成立。
            { page: pageName === 'start', terms: {
                'your experience': '您的使用体验',
                'with us': '，发布平台为',
                'on Trustpilot': 'Trustpilot',
            } },
            // 招聘广告属于网站内容，网站更新后会失效，失效时可整段删除。
            { page: pageName === 'start', terms: {
                'job opportunities': '招聘信息',
                'WANTED: COLLEAGUES WANTED!': '诚聘新同事！',
                'We are looking for you as': '我们正在招聘：',
                'Senior Linux System Administrator - Infrastructure (m/w/d)': '高级 Linux 系统管理员 — 基础设施（不限性别）',
                'in Vienna, Graz, Klagenfurt, Karlsruhe, Nuremberg, Remote.': '，工作地点：维也纳、格拉茨、克拉根福、卡尔斯鲁厄、纽伦堡，或远程办公。',
                'Check job now >': '查看职位 >',
                "You're a Linux expert? Excited about working with cutting-edge hardware? Interested in managing large-scale server environments across multiple continents and further developing complex infrastructures? Perfect!":
                    '您精通 Linux，热衷于使用前沿硬件，希望管理横跨多个大洲的大规模服务器环境并持续完善复杂的基础设施？这份工作正适合您！',
                "You can work fully remotely in this role or come to the office at any of our listed locations as often as you like. Sounds good? Then we'd love to hear from you!":
                    '该职位支持完全远程办公，您也可以按自己的意愿前往上述任一办公地点。感兴趣的话，欢迎联系我们！',
                'CHECK OPEN VACANCIES >': '查看所有在招职位 >',
                "+++ BE YOURSELF - BECAUSE THAT'S HOW WE WANT YOU TO BE +++": '+++ 做真实的自己，我们期待这样的您 +++',
            } },
            { page: pageName === 'produkte', terms: {
                'Individual': '定制产品',
            } },
            { page: pageName === 'domains', terms: {
                'Type': '类型',
                'included': '套餐内含',
                'in addition': '额外订购',
            } },
            { page: pageName === 'partnerprogramm', terms: {
                // 此页面的 Sign in 实际用于注册推广联盟，不是登录账号。
                'Sign in': '注册加入',
                'ok': '确定',
            } },
            { page: pageName === 'daten_aendern', terms: {
                'Name': '姓名',
            } },
        ],
        // 只替换固定部分，姓名、日期和税率原样保留，不写入词库。
        patterns: [
            { page: pageName === 'start', within: '.panel-heading', match: /^Welcome (.+)$/, replace: m => `欢迎您，${m[1]}` },
            { within: '.panel-body', match: /^Your individual billing date is the (\d{1,2}) of the month\.$/, replace: m => `您的账单日为每月 ${m[1]} 日。` },
            { within: 'label', match: /^(.*?)\s*\(This can only be changed by our Support\.\)$/, replace: m => `${m[1]}（仅可由我们的支持团队修改。）` },
            { within: 'small', match: /^Your VAT rate is: ([\d.,]+)%\.$/, replace: m => `您的增值税税率为：${m[1]}%。` },
        ],
    });
})();

// GreenCloud
(() => {
    'use strict';
    if (location.origin !== 'https://greencloudvps.com' || !location.pathname.startsWith('/billing/')) return;
    // 全站词库：在翻译范围内的任何页面都生效。只在个别页面成立的译法放到下面的 scoped。
    const terms = {
        'Toggle navigation': '展开 / 收起导航',
        'Docs': '文档',
        'Login': '登录',
        'Client Area': '客户中心',
        'Home': '首页',
        'Portal Home': '客户中心首页',
        'Store': '商店',
        'Browse All': '浏览全部',
        'Additional services': '附加服务',
        'Services': '服务',
        'My Services': '我的服务',
        'Proxy Products': '代理产品',
        'Renew Services': '续费服务',
        'Order New Services': '订购新服务',
        'View Available Addons': '查看可用附加组件',
        'Billing': '账务',
        'My Invoices': '我的账单',
        'My Quotes': '我的报价单',
        'Payment Methods': '付款方式',
        'Support': '支持',
        'Tickets': '工单',
        'Announcements': '公告',
        'Knowledgebase': '知识库',
        'Downloads': '下载',
        'Network Status': '网络状态',
        'Open Ticket': '提交工单',
        'Affiliates': '推广联盟',
        'Contact Us': '联系我们',
        'Account': '账户',
        'Account Details': '账户资料',
        'User Management': '用户管理',
        'Contacts': '联系人',
        'Account Security': '账户安全',
        'Email History': '邮件记录',
        'Your Profile': '个人资料',
        'Change Password': '修改密码',
        'Security Settings': '安全设置',
        'Logout': '退出登录',
        'English': '英语',
        'Notifications': '通知',
        'You have no notifications at this time.': '您目前没有通知。',
        'View Cart': '查看购物车',
        'Forgot Password?': '忘记密码？',
        'This page is restricted': '此页面需要登录后访问',
        'Email Address': '电子邮箱',
        'Enter email': '请输入电子邮箱',
        'Password': '密码',
        'Remember Me': '记住我',
        'Please enter the characters you see in the image below into the text box provided. This is required to prevent automated submissions.':
            '请在文本框中输入下方图片中的字符，以防止自动化提交。',
        'Your Info': '您的资料',
        'Quotes': '报价单',
        'Invoices': '账单',
        'Enter a question here to search our knowledgebase for answers...': '在此输入问题，搜索知识库中的答案……',
        'Your Active Products/Services': '您的有效产品 / 服务',
        'Suspended': '已暂停',
        'Active': '使用中',
        'View Details': '查看详情',
        'View More...': '查看更多……',
        'Open New Ticket': '提交新工单',
        'Recent Support Tickets': '最近的支持工单',
        'Closed': '已关闭',
        'View All': '查看全部',
        'Recent News': '最新消息',
        'No Contacts Found': '暂无联系人',
        'New Contact...': '新建联系人……',
        'Shortcuts': '快捷入口',
        'GreenCloud is a leading Infrastructure as a Service provider, offering top-tier VPS and dedicated servers to clients globally, supported by our exceptional 24/7 customer support.':
            'GreenCloud 是一家领先的基础设施即服务供应商，为全球客户提供优质 VPS 和独立服务器，并提供全天候客户支持。',
        'Company': '公司',
        'About Us': '关于我们',
        'Data Centers': '数据中心',
        'Blog': '博客',
        'Resources': '资源',
        'Terms of Service': '服务条款',
        'Privacy Policy': '隐私政策',
        'Affiliate Program': '推广联盟',
        'Close': '关闭',
        'Loading...': '加载中……',
        'Submit': '提交',
        'Generate Password': '生成密码',
        'Please enter a number between 8 and 64 for the password length': '请输入 8 至 64 之间的密码长度',
        'Password Length': '密码长度',
        'Generated Password': '生成的密码',
        'Generate new password': '生成新密码',
        'Copy': '复制',
        'Copy to clipboard and Insert': '复制到剪贴板并填入',
        'My Products & Services': '我的产品与服务',
        'View': '查看',
        'Pending': '待处理',
        'Terminated': '已终止',
        'Cancelled': '已取消',
        'Product/Service': '产品 / 服务',
        'Pricing': '价格',
        'Next Due Date': '下次到期日',
        'Status': '状态',
        'Manage Product': '管理产品',
        'Previous': '上一页',
        'Next': '下一页',
        'All': '全部',
        'Actions': '操作',
        'Place a New Order': '提交新订单',
        'Search': '搜索',
        'No records found': '暂无记录',
        'No data available in table': '暂无数据',
        'No matching records found': '没有匹配的记录',
        'Your invoice history with us': '您在本站的账单记录',
        'You have no unpaid invoices at this time.': '您目前没有未付账单。',
        'Paid': '已支付',
        'Unpaid': '未支付',
        'Refunded': '已退款',
        'Invoice #': '账单编号',
        'Invoice Date': '账单日期',
        'Due Date': '到期日',
        'Total': '总额',
        'View Invoice': '查看账单',
        'Quotes we have generated for you': '我们为您生成的报价单',
        'Stage': '阶段',
        'Delivered': '已发送',
        'Accepted': '已接受',
        'Quote #': '报价单编号',
        'Subject': '主题',
        'Date Created': '创建日期',
        'Valid Until': '有效期至',
        'An overview of your payment methods and settings.': '查看您的付款方式及相关设置。',
        'Add New Credit Card': '添加信用卡',
        'Name': '名称',
        'Description': '说明',
        'Are you sure?': '确定要继续吗？',
        'Are you sure you want to delete this payment method? This action cannot be undone.': '确定要删除此付款方式吗？此操作无法撤销。',
        'No': '否',
        'Yes': '是',
        'Support Tickets': '支持工单',
        'My Support Tickets': '我的支持工单',
        'Your ticket history': '您的工单记录',
        'Open': '待处理',
        'Answered': '已回复',
        'Customer-Reply': '客户已回复',
        'Department': '部门',
        'Last Updated': '最后更新',
        'News': '新闻',
        'All the latest from GreenCloud': 'GreenCloud 最新动态',
        'By Month': '按月份查看',
        'Older Announcements...': '更早的公告……',
        'View RSS Feed': '查看 RSS 订阅',
        'No announcements to display': '暂无公告',
        'Manuals, programs, and other files': '手册、程序及其他文件',
        'No Downloads to Display': '暂无可下载文件',
        'Server Status': '服务器状态',
        'News & Information': '新闻与信息',
        'Scheduled': '已安排',
        'Resolved': '已解决',
        'There are no Network Issues Currently': '目前没有网络故障',
        '< Prev Page': '< 上一页',
        'Next Page >': '下一页 >',
        'Submit Ticket': '提交工单',
        "If you can't find a solution to your problems in our knowledgebase, you can submit a ticket by selecting the appropriate department below.":
            '如果知识库中没有解决您问题的方法，请在下方选择合适的部门提交工单。',
        'Sales': '销售',
        'Sales related inquiries': '销售相关咨询',
        'For billing inquiries': '账务相关咨询',
        'Technical Support': '技术支持',
        'For any and all technical support questions. This department is available 24/7. Please note that for unmanaged services, you might be charged an additional fee for troubleshooting/assisting outside of our support for hardware/network related issues: https://greencloudvps.com/billing/store/additional-services':
            '处理各类技术支持问题，全天候提供服务。请注意：对于非托管服务，超出硬件及网络支持范围的故障排查或协助可能会收取额外费用：https://greencloudvps.com/billing/store/additional-services',
        'Your Recent Tickets': '您最近的工单',
        'Activate Affiliate Account': '启用推广账户',
        'Get Paid for Referring Customers to Us': '推荐客户，赚取佣金',
        'Activate your affiliate account and start earning money today...': '启用您的推广账户，开始赚取佣金……',
        'We pay commissions for every signup that comes via your custom signup link.': '通过您的专属注册链接带来的每次注册，我们都会支付佣金。',
        "We track the visitors you refer to us using cookies, so users you refer don't have to purchase instantly for you to receive your commission. Cookies last for up to 90 days following the initial visit.":
            '我们使用 Cookie 追踪您推荐的访客，因此被推荐用户无需立即购买，您仍有机会获得佣金。Cookie 自首次访问起最长保留 90 天。',
        'If you would like to find out more, please contact us.': '如需了解更多信息，请联系我们。',
        'Categories': '类别',
        'Account/Billing': '账户 / 账务',
        'Pre-Sales': '售前咨询',
        'Common questions about accounts and billing': '账户及账务常见问题',
        'Articles related to your KVM VPS': 'KVM VPS 相关文章',
        'Pre-sales Questions & Answers': '售前问答',
        'Most Popular Articles': '热门文章',
        'Product Addons': '产品附加组件',
        'Renew Domains': '续费域名',
        '- Choose Another Category -': '- 选择其他类别 -',
        'Order Now': '立即订购',
        'Renew Service': '服务续费',
        'Hide Non-Renewable Items': '隐藏不可续费的项目',
        'Show Non-Renewable Items': '显示不可续费的项目',
        'Renewal Unavailable': '暂不可续费',
        'This service is not within its renewal period.': '此服务尚未进入可续费期。',
        'Order Summary': '订单摘要',
        'Subtotal:': '小计：',
        'Total Due Today': '今日应付总额',
        'Remove Item': '移除项目',
        'Are you sure you want to remove this item from your cart?': '确定要从购物车中移除此项目吗？',
        'New deals will be updated frequently.': '优惠方案将持续更新。',
        'No refunds/money back on those plans. Please ping/test our IPs before making purchases: https://greencloudvps.com/data-centers.php .Unpaid orders will be cancelled after 30 minutes':
            '这些套餐不支持退款。购买前请先测试我们的 IP：https://greencloudvps.com/data-centers.php 。未付款的订单将在 30 分钟后取消。',
        'Triennially': '每三年',
        'Annually': '每年',
        'Added to Cart': '已加入购物车',
        'Based on this product, we recommend:': '根据此产品，我们为您推荐：',
        'Continue': '继续',
        'FREE!': '免费！',
        'Setup Fee': '设置费',
        'Add to Cart': '加入购物车',
        'A description (tagline) is not available for this product.': '此产品暂无简介。',
        'First Name': '名',
        'Last Name': '姓',
        'Company Name': '公司名称',
        'Phone Number': '电话号码',
        'Address 1': '地址 1',
        'Address 2': '地址 2',
        'City': '城市',
        'State/Region': '州 / 省 / 地区',
        'Zip Code': '邮政编码',
        'Country': '国家 / 地区',
        'Payment Method': '付款方式',
        'Use Default (Set Per Order)': '使用默认方式（按订单设置）',
        'Crypto (BTC/ETH/BNB/USDT/etc)': '加密货币（BTC/ETH/BNB/USDT 等）',
        'Alipay': '支付宝',
        'Unionpay': '银联',
        'Bank Transfer (USA - Stripe ACH)': '银行转账（美国 - Stripe ACH）',
        'Bank Transfer (Manual EU/UK/USA)': '银行转账（人工处理，欧盟 / 英国 / 美国）',
        'Default Billing Contact': '默认账单联系人',
        'Use Default Contact (Details Above)': '使用默认联系人（上述资料）',
        'Language': '语言',
        'Default': '默认',
        'Arabic': '阿拉伯语',
        'Azerbaijani': '阿塞拜疆语',
        'Catalan': '加泰罗尼亚语',
        'Chinese': '中文',
        'Croatian': '克罗地亚语',
        'Czech': '捷克语',
        'Danish': '丹麦语',
        'Dutch': '荷兰语',
        'Estonian': '爱沙尼亚语',
        'Farsi': '波斯语',
        'French': '法语',
        'German': '德语',
        'Hebrew': '希伯来语',
        'Hungarian': '匈牙利语',
        'Italian': '意大利语',
        'Macedonian': '马其顿语',
        'Norwegian': '挪威语',
        'Portuguese-br': '葡萄牙语（巴西）',
        'Portuguese-pt': '葡萄牙语（葡萄牙）',
        'Romanian': '罗马尼亚语',
        'Russian': '俄语',
        'Spanish': '西班牙语',
        'Swedish': '瑞典语',
        'Turkish': '土耳其语',
        'Ukranian': '乌克兰语',
        'How did you find us?': '您是如何了解到我们的？',
        'None': '无',
        'Other Search Engine': '其他搜索引擎',
        'Friend': '朋友推荐',
        'Other': '其他',
        'Email Preferences': '邮件偏好设置',
        'General Emails - All account related emails': '常规邮件 — 所有账户相关邮件',
        'Invoice Emails - New Invoices, Reminders, & Overdue Notices': '账单邮件 — 新账单、付款提醒及逾期通知',
        'Support Emails - Receive a CC of all Support Ticket Communications': '支持邮件 — 接收所有工单往来邮件的抄送',
        'Product Emails - Welcome Emails, Suspensions & Other Lifecycle Notifications': '产品邮件 — 欢迎邮件、暂停服务及其他服务状态通知',
        'Domain Emails - Registration/Transfer Confirmation & Renewal Notices': '域名邮件 — 注册 / 转移确认及续费通知',
        'Affiliate Emails - Receive Affiliate Notifications': '推广邮件 — 接收推广联盟通知',
        'Choose Contact': '选择联系人',
        'Add New Contact': '添加新联系人',
        'Go': '前往',
        'General Emails - General Announcements & Password Reminders': '常规邮件 — 常规公告及密码提醒',
        'Invoice Emails - Invoices & Billing Reminders': '账单邮件 — 账单及付款提醒',
        'Support Emails - Receive a copy of all support ticket communications created by the parent account holder': '支持邮件 — 接收主账户持有人创建的所有工单往来邮件副本',
        'Product Emails - Order Details, Welcome Emails, etc...': '产品邮件 — 订单详情、欢迎邮件等',
        'Domain Emails - Renewal Notices, Registration Confirmations, etc...': '域名邮件 — 续费通知、注册确认等',
        'Save Changes': '保存更改',
        'Cancel': '取消',
        'Email Address / Last Login': '电子邮箱 / 上次登录',
        'Owner': '账户所有者',
        'Manage Permissions': '管理权限',
        'Remove Access': '移除访问权限',
        '* Account owners always have full permissions over a client account.': '* 账户所有者始终拥有客户账户的全部权限。',
        'Invite New User': '邀请新用户',
        'Inviting a new user allows you to invite a new user to your account. If the invitee already has an existing user account, they will be able to access your account using their existing login credentials. If the user does not yet have a user account, they will be able to create one.':
            '您可以邀请新用户访问您的账户。如果受邀人已有用户账户，可使用现有登录凭据访问您的账户；如果尚无用户账户，则可以创建一个。',
        'All Permissions': '全部权限',
        'Choose Permissions': '选择权限',
        'Modify Master Account Profile - Access and modify the client profile information': '修改主账户资料 — 访问并修改客户资料',
        'View & Manage Contacts - Access and manage contacts': '查看和管理联系人 — 访问并管理联系人',
        'View Products & Services - View access to products, services and addons': '查看产品与服务 — 查看产品、服务及附加组件',
        'View & Modify Product Passwords - Allow password resets and other actions': '查看和修改产品密码 — 允许重置密码及其他操作',
        'Perform Single Sign-On - Allow single sign-on into services': '使用单点登录 — 允许通过单点登录进入服务',
        'View Domains - View access to domain registrations': '查看域名 — 查看域名注册信息',
        'Manage Domain Settings - Allow domain management eg. nameservers/whois/transfers': '管理域名设置 — 管理域名服务器、WHOIS 信息、转移等',
        'View & Pay Invoices - View and payment access to invoices': '查看和支付账单 — 查看账单并付款',
        'View & Accept Quotes - View and acceptance permissions for quotes': '查看和接受报价 — 查看并接受报价单',
        'View & Open Support Tickets - Access to open, respond and manage support tickets': '查看和提交工单 — 提交、回复及管理支持工单',
        'View & Manage Affiliate Account - Access to view and request withdrawals': '查看和管理推广账户 — 查看推广账户并申请提现',
        'View Emails - Access to view account email history': '查看邮件 — 查看账户邮件记录',
        'Place New Orders/Upgrades/Cancellations - Allow placing of new orders': '提交订单 / 升级 / 取消 — 允许提交新订单',
        'Send Invite': '发送邀请',
        'Are you sure you wish to remove this users access?': '确定要移除此用户的访问权限吗？',
        'They will no longer be able to access or administer this account.': '移除后，该用户将无法再访问或管理此账户。',
        'Confirm': '确认',
        'Cancel Invite': '取消邀请',
        'Are you sure you wish to cancel this invite?': '确定要取消此邀请吗？',
        'The user will not be notified of this cancellation.': '取消邀请不会通知该用户。',
        'Single Sign-On': '单点登录',
        'Third party applications leverage the Single Sign-On functionality to provide direct access to your billing account without you having to re-authenticate.': '第三方应用可以通过单点登录功能直接访问您的账务账户，无需再次认证。',
        'ON': '开启',
        'OFF': '关闭',
        'Single Sign-On is currently permitted for your account.': '您的账户目前允许单点登录。',
        'Single Sign-On is currently disabled for your account.': '您的账户目前已禁用单点登录。',
        'You may wish to disable this functionality if you provide access to any of your third party applications to users who you do not wish to be able to access your billing account.': '如果您允许某些用户访问第三方应用，但不希望他们访问您的账务账户，建议禁用此功能。',
        'My Emails': '我的邮件',
        'Your email history with us': '您在本站的邮件记录',
        'Date Sent': '发送日期',
        'Message Subject': '邮件主题',
        'View Message': '查看邮件',
    };
    const path = location.pathname.replace(/\/$/, '');
    // WHMCS 的 clientarea.php 用 action 区分子页面，不带 action 的才是首页。
    const home = path === '/billing/clientarea.php' && !new URLSearchParams(location.search).get('action');
    const fixedContacts = ['Add New Contact', 'Use Default Contact (Details Above)'];

    siteKit.start({
        scope: '#header, #main-menu, #sub-menu, .content-overlay > h1, #footer, #main-body, #modalAjax, #modalGeneratePassword, #fullpage-overlay, #recommendationsModal',
        // 产品名、配置、金额、编号、工单主题等数据区域。
        skipped: 'select[name="productid"], select[name="country"], select[name="state"], .country-list, .selected-dial-code, .selected-flag, #languageChooserContent, .div-service-name, [menuitemname="Client Details"] .panel-body, .ticket-number, .ticket-subject, .recent-ticket .truncate, .recent-ticket .pull-right, .service-renewal h3, .service-renewal h4, .product-desc, .feature-value, .summary-totals .float-right, .price, .amt, .stat, .badge',
        data: [
            // 表格正文是客户数据，只处理状态、操作按钮及空表提示。
            { within: 'tbody td', except: '.btn, button, .label, .status, .textgreen, .textgrey, .dataTables_empty' },
            { within: '#ticketsPanel .list-group-item', except: '.label, small' },
            { within: '.product header', except: '.qty' },
        ],
        // 联系人下拉框里是联系人姓名，只有两个固定选项可以翻译。
        eligible: element => !element.closest('select[name="contactid"], select[name="billingcid"]') || fixedContacts.includes(siteKit.normalize(element.textContent)),
        namedSubmitHints: true,
        terms,
        scoped: [
            { page: home, terms: {
                'Update': '更新资料',
            } },
            { within: '.dataTables_length', terms: {
                'Show': '每页显示',
                'entries': '条',
            } },
            // 知识库热门文章属于网站内容，网站更新后会失效，失效时可整段删除。
            { page: path === '/billing/knowledgebase', terms: {
                'How to Install Windows Updates on a Windows 2012, 2008 R2 and 2003 Server': '如何在 Windows Server 2012、2008 R2 和 2003 上安装更新',
                'Windows updates are commonly scheduled in our environment on a staggered basis. However, should...': '我们通常会分批安排 Windows 更新。不过，如果……',
                'How do I upgrade or downgrade my service?': '如何升级或降级我的服务？',
                'I. If you would like to upgrade your service, we have a convenient process to do just that....': 'I. 如果您希望升级服务，我们提供了便捷的操作流程……',
                'Red Hat / CentOS IPv6 Network Configuration': 'Red Hat / CentOS IPv6 网络配置',
                'Firstly, log in to your SolusVM Control Panel, choose your VPS and navigate to the Network...': '首先登录 SolusVM 控制面板，选择 VPS，然后进入网络设置……',
                'How to enable .NET Framework 3.5 on Windows Server 2008/2012': '如何在 Windows Server 2008/2012 上启用 .NET Framework 3.5',
                'I. Windows Server 2008:The .NET Framework 3.5 SP1 (also referred to as .NET Framework 3.5.1) is a...': 'I. Windows Server 2008：.NET Framework 3.5 SP1（也称为 .NET Framework 3.5.1）是……',
                'How to Extend the Hard drive after upgrading VPS': '升级 VPS 后如何扩展硬盘',
                '1. For KVM VPS.First log in to your SolusVM Control Panel, mount the Gparted iso and Choose the...': '1. 对于 KVM VPS，首先登录 SolusVM 控制面板，挂载 Gparted ISO，并选择……',
            } },
        ],
        // 只替换固定部分，姓名、数量和时间原样保留，不写入词库。
        patterns: [
            { page: path === '/billing/account/users', within: 'p', match: /^([\d,]+) Users? Found$/, replace: m => `找到 ${m[1]} 位用户` },
            { within: '.dataTables_info', match: /^Showing ([\d,]+) to ([\d,]+) of ([\d,]+) entries(?: \(filtered from ([\d,]+) total entries\))?$/,
                replace: m => `显示第 ${m[1]} 至 ${m[2]} 条，共 ${m[3]} 条${m[4] ? `（从 ${m[4]} 条记录中筛选）` : ''}` },
            { within: '.panel-title', match: /^(\d+) Invoices? Due$/, replace: m => `${m[1]} 张待付账单` },
            { within: '.qty', match: /^(\d+) Available$/, replace: m => `剩余 ${m[1]} 件` },
            { within: '.service-renewal > p', match: /^Next Due Date: (.+)$/, replace: m => `下次到期日：${m[1]}` },
            { within: '.kbcategories, .sidebar, .sidebar-collapsed', match: /^(Account\/Billing|Pre-Sales) (\(\d+\))$/, replace: (m, word) => `${word(m[1])} ${m[2]}` },
            { within: '#Secondary_Navbar-Account > a', match: /^Hello,\s*(.+)!$/, replace: m => `您好，${m[1]}！` },
            { page: home, within: '.header-lined h1', match: /^Welcome Back,\s*(.+)$/, replace: m => `欢迎回来，${m[1]}` },
            { within: '#ticketsPanel small', match: /^Last Updated: (.+)$/, replace: m => `最后更新：${m[1]}` },
            { within: '#footer .footer-copy', match: /^Copyright © (\d{4}) GreenCloud\. All Rights Reserved\.$/, replace: m => `版权所有 © ${m[1]} GreenCloud。保留所有权利。` },
            { attribute: 'aria-label', within: 'th', match: /^(.*): activate to sort column (ascending|descending)$/,
                replace: (m, word) => `${word(m[1]) || m[1]}${m[1] ? '：' : ''}点击以${m[2] === 'ascending' ? '升序' : '降序'}排列` },
        ],
    });
})();
})();
