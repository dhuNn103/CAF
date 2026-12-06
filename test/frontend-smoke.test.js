const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const scriptOrder = [
  'frontend/registry.js',
  ...['pos', 'auth', 'kds', 'waiter', 'menu', 'tables', 'qr-order', 'qr-management', 'reservations', 'attendance', 'settings', 'reports', 'dashboard', 'homepage']
    .map((name) => `frontend/pages/${name}/index.js`),
  'frontend/runtime/legacy-runtime.js',
  'frontend/entry.js'
];

class FakeElement {
  constructor() {
    this.innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
    this.firstChild = null;
    this.parentNode = null;
    this.files = [];
    this.offsetHeight = 0;
    this.scrollTop = 0;
    this.clientWidth = 1200;
    this.attributes = {};
  }
  appendChild(child) { this.children.push(child); this.firstChild = this.children[0]; return child; }
  remove() {}
  querySelector() { return new FakeElement(); }
  querySelectorAll() { return []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  addEventListener() {}
  insertAdjacentHTML() {}
  focus() {}
  click() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, height: 0 }; }
}

function createContext(hash = '') {
  const elements = new Map();
  const document = {
    body: new FakeElement(),
    head: new FakeElement(),
    documentElement: new FakeElement(),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new FakeElement());
      return elements.get(selector);
    },
    querySelectorAll() { return []; },
    getElementById(id) { return this.querySelector(`#${id}`); },
    createElement() { return new FakeElement(); },
    addEventListener() {},
    removeEventListener() {},
    execCommand() { return true; }
  };
  const storage = new Map();
  const QRCode = Object.assign(class QRCode {}, { CorrectLevel: { M: 0 } });
  const sandbox = {
    console,
    document,
    location: { hash, href: 'http://localhost/' },
    navigator: { userAgent: 'Node test', platform: 'Linux', maxTouchPoints: 0 },
    innerWidth: 1200,
    innerHeight: 800,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    EventSource: class EventSource { addEventListener() {} close() {} },
    QRCode,
    URL,
    Blob,
    FileReader: class FileReader {},
    Image: class Image {},
    confirm: () => true,
    alert() {},
    prompt: () => null,
    print() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    performance: { now: () => 0 },
    crypto: require('node:crypto').webcrypto,
    MutationObserver: class MutationObserver { observe() {} disconnect() {} }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  return { context: vm.createContext(sandbox), elements };
}

function loadApplication(hash = '') {
  const { context, elements } = createContext(hash);
  for (const relativePath of scriptOrder) {
    const absolutePath = path.join(root, relativePath);
    assert.ok(fs.existsSync(absolutePath), `Missing frontend script: ${relativePath}`);
    const source = fs.readFileSync(absolutePath, 'utf8');
    assert.doesNotThrow(() => vm.runInContext(source, context, { filename: relativePath, timeout: 10000 }), `Could not load ${relativePath}`);
  }
  return { context, elements };
}

const app = loadApplication();

// Dynamic image URLs and banner navigation must reject executable/custom schemes.
assert.strictEqual(vm.runInContext("imgSrc('javascript:alert(1)')", app.context), '');
assert.strictEqual(vm.runInContext("imageCss('data:image/svg+xml,<svg onload=alert(1)>')", app.context), 'none');
assert.strictEqual(vm.runInContext("hpSafeBannerLink('javascript:alert(1)')", app.context), '');
assert.strictEqual(vm.runInContext("hpSafeBannerLink(\"');alert(1);//\")", app.context), '');
assert.strictEqual(vm.runInContext("hpSafeBannerLink('https://example.com/promo')", app.context), 'https://example.com/promo');
assert.strictEqual(vm.runInContext("hpSafeBannerBg('url(javascript:alert(1))')", app.context), '');
assert.strictEqual(vm.runInContext("hpSafeBannerBg('#b8863b')", app.context), '#b8863b');
console.log('PASS frontend image URL, banner link and background sanitizers');


// Device classification must follow the physical device class across orientation changes.
function classifyDevice(ua, width, platform = 'Linux', touchPoints = 0) {
  const expression = `navigator.userAgent=${JSON.stringify(ua)}; navigator.platform=${JSON.stringify(platform)}; navigator.maxTouchPoints=${touchPoints}; innerWidth=${width}; document.documentElement.clientWidth=${width}; devType()`;
  return vm.runInContext(expression, app.context);
}
assert.strictEqual(classifyDevice('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 820), 'tablet');
assert.strictEqual(classifyDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 932), 'phone');
assert.strictEqual(classifyDevice('Mozilla/5.0 (Linux; Android 14; Tablet)', 1366), 'desktop');
assert.strictEqual(classifyDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 1024, 'MacIntel', 5), 'tablet');
assert.strictEqual(classifyDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 1280), 'desktop');
assert.strictEqual(classifyDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 1024), 'desktop');
assert.strictEqual(classifyDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 390), 'phone');
console.log('PASS iPad portrait, phone landscape and tablet landscape device breakpoints');

// Responsive CSS regression guards: no blanket 16px rule or duplicate homepage CSS payload.
const runtimeSource = fs.readFileSync(path.join(root, 'frontend/runtime/legacy-runtime.js'), 'utf8');
const menuSource = fs.readFileSync(path.join(root, 'frontend/pages/menu/index.js'), 'utf8');
assert.ok(!runtimeSource.includes(':where(body *:not(i):not(svg):not(svg *)){font-size:16px!important}'));
assert.strictEqual((runtimeSource.match(/Bổ sung v118: Trang chủ giới thiệu về nhà hàng/g) || []).length, 1);
assert.ok(!menuSource.includes('Bổ sung v118: Trang chủ giới thiệu về nhà hàng'));
assert.ok(runtimeSource.includes('id="responsive-v7"'));
assert.ok(runtimeSource.includes('html[data-dev=tablet] .v2-pos'));
assert.ok(runtimeSource.includes('html[data-dev=tablet] .cg'));
assert.ok(runtimeSource.includes('html[data-dev=phone] .att-view-row2'));
assert.ok(runtimeSource.includes('html[data-dev=phone] .qr-fbox .qr-tab-pills'));
assert.ok(runtimeSource.includes('max-height:calc(100dvh - 16px'));
// Mobile admin drawer must show a single logout action and fill the entire viewport.
assert.ok(runtimeSource.includes('<button class=lob onclick=\"logout()\"'));
assert.ok(!/<a class=lo onclick=\"logout\\(\\)\"/.test(runtimeSource));
assert.ok(runtimeSource.includes('width:100vw !important;'));
assert.ok(runtimeSource.includes('min-width:100vw !important;'));
assert.ok(runtimeSource.includes('max-width:100vw !important;'));
assert.ok(!runtimeSource.includes('66.666vw'));
assert.ok(runtimeSource.includes('html[data-dev=phone] body.drawer #app > aside .lob'));
console.log('PASS responsive typography, full-screen drawer, single logout, modal, touch targets and duplicate-CSS guards');

// Frontend password validation mirrors the server's 8-256 character policy.
assert.strictEqual(vm.runInContext("uPolicyOk('Strong-Password@2026')", app.context), true);
assert.strictEqual(vm.runInContext("uPolicyOk('12345678')", app.context), false);
assert.strictEqual(vm.runInContext("uPolicyOk('A'.repeat(254)+'a1!')", app.context), false);
const authPageSource = fs.readFileSync(path.join(root, 'frontend/pages/auth/index.js'), 'utf8');
const loginHtml = vm.runInContext('loginView()', app.context);
assert.ok(loginHtml.includes('Đăng nhập hệ thống quản lý'));
assert.ok(!/Tài khoản mẫu dùng thử|login-demo|ld-chip/.test(loginHtml));
assert.ok(authPageSource.includes('8–256 ký tự'));
assert.ok(!authPageSource.includes('tối thiểu 6 ký tự'));
assert.ok(!authPageSource.includes('Tài khoản mẫu dùng thử'));
assert.ok(!authPageSource.includes('login-demo-chips'));
assert.ok(!authPageSource.includes('ld-chip'));
assert.ok(!runtimeSource.includes('.login-demo-chips'));
console.log('PASS shared password policy, OTP reset messaging and removal of demo accounts');

// Both About-page hero calls-to-action must have independent editable labels and destinations.
const aboutEditorHtml = vm.runInContext("renderHpEditorTabContent('about')", app.context);
for (const id of [
  'hp_ed_about_hero_btn1_text',
  'hp_ed_about_hero_btn1_link',
  'hp_ed_about_hero_btn2_text',
  'hp_ed_about_hero_btn2_link'
]) {
  assert.ok(aboutEditorHtml.includes(`id="${id}"`), `About editor is missing ${id}`);
}
assert.ok(aboutEditorHtml.includes('hp_about_hero_link_suggestions'), 'About CTA links should offer page suggestions');
assert.ok(aboutEditorHtml.includes('Thực đơn đầy đủ (#full-menu)'));
assert.ok(aboutEditorHtml.includes('Đặt bàn (#booking)'));
assert.ok(aboutEditorHtml.includes('Giới thiệu trên trang chủ (#about)'));
// The About editor also exposes the three independently editable fields on the About subpage hero.
for (const id of [
  'hp_ed_about_page_hero_badge',
  'hp_ed_about_page_hero_title',
  'hp_ed_about_page_hero_desc'
]) {
  assert.ok(aboutEditorHtml.includes(`id=\"${id}\"`), `About editor is missing ${id}`);
}
// The About editor must expose every field in the Cooking Philosophy section.
for (const id of [
  'hp_ed_about_chef_badge',
  'hp_ed_about_chef_title',
  'hp_ed_about_chef_desc',
  'hp_ed_about_chef_quote',
  'hp_ed_about_chef_author',
  'hp_ed_about_chef_img'
]) {
  assert.ok(aboutEditorHtml.includes(`id=\"${id}\"`), `About editor is missing Cooking Philosophy field ${id}`);
}
assert.ok(aboutEditorHtml.includes('Chỉnh sửa phần “Triết lý nấu ăn”'));
for (const [field, configKey] of [
  ['badge', 'Badge'], ['title', 'Title'], ['desc', 'Desc'],
  ['quote', 'Quote'], ['author', 'Author'], ['img', 'Img']
]) {
  assert.ok(runtimeSource.includes(`S.cfg.hpAboutChef${configKey} = v('hp_ed_about_chef_${field}')`), `Save handler is missing Cooking Philosophy ${field}`);
}
assert.ok(runtimeSource.includes("S.cfg.hpAboutPageHeroBadge = v('hp_ed_about_page_hero_badge')"));
assert.ok(runtimeSource.includes("S.cfg.hpAboutPageHeroTitle = v('hp_ed_about_page_hero_title')"));
assert.ok(runtimeSource.includes("S.cfg.hpAboutPageHeroDesc = v('hp_ed_about_page_hero_desc')"));
assert.ok(fs.readFileSync(path.join(root, 'frontend/pages/homepage/index.js'), 'utf8').includes("const hpAboutPageHeroBadge = S.cfg.hpAboutPageHeroBadge || 'VỀ CHÚNG TÔI'"));
assert.ok(aboutEditorHtml.includes('Giới thiệu trên trang chủ (#about)'));
assert.ok(runtimeSource.includes("S.cfg.hpAboutHeroBtn1Text = v('hp_ed_about_hero_btn1_text')"));
assert.ok(runtimeSource.includes("S.cfg.hpAboutHeroBtn2Text = v('hp_ed_about_hero_btn2_text')"));
assert.ok(runtimeSource.includes('delete S.cfg.hpAboutHeroBtn1Link'));
assert.ok(runtimeSource.includes('delete S.cfg.hpAboutHeroBtn2Link'));
vm.runInContext(
  "S.cfg.hpAboutHeroBtn1Text='Đặt bàn theo yêu cầu'; S.cfg.hpAboutHeroBtn1Link='#contact'; S.cfg.hpAboutHeroBtn2Text='Xem menu mới'; S.cfg.hpAboutHeroBtn2Link='https://example.com/menu';",
  app.context
);
const aboutHeroOutput = vm.runInContext('hpAboutUsView(false)', app.context);
assert.ok(aboutHeroOutput.includes('Đặt bàn theo yêu cầu'), 'CTA 1 custom label should render on About hero');
assert.ok(aboutHeroOutput.includes('href="#contact"'), 'CTA 1 custom route should render on About hero');
assert.ok(aboutHeroOutput.includes('Xem menu mới'), 'CTA 2 custom label should render on About hero');
assert.ok(aboutHeroOutput.includes('href="https://example.com/menu"'), 'CTA 2 custom external URL should render on About hero');
assert.ok(aboutHeroOutput.includes('hpNavTo(this.getAttribute(\'href\'), event)'), 'Both CTA links should use the application router');
vm.runInContext(`
  S.cfg.hpAboutPageHeroBadge = 'CÂU CHUYỆN CỦA CHÚNG TÔI';
  S.cfg.hpAboutPageHeroTitle = 'Hương Vị Việt – Di sản ẩm thực';
  S.cfg.hpAboutPageHeroDesc = 'Không gian ấm cúng và hương vị truyền thống.';
`, app.context);
const aboutPageHeroCustomOutput = vm.runInContext('hpAboutUsView(false)', app.context);
assert.ok(aboutPageHeroCustomOutput.includes('CÂU CHUYỆN CỦA CHÚNG TÔI'), 'Custom About subpage badge should render');
assert.ok(aboutPageHeroCustomOutput.includes('Hương Vị Việt – Di sản ẩm thực'), 'Custom About subpage title should render');
assert.ok(aboutPageHeroCustomOutput.includes('Không gian ấm cúng và hương vị truyền thống.'), 'Custom About subpage description should render');
vm.runInContext(`
  S.cfg.hpAboutChefBadge = 'BẾP TÂM HUYẾT';
  S.cfg.hpAboutChefTitle = 'Mỗi món ăn là một câu chuyện';
  S.cfg.hpAboutChefDesc = 'Chúng tôi chăm chút từng nguyên liệu và từng công đoạn chế biến.';
  S.cfg.hpAboutChefQuote = 'Nấu ăn bằng cả trái tim.';
  S.cfg.hpAboutChefAuthor = '— Bếp trưởng';
  S.cfg.hpAboutChefImg = 'https://example.com/chef.jpg';
`, app.context);
const chefPhilosophyOutput = vm.runInContext('hpAboutUsView(false)', app.context);
for (const content of ['BẾP TÂM HUYẾT', 'Mỗi món ăn là một câu chuyện', 'Chúng tôi chăm chút từng nguyên liệu', 'Nấu ăn bằng cả trái tim.', '— Bếp trưởng', 'https://example.com/chef.jpg']) {
  assert.ok(chefPhilosophyOutput.includes(content), `Custom Cooking Philosophy content should render: ${content}`);
}
assert.ok(chefPhilosophyOutput.includes('hp-aboutpage-chef-img'), 'Cooking Philosophy image should use its responsive image class');
assert.strictEqual(vm.runInContext("hpSafeBannerLink('javascript:alert(1)')", app.context), '');
vm.runInContext("hpSubPage='about'; hpNavTo('#about');", app.context);
assert.strictEqual(vm.runInContext('hpSubPage', app.context), 'home', 'The #about suggestion should navigate back to the homepage About section');
console.log('PASS editable About hero CTA labels, independent internal/external links and URL safety');

// Homepage banner slides expose and render two independently editable CTA buttons.
const bannerApp = loadApplication();
vm.runInContext(`
  S.cfg.banners = [{ id: 'bn_test', tag: 'Test', title: 'Banner test', sub: 'Mô tả', btn: 'Đặt bàn', link: '#booking', btn2: 'Khám phá thực đơn', link2: '#menu' }];
  openBannerModal(0);
`, bannerApp.context);
const bannerModalHtml = bannerApp.elements.get('#dlg').innerHTML;
for (const id of ['bn-btn', 'bn-link', 'bn-btn2', 'bn-link2']) {
  assert.ok(bannerModalHtml.includes(`id="${id}"`), `Banner slide editor is missing ${id}`);
}
assert.ok(bannerModalHtml.includes('Chữ hiển thị trên nút 1'));
assert.ok(bannerModalHtml.includes('Cấu hình nút 1 – Đặt bàn'));
const button1GroupStart = bannerModalHtml.indexOf('Cấu hình nút 1 – Đặt bàn');
const button1TextField = bannerModalHtml.indexOf('id="bn-btn"');
const button1LinkField = bannerModalHtml.indexOf('id="bn-link"');
const button2GroupStart = bannerModalHtml.indexOf('Cấu hình nút 2 – Khám phá thực đơn');
assert.ok(button1GroupStart >= 0 && button1GroupStart < button1TextField, 'Button 1 label must appear inside its configuration group');
assert.ok(button1TextField < button1LinkField && button1LinkField < button2GroupStart, 'Button 1 label and link must be grouped together before button 2 settings');
assert.ok(bannerModalHtml.indexOf('id="bn-tag"') < button1GroupStart, 'Banner tag remains outside the button 1 configuration group');
assert.ok(bannerModalHtml.includes('Cấu hình nút 2 – Khám phá thực đơn'));
assert.ok(bannerModalHtml.includes('Nút 2 – Chữ hiển thị'));
assert.ok(bannerModalHtml.includes('Nút 2 – Đường dẫn'));
assert.ok(bannerModalHtml.includes('id="bn-link-suggestions"'), 'Both CTA URL fields should provide page suggestions');

vm.runInContext(`
  save = function(){};
  dx = function(){};
  render = function(){};
  S.cfg.banners = [{ id: 'bn_test', tag: 'Test', title: 'Banner test', sub: 'Mô tả', btn: 'Đặt bàn', link: '#booking' }];
  tmpBannerImg = 'https://example.com/banner.jpg';
`, bannerApp.context);
for (const [id, value] of [
  ['bn-title', 'Banner tùy chỉnh'],
  ['bn-tag', 'Ưu đãi'],
  ['bn-sub', 'Mô tả banner'],
  ['bn-btn', 'Giữ chỗ ngay'],
  ['bn-link', '#booking'],
  ['bn-btn2', 'Khám phá menu mới'],
  ['bn-link2', 'https://example.com/menu']
]) {
  bannerApp.context.document.getElementById(id).value = value;
}
vm.runInContext('saveBannerSlide(0)', bannerApp.context);
const savedSlide = JSON.parse(vm.runInContext('JSON.stringify(S.cfg.banners[0])', bannerApp.context));
assert.strictEqual(savedSlide.btn, 'Giữ chỗ ngay');
assert.strictEqual(savedSlide.link, '#booking');
assert.strictEqual(savedSlide.btn2, 'Khám phá menu mới');
assert.strictEqual(savedSlide.link2, 'https://example.com/menu');
const savedSlideHtml = vm.runInContext('hpSlideItemHtml(S.cfg.banners[0], 0, false)', bannerApp.context);
assert.ok(savedSlideHtml.includes('Giữ chỗ ngay'), 'CTA 1 custom label should render on banner');
assert.ok(savedSlideHtml.includes('href="#booking"'), 'CTA 1 custom destination should render on banner');
assert.ok(savedSlideHtml.includes('Khám phá menu mới'), 'CTA 2 custom label should render on banner');
assert.ok(savedSlideHtml.includes('href="https://example.com/menu"'), 'CTA 2 custom destination should render on banner');
assert.strictEqual(vm.runInContext("hpSafeBannerLink('javascript:alert(1)')", bannerApp.context), '');
const legacySlideHtml = vm.runInContext("hpSlideItemHtml({title:'Legacy',btn:'Nút cũ',link:'#booking'},0,false)", bannerApp.context);
assert.ok(legacySlideHtml.includes('Nút cũ'), 'Legacy slide CTA 1 should remain compatible');
assert.ok(legacySlideHtml.includes('Khám phá thực đơn'), 'Legacy slide should receive the default second CTA');
assert.ok(legacySlideHtml.includes('href="#menu"'), 'Legacy slide should receive the default menu destination');
console.log('PASS homepage banner slide editor, save and render two independent CTA labels and links');

// The offline QRCode bundle must generate a real matrix without any CDN dependency.
const qrCanvasCalls = { draws: 0 };
const qrTarget = { innerHTML: '', children: [], appendChild(child) { this.children.push(child); } };
const qrDocument = {
  getElementById() { return qrTarget; },
  createElement(tag) {
    assert.strictEqual(tag, 'canvas');
    return { style: {}, setAttribute() {}, getContext() { return { fillStyle: '', fillRect() { qrCanvasCalls.draws++; } }; } };
  }
};
const qrWindow = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'public/assets/vendor/qrcode/qrcode.local.js'), 'utf8'), { window: qrWindow, document: qrDocument });
new qrWindow.QRCode(qrTarget, { text: 'https://example.com/order?table=1', width: 128, height: 128 });
assert.strictEqual(qrTarget.children.length, 1);
assert.ok(qrCanvasCalls.draws > 100, 'QR code should paint a non-empty matrix');
console.log('PASS local offline QRCode generation');

// CDN dependencies and the obsolete, directly served legacy app bundle must be absent.
const publicHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
assert.ok(publicHtml.includes('/assets/vendor/fontawesome/css/all.min.css'));
assert.ok(publicHtml.includes('/assets/vendor/qrcode/qrcode.local.js'));
assert.ok(publicHtml.includes('/frontend/pages/chatbot/index.js'), 'Website entry must load the booking chatbot widget');
const chatbotFrontend = fs.readFileSync(path.join(root, 'frontend/pages/chatbot/index.js'), 'utf8');
assert.ok(chatbotFrontend.includes("fetch('/api/chatbot/message'"), 'Chat widget must use the same-origin chatbot API');
assert.ok(chatbotFrontend.includes('has-preview'), 'Chat widget must stay hidden in the staff preview');
assert.ok(!chatbotFrontend.includes('GEMINI_API_KEY'), 'Gemini API key must never be included in browser code');
assert.doesNotThrow(() => vm.runInContext(chatbotFrontend, app.context, { filename: 'frontend/pages/chatbot/index.js', timeout: 10000 }), 'Chatbot widget must initialize in the public website runtime');
assert.ok(!/fonts\.googleapis\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net/i.test(publicHtml));
assert.ok(!fs.existsSync(path.join(root, 'public/assets/js/legacy-app.js')));
console.log('PASS local vendor asset references and legacy bundle removal');

// Font Awesome CSS is useless without its local webfont binaries: verify every referenced font ships in the project.
const faCssPath = path.join(root, 'public/assets/vendor/fontawesome/css/all.min.css');
const faCss = fs.readFileSync(faCssPath, 'utf8');
const faFontUrls = [...faCss.matchAll(/url\(([^)]+)\)/g)]
  .map((match) => match[1].replace(/^['"]|['"]$/g, ''))
  .filter((url) => !/^(data:|https?:)/i.test(url));
assert.ok(faFontUrls.length >= 4, 'Font Awesome CSS should reference its local webfonts');
for (const url of faFontUrls) {
  assert.ok(fs.existsSync(path.resolve(path.dirname(faCssPath), url)), `Missing Font Awesome asset: ${url}`);
}
const faWebfonts = path.join(root, 'public/assets/vendor/fontawesome/webfonts');
for (const file of ['fa-solid-900.woff2', 'fa-regular-400.woff2', 'fa-brands-400.woff2', 'fa-v4compatibility.woff2']) {
  assert.ok(fs.existsSync(path.join(faWebfonts, file)), `Missing Font Awesome webfont: ${file}`);
}
const releaseIgnore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
assert.ok(!releaseIgnore.split(/\r?\n/).includes('public/assets/vendor/fontawesome/webfonts/'), 'Required Font Awesome webfonts must not be ignored from source releases');
console.log(`PASS Font Awesome CSS, ${faFontUrls.length} referenced local font assets and release inclusion`);

// Test-run artifacts must not be accidentally committed after interrupted runs.
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
assert.ok(gitignore.split(/\r?\n/).includes('test_data.json*'));
assert.ok(gitignore.split(/\r?\n/).includes('test_sessions.json*'));
console.log('PASS interrupted test data is excluded by .gitignore');

vm.runInContext("me=S.users[0]; page='pos';", app.context);
const expectedPages = {
  pos: ['Bàn', 'Đơn hàng'],
  kds: ['Màn hình bếp', 'Chế biến'],
  waiter: ['Ứng dụng phục vụ', 'mang ra'],
  menu: ['Quản lý thực đơn'],
  qr: ['Mã QR'],
  book: ['đặt bàn', 'Đặt bàn'],
  staff: ['Quản lý tài khoản', 'Quản lý nhân viên'],
  attendance: ['chấm công', 'Chấm công'],
  set: ['Cài đặt hệ thống'],
  shift: ['Ca', 'ca'],
  log: ['Nhật ký'],
  report: ['Báo cáo doanh thu'],
  overview: ['Tổng quan', 'Doanh thu'],
  home: ['Hương Vị Việt', 'Tinh Hoa Ẩm Thực Việt']
};

for (const [page, labels] of Object.entries(expectedPages)) {
  vm.runInContext(`page=${JSON.stringify(page)}; render();`, app.context, { timeout: 10000 });
  const html = app.elements.get('#app')?.innerHTML || '';
  assert.ok(html.length > 100, `Page ${page} rendered empty HTML`);
  assert.ok(labels.some((label) => html.toLowerCase().includes(label.toLowerCase())), `Page ${page} did not render expected content`);
  console.log(`PASS frontend page: ${page}`);
}

vm.runInContext('tblM();', app.context);
const tableModal = app.elements.get('#modal')?.innerHTML || '';
assert.ok(tableModal.includes('Quản lý sơ đồ bàn'), 'Table management modal did not render');
console.log('PASS frontend modal: table management');

const qrApp = loadApplication('#qr=1');
vm.runInContext('render();', qrApp.context, { timeout: 10000 });
const qrHtml = qrApp.elements.get('#app')?.innerHTML || '';
assert.ok(qrHtml.length > 100, 'QR order page did not render');
assert.ok(/QR ORDER|Món chính|Thêm/i.test(qrHtml), 'QR order page is missing menu/order content');
console.log('PASS frontend page: customer QR order');

console.log(`\nFrontend smoke tests: ${Object.keys(expectedPages).length + 7} PASS, 0 FAIL`);
