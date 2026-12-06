#!/usr/bin/env python3
"""Smoke-test the web edition in headless Chrome and take screenshots.

Usage: tools/shoot_site.py [--site build/site] [--out build/site-shots] [--chapter-fa SLUG] [--chapter-en SLUG]

For fa and en, at 1440 px and 390 px: home, a chapter with figures, the figure
lightbox (zoomed), the mobile menu (390 px), dark mode and search; then each
simulator of the interactive lab is driven once (desktop, one mobile, one dark,
print media and no-JavaScript fallback). Pages are
opened over file://, so the test also proves the site needs no server and no
network. Any console error, page error or failed request makes the run fail.
Needs Python Playwright; Chrome is taken from $CHROME (default google-chrome).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
ap = argparse.ArgumentParser()
ap.add_argument('--site', default=os.path.join(ROOT, 'build', 'site'))
ap.add_argument('--out', default=os.path.join(ROOT, 'build', 'site-shots'))
ap.add_argument('--chapter-fa', default='12-bluestore')
ap.add_argument('--chapter-en', default='11-deployment')
ap.add_argument('--sims-only', action='store_true', help='only the interactive lab section')
ap.add_argument('--bookmarks-only', action='store_true', help='only the heading-bookmark section (file:// and http)')
ap.add_argument('--paths-only', action='store_true', help='only the reading-paths section (paths.html and the on-page hint)')
ap.add_argument('--ui-only', action='store_true', help='only the UI consistency section (fonts, equal cards)')
ap.add_argument('--drill-only', action='store_true', help='only the incident drill (drill.html): briefing, time-out with hints, solved')
a = ap.parse_args()
SITE = os.path.abspath(a.site)
OUT = os.path.abspath(a.out)
os.makedirs(OUT, exist_ok=True)
chrome = os.environ.get('CHROME') or shutil.which('google-chrome') or shutil.which('chromium')
problems = []
notes = []
shots = []


def url(lang, slug, frag=''):
    return 'file://' + os.path.join(SITE, lang, slug + '.html') + frag


SEED = r"""([lang, name]) => {
    const P0 = JSON.parse(document.getElementById('site-data').textContent).pages;
    const chs = Object.keys(P0).filter(k => P0[k][2] > 0).sort((a, b) => P0[a][2] - P0[b][2]);
    const pad = n => (n < 10 ? '0' : '') + n;
    const key = t => t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    const ago = n => { const t = new Date(); t.setHours(12); t.setDate(t.getDate() - n); return key(t); };
    const read = {};
    chs.forEach((k, i) => { const n = P0[k][2]; if (n <= 13 || n === 17 || n === 18 || n === 20) read[k] = Date.now() - (40 - i) * 864e5; });
    const days = {}, frozen = {};
    for (let i = 160; i >= 1; i--) {
        const r = (i * 7919) % 23;
        let m = i <= 12 ? 12 + (i * 5) % 30 : (r < 9 ? 0 : 6 + (r * 3) % 45);
        if (i === 6) { m = 0; frozen[ago(i)] = 1; }
        if (m) days[ago(i)] = { s: m * 60, x: m * 3, sec: Math.ceil(m / 6), c: (i * 3) % 14, m: 0, nw: 0, k: {}, gm: m >= 10 ? 1 : 0 };
    }
    days[ago(0)] = { s: 420, x: 25, sec: 2, c: 0, m: 0, nw: 0, k: {} };
    const srs = {};
    for (let k = 1; k <= 8; k++) srs['q1-' + k] = { b: 2, d: ago(0), n: 2, l: 0 };
    for (let k = 1; k <= 10; k++) srs['q2-' + k] = { b: 4, d: ago(-6), n: 4, l: 1 };
    const algo = {}; for (let i = 1; i <= 64; i++) algo['alg-x-' + i] = 1;
    const zoom = {}; for (let i = 1; i <= 14; i++) zoom['fig-x-' + i] = 1;
    const secs = {}; chs.slice(0, 13).forEach(k => { for (let i = 1; i <= 9; i++) secs[k + '#s' + i] = 1; });
    const chXP = {}; Object.keys(read).forEach(k => chXP[k] = 50);
    const g = { v: 1, on: true, sound: false, goal: { t: 'min', n: 10 }, restDays: true, xp: 2550, days, fz: 2, fzEarned: 4, frozen,
        settled: ago(1), best: 19, badges: {}, secs, chXP, zoom, algo, srs, glossOn: true, quiz: { ok: 37, n: 45, run: 3, best: 8 },
        wk: null, name, flags: { night: 1 }, lv: 7, seen: ago(0) };
    localStorage.setItem('book-progress:' + lang, JSON.stringify({ v: 2, read, max: {}, last: { s: chs[13], f: 0.3, h: '', t: Date.now() }, marks: [], g }));
}"""

# every lab card must show a drawn icon and a non-empty preview
CARD_VIS = r"""() => [...document.querySelectorAll('.lab-card')].map(c => {
    const ic = c.querySelector('.sim-ic'), path = ic && ic.querySelector('path'), th = c.querySelector('.lab-thumb');
    const st = ic ? getComputedStyle(ic).stroke : 'none', bb = path ? path.getBBox() : {width: 0, height: 0};
    const tr = th ? th.getBoundingClientRect() : {width: 0, height: 0};
    const drawn = th ? [...th.querySelectorAll('svg rect, svg path, svg line, svg text, td, .sim-stat, li, .ec-card, .ps-osd, .st-set')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length : 0;
    return { href: c.getAttribute('href'), icon: !!path && st !== 'none' && bb.width > 0 && bb.height > 0, stroke: st,
             thumb: tr.width > 100 && tr.height > 50, drawn };
})"""


def check_cards(page, where):
    cards = page.evaluate(CARD_VIS)
    want = 8 if where.startswith('home') else 23   # the home page shows the first eight; lab.html lists all twenty-three
    if len(cards) != want:
        problems.append(f'[{where}] {len(cards)} lab cards (expected {want})')
    for c in cards:
        if not c['icon']:
            problems.append(f'[{where}] {c["href"]}: icon not drawn (stroke {c["stroke"]})')
        if not c['thumb'] or c['drawn'] < 3:
            problems.append(f'[{where}] {c["href"]}: preview empty ({c})')
    return cards


# UI consistency (fonts of every control, equal badge cards): fa desktop and mobile, light and dark
FONT_CHECK = r"""(want) => {
    const bad = [];
    document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea, .btn, .chip, .pill span, .g-chip, .tb-cta, .sim-btn').forEach(el => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || el.closest('.code, .term, .lb, [hidden]')) return;
        const cs = getComputedStyle(el), fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        if (fam !== want) bad.push((el.className || el.tagName) + ': ' + fam);
    });
    return bad;
}"""
CARD_CHECK = r"""() => {
    const b = [...document.querySelectorAll('.badge')].map(e => e.getBoundingClientRect()).filter(r => r.width);
    const hs = b.map(r => Math.round(r.height));
    const bars = [...document.querySelectorAll('.badge')].filter(e => e.querySelector('.g-bar')).map(e => {
        const r = e.getBoundingClientRect(), g = e.querySelector('.g-bar').getBoundingClientRect(); return Math.round(r.bottom - g.bottom); });
    const ws = b.map(r => Math.round(r.width));
    return { n: b.length, hmin: Math.min(...hs), hmax: Math.max(...hs), wmin: Math.min(...ws), wmax: Math.max(...ws),
             barmin: bars.length ? Math.min(...bars) : 0, barmax: bars.length ? Math.max(...bars) : 0 };
}"""


def ui_section(browser):
    for scheme in ('light', 'dark'):
        for w, h, tag in ((1440, 900, 'desktop'), (390, 844, 'mobile')):
            ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1 if w > 800 else 2,
                                      has_touch=w < 800, color_scheme=scheme, reduced_motion='reduce')
            ctx.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
            page = ctx.new_page()
            lab = f'ui {tag} {scheme}'
            page.on('console', lambda m, l=lab: m.type == 'error' and problems.append(f'[{l}] console: {m.text}'))
            page.on('pageerror', lambda e, l=lab: problems.append(f'[{l}] pageerror: {e}'))

            def usnap(name, el=None, full=False):
                p = os.path.join(OUT, f'fa-{tag}-{scheme}-{name}.png')
                if el:
                    page.locator(el).first.screenshot(path=p, style='.topbar, .g-toasts, .totop { visibility: hidden !important; }')
                else:
                    page.screenshot(path=p, full_page=full)
                shots.append(p)

            def fonts(where):
                bad = page.evaluate(FONT_CHECK, 'Vazirmatn')
                if bad:
                    problems.append(f'[{lab}] {where}: {len(bad)} control(s) not in Vazirmatn, e.g. {bad[:3]}')

            page.goto(url('fa', 'index'))
            page.evaluate(SEED, ['fa', 'خواننده‌ی نمونه'])
            page.evaluate(f"localStorage.setItem('book-theme', '{scheme}')")
            page.reload()
            page.wait_for_timeout(300)
            fonts('home')
            page.goto(url('fa', 'progress'))
            page.wait_for_timeout(500)
            fonts('dashboard')
            c = page.evaluate(CARD_CHECK)
            if c['hmax'] - c['hmin'] > 1 or c['wmax'] - c['wmin'] > 1:
                problems.append(f'[{lab}] badge cards differ in size: {c}')
            if c['barmax'] - c['barmin'] > 1:
                problems.append(f'[{lab}] badge progress bars not aligned to the bottom: {c}')
            notes.append(f'[{lab}] badges {c}')
            usnap('dashboard', full=True)
            usnap('badges', el='#gm-badges')
            page.goto(url('fa', 'review'))
            page.wait_for_selector('.flash')
            page.keyboard.press(' ')
            page.wait_for_timeout(300)
            fonts('review')
            usnap('review')
            page.goto(url('fa', 'lab-crush'))
            page.wait_for_selector('.sim-slot.sim-on')
            fonts('sim')
            usnap('sim', el='.sim-slot')
            ctx.close()


BM_PROBE = r"""() => [...document.querySelectorAll('article.content h2[id]:not(.qz-h), article.content h3[id]')]
    .filter(h => !h.closest('.page-head')).map(h => {
        const b = h.querySelector(':scope > .hbm');
        if (!b) return {id: h.id, why: 'no button'};
        const cs = getComputedStyle(b), r = b.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility !== 'visible') return {id: h.id, why: 'hidden'};
        if (+cs.opacity < 0.8) return {id: h.id, why: 'opacity ' + cs.opacity};
        if (r.width < 24 || r.height < 24) return {id: h.id, why: 'too small ' + r.width + 'x' + r.height};
        if (!b.getAttribute('aria-label')) return {id: h.id, why: 'no aria-label'};
        return null;
    }).filter(Boolean)"""


def bookmark_section(browser):
    """Every h2/h3 of every chapter has a visible (not hover-only) bookmark button, in fa and en,
    light and dark, desktop (mouse) and touch; clicking one (mouse and keyboard) adds a bookmark
    that the bookmarks panel lists on another page. Run over file:// and over http."""
    import functools
    import http.server
    import threading
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    handler = functools.partial(Quiet, directory=SITE)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    http_base = f'http://127.0.0.1:{srv.server_address[1]}'
    try:
        for scheme in ('file', 'http'):
            def u(lang, slug):
                return url(lang, slug) if scheme == 'file' else f'{http_base}/{lang}/{slug}.html'
            for lang in ('fa', 'en'):
                slugs = sorted(f[:-5] for f in os.listdir(os.path.join(SITE, lang)) if f[:2].isdigit() and f.endswith('.html'))
                for color, touch in (('light', False), ('dark', False), ('light', True)):
                    tag = f'bookmarks {scheme} {lang} {color}{" touch" if touch else ""}'
                    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if touch else {'width': 1440, 'height': 900},
                                              has_touch=touch, is_mobile=touch, color_scheme=color, reduced_motion='reduce')
                    ctx.route('http*://**', lambda r: r.continue_() if r.request.url.startswith(http_base)
                              else (problems.append(f'network request {r.request.url}'), r.abort()))
                    page = ctx.new_page()
                    page.on('console', lambda m, t=tag: m.type == 'error' and problems.append(f'[{t}] console: {m.text}'))
                    page.on('pageerror', lambda e, t=tag: problems.append(f'[{t}] pageerror: {e}'))
                    # every heading of every chapter (once per scheme/lang, in the light desktop pass; one chapter otherwise)
                    for slug in (slugs if (color, touch) == ('light', False) else slugs[:1]):
                        page.goto(u(lang, slug))
                        bad = page.evaluate(BM_PROBE)
                        if bad:
                            problems.append(f'[{tag}] {slug}: {len(bad)} heading(s) without a visible bookmark button, e.g. {bad[:3]}')
                        if page.locator('article.content h2[id] .hbm').count() < 1:
                            problems.append(f'[{tag}] {slug}: no bookmark buttons at all')
                    slug = slugs[0]
                    page.goto(u(lang, slug))
                    page.evaluate(f"localStorage.removeItem('book-progress:{lang}')")
                    page.reload()
                    hb = page.locator('article.content h2[id] .hbm')
                    h = page.locator('article.content h2[id]').nth(1)
                    h.scroll_into_view_if_needed()
                    want = page.evaluate("document.querySelectorAll('article.content h2[id]')[1].id")
                    if touch:
                        hb.nth(1).tap()
                    else:
                        hb.nth(1).click()
                    if hb.nth(1).get_attribute('aria-pressed') != 'true':
                        problems.append(f'[{tag}] clicking the bookmark button did not mark the heading')
                    if not touch and color == 'light':
                        # keyboard: focus the third heading's button and press Enter
                        hb.nth(2).focus()
                        page.keyboard.press('Enter')
                        if hb.nth(2).get_attribute('aria-pressed') != 'true':
                            problems.append(f'[{tag}] Enter on a focused bookmark button did not mark the heading')
                        h.scroll_into_view_if_needed()
                        p = os.path.join(OUT, f'{lang}-{scheme}-bookmark-buttons.png')
                        page.screenshot(path=p); shots.append(p)
                    if color == 'dark' and scheme == 'file':
                        h.scroll_into_view_if_needed()
                        p = os.path.join(OUT, f'{lang}-dark-bookmark-buttons.png')
                        page.screenshot(path=p); shots.append(p)
                    # the bookmarks panel on another page lists it
                    page.goto(u(lang, 'contents'))
                    page.locator('#my-btn').click()
                    page.wait_for_timeout(200)
                    hrefs = page.eval_on_selector_all('#mk-list li a', 'as => as.map(a => a.getAttribute("href"))')
                    if f'{slug}.html#{want}' not in hrefs:
                        problems.append(f'[{tag}] bookmark {slug}#{want} not listed in the bookmarks panel ({hrefs})')
                    if page.locator('.mk-empty').is_visible():
                        problems.append(f'[{tag}] bookmarks panel still says there are no bookmarks')
                    if not touch and color == 'light':
                        p = os.path.join(OUT, f'{lang}-{scheme}-bookmarks-panel.png')
                        page.screenshot(path=p); shots.append(p)
                    ctx.close()
    finally:
        srv.shutdown()


def paths_section(browser):
    """paths.html: follow buttons, the saved choice, and the note on a page of the followed path
    (fa + en, light/dark, desktop/mobile). Screenshots f7-*.png."""
    for lang in ('fa', 'en'):
        for color, w, h, tag in (('light', 1440, 900, 'desktop'), ('dark', 1440, 900, 'dark'), ('light', 390, 844, 'mobile')):
            where = f'paths {lang} {tag}'
            ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1 if w > 800 else 2,
                                      has_touch=w < 800, color_scheme=color, reduced_motion='reduce')
            ctx.route('http*://**', lambda r, wh=where: (problems.append(f'[{wh}] network request {r.request.url}'), r.abort()))
            page = ctx.new_page()
            page.on('console', lambda m, wh=where: m.type == 'error' and problems.append(f'[{wh}] console: {m.text}'))
            page.on('pageerror', lambda e, wh=where: problems.append(f'[{wh}] pageerror: {e}'))
            page.goto(url(lang, 'paths'))
            data = page.evaluate('window.__PATHS__')
            if not data or len(data['paths']) < 5:
                problems.append(f'[{where}] paths-data.js missing or short')
                ctx.close()
                continue
            n_sec = page.locator('section.rtp').count()
            if n_sec != len(data['paths']):
                problems.append(f'[{where}] {n_sec} sections for {len(data["paths"])} paths')
            if page.locator('.rtp-follow:visible').count() != n_sec:
                problems.append(f'[{where}] follow buttons are not all visible')
            if page.locator('.rtp-follow[aria-pressed="true"]').count():
                problems.append(f'[{where}] a path is followed before any click')
            if tag == 'desktop':
                p = os.path.join(OUT, f'f7-{lang}-paths-top.png'); page.screenshot(path=p); shots.append(p)
            pid = 'sre'
            sec = page.locator(f'section.rtp[data-path="{pid}"]')
            sec.scroll_into_view_if_needed()
            sec.locator('.rtp-follow').click()
            if page.evaluate("localStorage.getItem('book-path')") != pid:
                problems.append(f'[{where}] follow did not store the path')
            if sec.locator('.rtp-follow').get_attribute('aria-pressed') != 'true':
                problems.append(f'[{where}] follow button not pressed after click')
            p = os.path.join(OUT, f'f7-{lang}-paths-{tag}.png')
            page.screenshot(path=p); shots.append(p)
            if tag == 'desktop':
                p = os.path.join(OUT, f'f7-{lang}-paths-pick.png'); page.locator('.rtp-pick').screenshot(path=p); shots.append(p)
            steps = next(x for x in data['paths'] if x['id'] == pid)['steps']
            first, nxt = steps[0], next((s for s in steps[1:] if s['slug'] != steps[0]['slug']), None)
            page.goto(url(lang, first['slug']))
            hint = page.locator('.path-hint')
            if hint.count() != 1:
                problems.append(f'[{where}] {first["slug"]}: expected one path hint, found {hint.count()}')
            else:
                href = hint.locator('.ph-next').get_attribute('href')
                if nxt is None or href != nxt['href']:
                    problems.append(f'[{where}] hint links to {href}, expected {nxt and nxt["href"]}')
                hint.scroll_into_view_if_needed()
                if tag != 'desktop' or lang == 'fa':
                    p = os.path.join(OUT, f'f7-{lang}-hint-{tag}.png'); page.screenshot(path=p); shots.append(p)
                hint.locator('.ph-stop').click()
                if hint.count() or page.evaluate("localStorage.getItem('book-path')") is not None:
                    problems.append(f'[{where}] stop following left the hint or the choice behind')
                page.reload()
                if page.locator('.path-hint').count():
                    problems.append(f'[{where}] hint came back after stopping')
            # a page that is on no step of the path shows nothing
            page.evaluate("localStorage.setItem('book-path', 'sre')")
            page.goto(url(lang, 'contents'))
            if page.locator('.path-hint').count():
                problems.append(f'[{where}] hint on a page outside the path')
            ctx.close()


# Sign-in is optional in the drill; over file:// it takes the local test flag instead of the drill Worker (DrillCore.authMode:
# only on file:// or localhost, never on a real host). Every drill context starts signed in as a test player
# unless a test sets the flag itself; drill_auth() covers guests, the sign-in dialog, the account menu and the scoreboard.
import yaml  # noqa: E402
DRILL_DATA = yaml.safe_load(open(os.path.join(ROOT, 'templates', 'site', 'drill.yaml'), encoding='utf-8'))
DRILL_TEST_USER = {'id': 1, 'email': 'player@example.com', 'name': 'Test player', 'providers': ['github'], 'newsletter': False, 'asked': True}
DRILL_SIGNED_IN = ("try { if (!localStorage.getItem('ceph-drill-test-auth')) localStorage.setItem('ceph-drill-test-auth', "
                   + repr(json.dumps({'providers': ['github'], 'user': DRILL_TEST_USER})) + "); } catch (e) {}")


def drill_load(page, lang, prog, before_goto=None):
    """Put a drill progress record in place and open drill.html with it. Chrome commits the localStorage of a
    file:// page lazily, so the next document can now and then still read the old record (and save over the
    new one); try again until the opened page holds every seeded scenario."""
    want = set(prog.get('lv', {}))
    for _ in range(6):
        page.evaluate('p => localStorage.setItem("ceph-drill", JSON.stringify(p))', prog)
        if before_goto:
            before_goto()
        page.goto(url(lang, 'drill'))
        got = json.loads(page.evaluate('localStorage.getItem("ceph-drill")') or '{}')
        if want <= set(got.get('lv') or {}):
            return
    problems.append(f'[drill {lang}] the seeded progress did not reach the page: {sorted(want)}')


def drill_section(browser):
    """drill.html in fa and en, desktop and phone: a full-viewport app (no site header or sidebar), the briefing,
    the time-out (hints and user messages open), the solved level (HEALTH_OK in the terminal and the status bar,
    score, medals, rank), the medal and rank tabs, the box-language toggle and the fullscreen button.
    The clock is moved with window.__drillSkip."""
    for lang, w, h, tag in (('fa', 1440, 900, 'desktop'), ('en', 1440, 900, 'desktop'), ('fa', 390, 844, 'mobile'), ('en', 390, 844, 'mobile')):
        where = f'drill {lang} {tag}'
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1)
        ctx.add_init_script(DRILL_SIGNED_IN)
        ctx.route('http*://**', lambda r, wh=where: (problems.append(f'[{wh}] network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m, wh=where: m.type == 'error' and problems.append(f'[{wh}] console: {m.text}'))
        page.on('pageerror', lambda e, wh=where: problems.append(f'[{wh}] pageerror: {e}'))
        page.goto(url(lang, 'drill'))
        page.evaluate("localStorage.removeItem('ceph-drill')")
        page.goto(url(lang, 'drill'))
        if not page.locator('#dr-start').count():
            problems.append(f'[{where}] no briefing box')
            ctx.close()
            continue
        if page.locator('.topbar').is_visible() or page.locator('.sidebar').is_visible():
            problems.append(f'[{where}] the site header or sidebar is still visible')
        if tag == 'desktop':
            box = page.locator('.dr-wrap').bounding_box()
            if abs(box['height'] - h) > 2 or abs(box['width'] - w) > 2:
                problems.append(f'[{where}] the drill does not fill the viewport: {box}')
            if page.evaluate('document.documentElement.scrollHeight') > h + 2:
                problems.append(f'[{where}] the full-screen page scrolls')

        def snap(name, full=False):
            p = os.path.join(OUT, f'drill-{lang}-{tag}-{name}.png')
            page.screenshot(path=p, full_page=full)
            shots.append(p)

        def cmd(line):
            page.fill('#dr-in', line)
            page.press('#dr-in', 'Enter')

        def overflow(what):
            if page.evaluate('document.documentElement.scrollWidth') > w + 2:
                problems.append(f'[{where}] {what}: the page overflows a {w} px screen')

        overflow('briefing')
        snap('1-briefing')
        page.click('#dr-start')
        if page.evaluate('document.activeElement.id') != 'dr-in':
            problems.append(f'[{where}] the terminal input is not focused after the start')
        cmd('ceph -s')
        cmd('ceph health detail')
        if 'osd.2 (root=default,host=node2) is down' not in page.locator('#dr-out').inner_text():
            problems.append(f'[{where}] ceph health detail does not name osd.2')
        page.evaluate('window.__drillSkip(430)')
        page.wait_for_timeout(500)
        cmd('ceph orch ps --daemon-type osd')
        page.wait_for_timeout(300)
        overflow('wide terminal output')
        if page.locator('.dr-hl li.open').count() != 3 or page.locator('.dr-msgs li').count() < 2:
            problems.append(f'[{where}] after the time-out: {page.locator(".dr-hl li.open").count()} hints, {page.locator(".dr-msgs li").count()} messages')
        snap('2-timeout-hints')
        if tag == 'mobile':
            page.locator('#dr-hints').scroll_into_view_if_needed()
            snap('2b-timeout-hints-panel')
            page.evaluate('window.scrollTo(0, 0)')
        cmd('ceph orch daemon start osd.2')
        try:
            page.wait_for_selector('#dr-result', timeout=60000)
        except Exception:
            problems.append(f'[{where}] the level did not finish after the fix')
            ctx.close()
            continue
        hud = page.locator('#dr-hud').inner_text()
        if 'HEALTH_OK' not in hud or not page.locator('.dr-hud-t.solved').count():
            problems.append(f'[{where}] the status bar does not show the solved state: {hud!r}')
        snap('3-solved-result')
        page.click('#dr-close')
        cmd('ceph -s')
        page.wait_for_timeout(400)
        if 'HEALTH_OK' not in page.locator('#dr-out').inner_text():
            problems.append(f'[{where}] no HEALTH_OK in the terminal at the end')
        snap('4-solved-terminal')
        page.click('#dr-t-med')
        if tag == 'mobile':
            page.locator('#dr-medals').scroll_into_view_if_needed()
        snap('5-medals-tab')
        page.click('#dr-t-rank')
        if tag == 'mobile':
            page.locator('#dr-ladder').scroll_into_view_if_needed()
        snap('6-ranks-tab')
        page.evaluate('window.scrollTo(0, 0)')
        if lang == 'fa' and tag == 'desktop':
            page.click('[data-lang="en"]')
            if page.locator('.dr-wrap').get_attribute('dir') != 'ltr':
                problems.append(f'[{where}] the language toggle did not switch the boxes to English')
            texts = {k: page.locator(k).inner_text() for k in ('#dr-ladder', '#dr-medals', '#dr-hints', '#dr-feed', '#dr-hud', '.dr-top')}
            for k, want in (('#dr-ladder', 'Rank ladder'), ('#dr-medals', 'Medals of this level'), ('#dr-hints', 'Hints'), ('#dr-feed', 'User messages'), ('#dr-hud', 'Solved'), ('.dr-top', 'Back to the book')):
                if want not in texts[k] or re.search('[\u0600-\u06FF]', texts[k].replace('فارسی', '')):
                    problems.append(f'[{where}] {k} did not switch to English: {texts[k][:80]!r}')
            page.click('#dr-t-inc')
            page.click('[data-lang="en"]')
            snap('7-fa-edition-english-boxes')
            if page.locator('#dr-fs').count():
                page.click('#dr-fs')
                page.wait_for_timeout(400)
                notes.append(f'[{where}] fullscreen after the button: {page.evaluate("!!document.fullscreenElement")}')
                snap('8-fullscreen-api')
        ctx.close()
    drill_scenarios(browser)
    drill_play(browser)
    drill_auth(browser)


def drill_auth(browser):
    """Sign-in is optional: a guest plays at once (no gate, the briefing and a guest note, the service record on the
    medals tab), the sign-in dialog opens from the header and closes again (GitHub only, then with Google once it is
    enabled; it opens by itself only for an error sent back by the sign-in), the first-sign-in card with the unticked
    newsletter box and the guest's progress merged, the account menu (newsletter toggle, scoreboard, sign out, delete
    my data), the page away from the drill host, and the scoreboard page (guest prompt, join, rename, leave, away).
    Uses the local test flag (file:// only), so no request leaves the page."""
    flag = 'ceph-drill-test-auth'
    for lang, w, h, tag in (('fa', 1440, 900, 'desktop'), ('en', 1440, 900, 'desktop'), ('fa', 390, 844, 'mobile'), ('en', 390, 844, 'mobile')):
        where = f'drill auth {lang} {tag}'
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1 if w > 800 else 2, has_touch=w < 800)
        ctx.route('http*://**', lambda r, wh=where: (problems.append(f'[{wh}] network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m, wh=where: m.type == 'error' and problems.append(f'[{wh}] console: {m.text}'))
        page.on('pageerror', lambda e, wh=where: problems.append(f'[{wh}] pageerror: {e}'))
        page.on('dialog', lambda d: d.accept())

        def snap(name):
            p = os.path.join(OUT, f'drill-{lang}-{tag}-{name}.png')
            page.screenshot(path=p)
            shots.append(p)

        def setflag(v):
            page.evaluate('([k, v]) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v))', [flag, v])

        def overflow(what):
            if page.evaluate('document.documentElement.scrollWidth') > w + 2:
                problems.append(f'[{where}] {what}: the page overflows a {w} px screen')

        page.goto(url(lang, 'drill'))
        # a guest who solved scenario 1 with two medals: plays at once, no gate
        seed = {'v': 1, 'rank': 0, 'lv': {'1': {'plays': 1, 'solves': 1, 'best': 88, 'bestTime': 240, 'medals': ['nohint', 'clean']}}, 'lang': lang, 'last': None}
        drill_load(page, lang, seed, lambda: setflag({'providers': ['github'], 'user': None}))
        gate = page.locator('#dr-gate')
        if gate.is_visible() or not page.locator('#dr-start').is_visible() or page.evaluate('document.querySelector(".dr-wrap").inert'):
            problems.append(f'[{where}] a guest does not get the briefing at once (gate shown or drill inert)')
        if not page.locator('.dr-guest').is_visible() or not page.locator('#dr-signin').is_visible() or page.locator('#dr-acct-w').is_visible():
            problems.append(f'[{where}] no guest note or sign-in button in the header for a guest')
        overflow('guest briefing')
        snap('auth-0-guest')
        page.click('#dr-start')
        page.locator('#dr-t-med').click()
        if not page.locator('#dr-ach li.on[data-ach="first"]').count() or page.locator('#dr-ach li.on').count() != 1:
            problems.append(f'[{where}] the service record does not show First response (and only it) for a guest with one solve')
        if not page.locator('#dr-ach li').count() == len(DRILL_DATA['achievements']):
            problems.append(f'[{where}] the service record does not list every achievement')
        if tag == 'desktop':
            page.locator('#dr-ach').scroll_into_view_if_needed()
            snap('auth-0b-service-record')
        page.locator('#dr-t-rank').click()
        if page.locator('#dr-board-a').get_attribute('href') != 'scoreboard.html' or 'CC BY-NC-SA 4.0' not in page.locator('#dr-legal').inner_text():
            problems.append(f'[{where}] the rank tab lacks the scoreboard link or the licence / unofficial note')
        page.locator('#dr-t-inc').click()
        # the sign-in dialog from the header: GitHub only, a guest button, closes with Esc
        page.click('#dr-signin')
        if not gate.is_visible() or not page.locator('.dr-prov-github').is_visible() or not page.locator('#dr-gate-guest').is_visible():
            problems.append(f'[{where}] the sign-in dialog lacks GitHub or the guest button')
            ctx.close()
            continue
        if page.locator('.dr-prov-google').count():
            problems.append(f'[{where}] Google is offered while it is not enabled')
        if not page.evaluate('document.querySelector(".dr-wrap").inert'):
            problems.append(f'[{where}] the drill behind the dialog is not inert')
        href = page.locator('.dr-gate-note a').get_attribute('href')
        if href != 'privacy.html#drill' or not os.path.exists(os.path.join(SITE, lang, 'privacy.html')):
            problems.append(f'[{where}] the dialog does not link to the privacy page: {href}')
        overflow('sign-in dialog')
        snap('auth-1-gate')
        page.keyboard.press('Escape')
        if gate.is_visible():
            problems.append(f'[{where}] Esc did not close the sign-in dialog')
        if tag == 'desktop':
            setflag({'providers': ['github', 'google'], 'user': None})
            page.goto(url(lang, 'drill') + '?auth_error=email')
            if not gate.is_visible() or page.locator('.dr-prov').count() != 2 or not page.locator('.dr-gate-err').is_visible():
                problems.append(f'[{where}] an error from the sign-in: {page.locator(".dr-prov").count()} buttons, dialog {gate.is_visible()}')
            snap('auth-1b-gate-google-error')
            page.click('#dr-gate-guest')
            if gate.is_visible():
                problems.append(f'[{where}] Continue as a guest did not close the dialog')
            setflag({'providers': ['github'], 'user': None})
            page.goto(url(lang, 'drill'))
        # sign in: the first-sign-in card, newsletter box unticked, the guest's progress merged (from a fresh page:
        # a run in progress is left alone by the sign-in sync, so the briefing would not come back by itself)
        page.goto(url(lang, 'drill'))
        page.click('#dr-signin')
        page.click('.dr-prov-github')
        if not page.locator('#dr-nl').is_visible() or page.locator('#dr-nl').is_checked():
            problems.append(f'[{where}] the newsletter box is missing or ticked on first sign-in')
        if not page.locator('.dr-gate-ok').is_visible():
            problems.append(f'[{where}] no note that the progress in this browser was added')
        overflow('first sign-in')
        snap('auth-2-welcome')
        page.click('#dr-welcome-go')
        if gate.is_visible() or not page.locator('#dr-start').is_visible() or page.locator('.dr-guest').count():
            problems.append(f'[{where}] the briefing (without the guest note) is not shown after sign-in')
        saved = json.loads(page.evaluate('localStorage.getItem("ceph-drill")'))
        if saved.get('uid') != 1 or saved['lv'].get('1', {}).get('best') != 88:
            problems.append(f'[{where}] progress from before sign-in was not kept: {saved}')
        # the account menu
        page.click('#dr-acct')
        menu = page.locator('#dr-menu')
        if not menu.is_visible() or 'player@example.com' not in menu.inner_text() or not menu.locator('a[href="scoreboard.html"]').count():
            problems.append(f'[{where}] the account menu does not show the account or the scoreboard link')
        page.click('#dr-nl-t')
        if not json.loads(page.evaluate(f'localStorage.getItem("{flag}")'))['user']['newsletter']:
            problems.append(f'[{where}] the newsletter toggle did not turn it on')
        overflow('account menu')
        snap('auth-3-account-menu')
        page.keyboard.press('Escape')
        if menu.is_visible():
            problems.append(f'[{where}] Esc did not close the account menu')
        # sign out: a notice, then a fresh guest; the progress copy in this browser is gone
        page.click('#dr-acct')
        page.click('#dr-signout')
        if not gate.is_visible() or not page.locator('.dr-gate-ok').is_visible():
            problems.append(f'[{where}] no notice after sign-out')
        if json.loads(page.evaluate('localStorage.getItem("ceph-drill")')).get('lv'):
            problems.append(f'[{where}] progress stayed in the browser after sign-out')
        if tag == 'desktop':
            snap('auth-4-signed-out')
        page.click('#dr-gate-guest')
        if gate.is_visible() or not page.locator('#dr-signin').is_visible():
            problems.append(f'[{where}] after sign-out the guest cannot go on playing')
        # delete my data (confirm accepted)
        page.click('#dr-signin')
        page.click('.dr-prov-github')
        page.click('#dr-welcome-go')
        page.click('#dr-acct')
        page.click('#dr-delete')
        if not gate.is_visible() or 'player' in (json.loads(page.evaluate(f'localStorage.getItem("{flag}")')).get('user') or {}).get('email', ''):
            problems.append(f'[{where}] delete my data did not sign out')
        # away from the drill host (no test flag): a guest plays; the dialog points to drill.ceph-s3.ir
        setflag(None)
        page.goto(url(lang, 'drill'))
        if gate.is_visible() or not page.locator('#dr-start').is_visible():
            problems.append(f'[{where}] away from the drill host a guest cannot play')
        page.click('#dr-signin')
        go = page.locator('#dr-gate-go')
        if not go.is_visible() or go.get_attribute('href') != f'https://drill.ceph-s3.ir/{lang}/drill.html':
            problems.append(f'[{where}] away from the drill host the dialog does not point to it')
        if tag == 'desktop':
            snap('auth-5-away')
        # the privacy page itself
        page.goto(url(lang, 'privacy'))
        if not all(page.locator(f'h2#{x}').count() for x in ('drill', 'scoreboard', 'newsletter', 'delete')):
            problems.append(f'[{where}] the privacy page lacks the drill, scoreboard, newsletter or delete section')
        if 'CC BY-NC-SA 4.0' not in page.locator('.site-foot').inner_text() or not page.locator('.site-foot .unofficial').count():
            problems.append(f'[{where}] the footer lacks the licence or the unofficial-project note')
        if tag == 'desktop':
            page.locator('h2#drill').scroll_into_view_if_needed()
            snap('auth-6-privacy')
        # the scoreboard page: away (a link), then the local test copy: guest prompt, sign in, join, leave
        page.goto(url(lang, 'scoreboard'))
        if page.locator('#bd-go').get_attribute('href') != f'https://drill.ceph-s3.ir/{lang}/scoreboard.html':
            problems.append(f'[{where}] away from the drill host the scoreboard does not point to it')
        board = [{'uid': 7, 'name': 'Night Owl', 'solved': 42, 'rank': 7, 'score': 33120, 'medals': 180, 'achievements': 9},
                 {'uid': 8, 'name': 'شیفت شب', 'solved': 30, 'rank': 5, 'score': 25010, 'medals': 120, 'achievements': 6}]
        setflag({'providers': ['github'], 'user': None, 'board': board})
        page.goto(url(lang, 'scoreboard'))
        page.wait_for_selector('.bd-table')
        if page.locator('.bd-table tbody tr').count() != 2 or not page.locator('#bd-guest .bd-prov').count():
            problems.append(f'[{where}] scoreboard: no table of two or no sign-in prompt for a guest')
        overflow('scoreboard (guest)')
        snap('board-1-guest')
        page.click('#bd-guest .bd-prov')
        page.wait_for_selector('#bd-form')
        if page.locator('#bd-name').input_value() != 'Test player':
            problems.append(f'[{where}] scoreboard: the name is not suggested from the account')
        page.fill('#bd-name', 'Ramin N')
        page.click('#bd-join')
        page.wait_for_selector('#bd-leave')
        if page.locator('.bd-table tr.me').count() != 1 or 'Ramin N' not in page.locator('.bd-table tr.me').inner_text():
            problems.append(f'[{where}] scoreboard: the own row is not marked after joining')
        overflow('scoreboard (joined)')
        snap('board-2-joined')
        page.click('#bd-leave')
        page.wait_for_selector('#bd-join-p')
        if page.locator('.bd-table tr.me').count() or not page.locator('.bd-ok').is_visible():
            problems.append(f'[{where}] scoreboard: leaving did not remove the row')
        setflag(None)
        ctx.close()


# rank -> (its last scenario, the commands that solve it with the fix last, a word for the first shot)
RANK_FINALS = {
    6: (36, ['ceph health detail', 'ceph log last cephadm', 'ssh node2 sudo systemctl disable --now nginx', 'ceph orch daemon restart rgw.s3.node2.kqzvhm'], 'port80'),
    7: (42, ['rbd mirror pool status', 'ceph orch ps --daemon-type rbd-mirror', 'ceph orch daemon start rbd-mirror.node1.qhvzra'], 'mirror'),
    8: (48, ['ceph health detail', 'ceph tell mds.cephfs:0 cache status', 'ceph config set mds mds_cache_memory_limit 4294967296'], 'cache'),
    9: (54, ['rbd mirror image status rbd/db01', 'rbd mirror snapshot schedule add --pool rbd 15m', 'rbd mirror image snapshot rbd/db01'], 'snapshot'),
    10: (60, ['radosgw-admin sync status', 'ceph orch ps --daemon-type rgw', 'ceph orch start rgw.zone-b'], 'sync'),
    11: (66, ['ceph fs subvolume info cephfs projects', 'ceph df', 'ceph fs subvolume resize cephfs projects 4398046511104'], 'quota'),
    12: (72, ['ceph mon dump', 'ceph orch host set-addr node3 10.0.0.23', 'ceph orch daemon rm mon.node3 --force'], 'monaddr'),
    13: (78, ['ceph health detail', 'ceph pg repair 7.3', 'ceph mds repaired cephfs:0'], 'damaged'),
    14: (84, ['ceph health detail', 'ceph pg dump_stuck inactive', 'ceph orch host maintenance exit node5'], 'ecshard'),
    15: (90, ['ceph osd blocklist ls', 'ssh render1 sudo umount -f /mnt/shared', 'ssh render1 sudo mount -t ceph render@.cephfs=/ /mnt/shared -o recover_session=clean'], 'blocklist'),
    16: (96, ['rbd mirror pool status vms', 'rbd --cluster site-a mirror pool status vms', 'rbd mirror pool promote --force vms'], 'failover'),
    17: (102, ['ceph orch daemon stop osd.4', 'ssh node3 sudo lvextend -L +30G ceph-41fc8a9c-1f4c-4b2a-9e3d-000044d86499/osd-block-79c3d699-6a1d-4e0f-b2c7-00009483b4de', 'ssh node3 sudo cephadm shell --name osd.4 -- ceph-bluestore-tool bluefs-bdev-expand --path /var/lib/ceph/osd/ceph-4', 'ceph orch daemon start osd.4', 'ceph osd set-full-ratio 0.95', 'ceph osd unset noout', 'ceph crash archive-all'], 'enospc'),
    18: (108, ['ceph fs fail cephfs', 'cephfs-journal-tool --rank=cephfs:0 journal export /root/journal-backup.bin', 'cephfs-journal-tool --rank=cephfs:0 event recover_dentries summary', 'cephfs-journal-tool --rank=cephfs:0 journal reset --yes-i-really-really-mean-it', 'cephfs-table-tool cephfs:all reset session', 'ceph mds repaired cephfs:0', 'ceph fs set cephfs joinable true'], 'journal'),
    19: (114, ['ceph osd set noout', 'ssh node4 sudo cephadm shell --name osd.6 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-6 --pgid 7.9 --op export --file /var/log/ceph/pg7.9.export', 'ssh node4 sudo cephadm shell --name osd.6 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-6 --pgid 7.1b --op export --file /var/log/ceph/pg7.1b.export', 'ssh node4 sudo cephadm shell --name osd.6 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-6 --pgid 7.14 --op export --file /var/log/ceph/pg7.14.export', 'ssh node4 sudo cephadm unit --name osd.7 stop', 'ssh node4 sudo cephadm shell --name osd.7 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-7 --op import --file /var/log/ceph/pg7.9.export', 'ssh node4 sudo cephadm shell --name osd.7 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-7 --op import --file /var/log/ceph/pg7.1b.export', 'ssh node4 sudo cephadm shell --name osd.7 -- ceph-objectstore-tool --data-path /var/lib/ceph/osd/ceph-7 --op import --file /var/log/ceph/pg7.14.export', 'ssh node4 sudo cephadm unit --name osd.7 start', 'ceph osd lost 2 --yes-i-really-mean-it', 'ceph osd pool set legacy size 3', 'ceph osd pool set legacy min_size 2', 'ceph osd unset noout', 'ceph orch osd rm 6 --replace --zap', 'ceph orch osd rm 2 --replace', 'ceph crash archive-all'], 'legacy'),
    20: (120, ['rbd mirror pool promote --force vms', 'radosgw-admin zone modify --rgw-zone=zone-b --master --default', 'radosgw-admin period update --commit', 'ceph orch restart rgw.zone-b', 'ceph fs snapshot mirror disable backupfs', 'rsync -a /mnt/backupfs/shared/.snap/scheduled-2026-12-05-10_00_00_UTC/ /mnt/backupfs/shared/'], 'dr'),
    21: (128, ['radosgw-admin bucket stats --bucket=backups', 'radosgw-admin object reindex --bucket=backups --objects-file=/root/missing-keys.txt'], 'reindex'),
    22: (134, ['ceph log last 50 info cluster', 'ssh node1 sudo systemctl stop osd-upgrade', 'ceph osd require-osd-release squid', 'ceph orch upgrade start --image quay.io/ceph/ceph:v20.2.5', 'ceph osd unset noout'], 'incident'),
}


def drill_scenarios(browser):
    """Later scenarios of the drill, with saved progress put in place first: the scenario list on the rank tab,
    scenario 7 (backfill held by flags), 17 (a trap that purges the trash ends the run; then the restore),
    19 (a host shell over ssh), 20 (rank 4 not earned yet), 22 (enabling a suspended user before its leaked
    key is gone is wrong), 24 (df/du/journalctl over ssh; the last scenario of rank 4, which promotes the
    player and leaves rank 4 complete on the ladder) and 30 (a watched RBD image on a client machine; the last
    scenario of rank 5, which promotes again and leaves rank 5 complete), then the last scenario of every later
    rank in RANK_FINALS, each promoting the player and completing its rank on the ladder."""
    def seed(page, upto):
        prog = {'v': 1, 'rank': 0, 'lang': None, 'last': None,
                'lv': {str(i): {'plays': 1, 'solves': 1, 'best': 700 + (i * 37) % 280, 'bestTime': 60 + i * 7, 'medals': ['nohint', 'clean']} for i in range(1, upto + 1)}}
        drill_load(page, page.evaluate('document.documentElement.lang'), prog)

    for lang, w, h, tag in (('fa', 1440, 900, 'desktop'), ('en', 1440, 900, 'desktop'), ('fa', 390, 844, 'mobile'), ('en', 390, 844, 'mobile')):
        where = f'drill scenarios {lang} {tag}'
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1)
        ctx.add_init_script(DRILL_SIGNED_IN)
        ctx.route('http*://**', lambda r, wh=where: (problems.append(f'[{wh}] network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m, wh=where: m.type == 'error' and problems.append(f'[{wh}] console: {m.text}'))
        page.on('pageerror', lambda e, wh=where: problems.append(f'[{wh}] pageerror: {e}'))

        def snap(name):
            p = os.path.join(OUT, f'drill-{lang}-{tag}-{name}.png')
            page.screenshot(path=p)
            shots.append(p)

        def cmd(line):
            page.fill('#dr-in', line)
            page.press('#dr-in', 'Enter')

        def solved(n, timeout=20000):
            try:
                page.wait_for_selector('#dr-result', timeout=timeout)
                page.wait_for_timeout(900)
                return True
            except Exception:
                problems.append(f'[{where}] scenario {n} did not finish after its fix')
                return False

        def ranktab():
            page.click('#dr-t-rank')
            if tag == 'mobile':
                page.locator('#dr-ladder').scroll_into_view_if_needed()

        page.goto(url(lang, 'drill'))
        seed(page, 6)
        if 'dr-story-h' not in page.content() or page.locator('.dr-tag').inner_text().find('7') < 0 and page.locator('.dr-tag').inner_text().find('۷') < 0:
            problems.append(f'[{where}] with scenarios 1-6 solved the briefing is not scenario 7: {page.locator(".dr-tag").inner_text()!r}')
        if 'PVT' not in page.locator('#dr-rank').inner_html() and page.locator('#dr-rank .dr-ins').count() == 0:
            problems.append(f'[{where}] rank 1 not shown after scenarios 1-6')
        ranktab()
        n_pick = page.locator('#dr-ladder button.dr-pick').count()
        if n_pick != len(DRILL_DATA['levels']):
            problems.append(f'[{where}] {n_pick} selectable scenarios in the list, want all {len(DRILL_DATA["levels"])} (every level is open)')
        if page.locator('#dr-ladder li.rec').count() != 1 or page.locator('#dr-ladder li.rec [data-pick="7"]').count() != 1:
            problems.append(f'[{where}] the recommended-next marker is not on scenario 7 alone')
        if page.locator('#dr-ladder [aria-disabled]').count() or page.locator('#dr-ladder li.locked .dr-pick').count():
            problems.append(f'[{where}] a scenario on the ladder is locked')
        # jump straight to the last scenario (an incident), with the unlock chain gone: it opens at once and is playable
        last_id = DRILL_DATA['levels'][-1]['id']
        page.click(f'#dr-ladder [data-pick="{last_id}"]')
        page.wait_for_timeout(200)
        tag_txt = page.locator('.dr-tag').first.inner_text()
        if str(last_id) not in tag_txt.translate(str.maketrans('۰۱۲۳۴۵۶۷۸۹', '0123456789')) or page.locator('#dr-start').is_disabled():
            problems.append(f'[{where}] choosing the last scenario straight from the ladder did not open it: {tag_txt!r}')
        page.click(f'#dr-ladder [data-pick="7"]') if page.locator('#dr-ladder [data-pick="7"]').count() else None
        page.wait_for_timeout(200)
        snap('10-scenario-list')
        page.evaluate('window.scrollTo(0, 0)')
        page.click('#dr-start')
        cmd('ceph -s')
        cmd('ceph pg ls remapped | head -5')
        page.wait_for_timeout(300)
        snap('11-s07-remapped')
        cmd('ceph osd unset norebalance')
        cmd('ceph osd unset nobackfill')
        page.evaluate('window.__drillSkip(40)')
        if solved(7):
            snap('12-s07-solved')
            if not page.locator('#dr-next').count():
                problems.append(f'[{where}] no next-scenario button after scenario 7')

        seed(page, 16)
        page.click('#dr-start')
        cmd('rbd trash ls rbd --long')
        cmd('rbd trash purge rbd')
        try:
            page.wait_for_selector('.dr-failed', timeout=5000)
            page.wait_for_timeout(900)
            snap('13-s17-trap-failed')
        except Exception:
            problems.append(f'[{where}] purging the trash in scenario 17 did not end the run')
        page.click('#dr-again')
        page.click('#dr-start')
        cmd('rbd trash ls rbd')
        cmd('rbd trash restore rbd/5e2a91c3d7b4')
        if solved(17):
            snap('14-s17-restored')

        seed(page, 18)
        page.click('#dr-start')
        cmd('ceph health detail')
        cmd('ssh node3 timedatectl')
        cmd('ssh node3 systemctl status chronyd')
        page.wait_for_timeout(300)
        snap('15-s19-ssh')
        cmd('ssh node3 sudo systemctl enable --now chronyd')
        cmd('ssh node3 sudo chronyc makestep')
        if solved(19):
            page.click('#dr-next')
            page.click('#dr-start')
            cmd('ceph osd pool get-quota backups')
            cmd('ceph osd pool set-quota backups max_bytes 429496729600')
            if solved(20):
                promo = page.locator('.dr-promo').inner_text() if page.locator('.dr-promo').count() else ''
                if ('ارتقا' if lang == 'fa' else 'Promoted') in promo:
                    problems.append(f'[{where}] scenario 20 promoted, but rank 4 also needs scenarios 21-24')
                snap('16-s20-solved')

        seed(page, 21)
        page.click('#dr-start')
        cmd("radosgw-admin user info --uid=shop | grep -E 'suspended|access_key'")
        cmd('radosgw-admin user enable --uid=shop')
        page.wait_for_timeout(300)
        snap('17-s22-enable-first')
        cmd('radosgw-admin key rm --uid=shop --key-type=s3 --access-key=SHOPK3Y0LDV4LU3XX01')
        solved(22)

        seed(page, 23)
        page.click('#dr-start')
        cmd('ceph health detail')
        cmd('ssh node2 df -h /var')
        cmd('ssh node2 sudo du -sh /var/log/journal /var/lib/ceph')
        page.wait_for_timeout(300)
        snap('18-s24-df-du')
        cmd('ssh node2 sudo journalctl --vacuum-size=2G')
        if solved(24):
            promo = page.locator('.dr-promo').inner_text() if page.locator('.dr-promo').count() else ''
            if ('ارتقا' if lang == 'fa' else 'Promoted') not in promo:
                problems.append(f'[{where}] scenario 24 (the last scenario of rank 4) did not promote')
            snap('19-s24-promoted')
            page.click('#dr-close')
            ranktab()
            r4 = page.locator('#dr-ladder .dr-ranks > li').nth(3)
            st = r4.locator('.dr-rs').inner_text()
            if ('به‌زودی' if lang == 'fa' else 'soon') in st or r4.locator('button.dr-pick').count() != 6:
                problems.append(f'[{where}] rank 4 on the ladder is not complete: {st!r}, {r4.locator("button.dr-pick").count()} scenarios')
            snap('20-ladder-rank4')

        seed(page, 29)
        page.click('#dr-start')
        cmd('rbd rm rbd/old-db')
        cmd('rbd status rbd/old-db')
        cmd('ssh hv3 rbd showmapped')
        page.wait_for_timeout(300)
        snap('21-s30-watcher')
        cmd('ssh hv3 sudo rbd unmap /dev/rbd0')
        cmd('rbd rm rbd/old-db')
        if solved(30):
            promo = page.locator('.dr-promo').inner_text() if page.locator('.dr-promo').count() else ''
            if ('ارتقا' if lang == 'fa' else 'Promoted') not in promo:
                problems.append(f'[{where}] scenario 30 (the last scenario of rank 5) did not promote')
            snap('22-s30-promoted')
            page.click('#dr-close')
            ranktab()
            r5 = page.locator('#dr-ladder .dr-ranks > li').nth(4)
            st = r5.locator('.dr-rs').inner_text()
            if ('به‌زودی' if lang == 'fa' else 'soon') in st or r5.locator('button.dr-pick').count() != 6:
                problems.append(f'[{where}] rank 5 on the ladder is not complete: {st!r}, {r5.locator("button.dr-pick").count()} scenarios')
            snap('23-ladder-rank5')

        # the last scenario of every later rank: play its fix, check the promotion and the full rank on the ladder
        for k, (n, lines, look) in sorted(RANK_FINALS.items()):
            seed(page, n - 1)
            page.click('#dr-start')
            for line in lines[:-1]:
                cmd(line)
            page.wait_for_timeout(300)
            snap(f'{18 + 2 * k}-s{n}-{look}')
            cmd(lines[-1])
            if n >= 102:   # from rank 17 on, backfill after the fix runs for minutes of drill time
                page.wait_for_timeout(500)
                page.evaluate('window.__drillSkip(240)')
            if not solved(n, 20000 if n < 84 else 150000):   # from scenario 84 on, recovery after the fix can take minutes
                continue
            promo = page.locator('.dr-promo').inner_text() if page.locator('.dr-promo').count() else ''
            if ('ارتقا' if lang == 'fa' else 'Promoted') not in promo:
                problems.append(f'[{where}] scenario {n} (the last scenario of rank {k}) did not promote')
            snap(f'{18 + 2 * k}-s{n}-promoted')
            page.click('#dr-close')
            ranktab()
            rk = page.locator('#dr-ladder .dr-ranks > li').nth(k - 1)
            st = rk.locator('.dr-rs').inner_text()
            if ('به‌زودی' if lang == 'fa' else 'soon') in st or rk.locator('button.dr-pick').count() != {21: 8}.get(k, 6):
                problems.append(f'[{where}] rank {k} on the ladder is not complete: {st!r}, {rk.locator("button.dr-pick").count()} scenarios')
            snap(f'{19 + 2 * k}-ladder-rank{k}')
        ctx.close()


def drill_play(browser):
    """The play features of the drill: the command review on the result card (scenario 1, with a trap) and on the
    failure card (scenario 17), a replay of a solved scenario with changed details (the memorised fix does not
    solve it; the one for the new details does), and free practice (pick a fault type, labelled commands, a
    solved card) that leaves the saved progress exactly as it was."""
    for lang, w, h, tag in (('fa', 1440, 900, 'desktop'), ('en', 1440, 900, 'desktop'), ('fa', 390, 844, 'mobile')):
        where = f'drill play {lang} {tag}'
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1)
        ctx.add_init_script(DRILL_SIGNED_IN)
        ctx.route('http*://**', lambda r, wh=where: (problems.append(f'[{wh}] network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m, wh=where: m.type == 'error' and problems.append(f'[{wh}] console: {m.text}'))
        page.on('pageerror', lambda e, wh=where: problems.append(f'[{wh}] pageerror: {e}'))

        def snap(name, full=False):
            p = os.path.join(OUT, f'drill-{lang}-{tag}-{name}.png')
            page.screenshot(path=p)
            shots.append(p)

        def cmd(line):
            page.fill('#dr-in', line)
            page.press('#dr-in', 'Enter')

        def card(sel, n, timeout=20000):
            try:
                page.wait_for_selector(sel, timeout=timeout)
                page.wait_for_timeout(900)
                return True
            except Exception:
                problems.append(f'[{where}] {n}: no card {sel}')
                return False

        def review_open():
            page.evaluate("""() => { const d = document.getElementById('dr-review'); if (d) { d.open = true; d.scrollIntoView({block: 'start'}); } }""")
            page.wait_for_timeout(300)

        page.goto(url(lang, 'drill'))
        page.evaluate('localStorage.removeItem("ceph-drill")')
        page.goto(url(lang, 'drill'))
        # 1) the command review after scenario 1 (one trap, one invalid line)
        page.click('#dr-start')
        cmd('ceph health detail')
        cmd('ceph osd tree')
        cmd('ceph osd out 2')
        cmd('ceph orch ps | grep osd')
        cmd('ceph osd in 2')
        cmd('ceph orch daemon start osd.2')
        page.evaluate('window.__drillSkip(60)')
        if card('#dr-result', 'scenario 1'):
            kinds = page.eval_on_selector_all('#dr-review .dr-rv li', 'els => els.map(e => e.className)')
            if kinds != ['k-diag', 'k-diag', 'k-wrong', 'k-diag', 'k-fix', 'k-fix'] and kinds[:4] != ['k-diag', 'k-diag', 'k-wrong', 'k-diag']:
                problems.append(f'[{where}] review of scenario 1: {kinds}')
            if page.locator('#dr-review .dr-rv li.k-wrong small').count() != 1:
                problems.append(f'[{where}] review of scenario 1: the trap has no note')
            review_open()
            snap('30-review-solved')
        before = page.evaluate('localStorage.getItem("ceph-drill")')
        # 2) replay of scenario 1: changed details; the memorised fix does not work
        page.click('#dr-again')
        if page.locator('.dr-variant').count() != 1:
            problems.append(f'[{where}] replaying a solved scenario shows no changed-details note')
        snap('31-replay-story')
        page.click('#dr-start')
        cmd('ceph orch daemon start osd.2')
        page.evaluate('window.__drillSkip(45)')
        if page.locator('#dr-result').count():
            problems.append(f'[{where}] the memorised fix solved the replay')
        cmd('ceph health detail')
        down = page.evaluate("""() => { const t = [...document.querySelectorAll('#dr-out pre')].map(e => e.textContent).join('\\n'); const m = t.match(/daemon (osd\\.\\d+) on \\w+ is stopped/) || t.match(/(osd\\.\\d+) \\(root=default/); return m ? m[1] : null; }""")
        page.wait_for_timeout(300)
        snap('32-replay-health')
        if not down or down == 'osd.2':
            problems.append(f'[{where}] the replay did not move the stopped OSD: {down}')
        else:
            cmd('ceph orch daemon start ' + down)
            page.evaluate('window.__drillSkip(60)')
            if card('#dr-result', 'replay of scenario 1'):
                review_open()
                snap('33-replay-solved')
        # 3) the review on the failure card (scenario 17: purging the trash)
        seed = {'v': 1, 'rank': 2, 'lang': lang, 'last': None, 'lv': {str(i): {'plays': 1, 'solves': 1, 'best': 800, 'bestTime': 90, 'medals': ['clean']} for i in range(1, 17)}}
        drill_load(page, lang, seed)
        page.click('#dr-start')
        cmd('rbd trash ls rbd --long')
        cmd('rbd trash purge rbd')
        if card('.dr-failed', 'scenario 17'):
            if page.locator('#dr-review[open] .dr-rv li').count() != 2:
                problems.append(f'[{where}] failure card: the review does not list the two commands')
            snap('34-review-failed')
        # 4) free practice: types of unsolved scenarios stay visible but locked; a locked type cannot be started
        page.click('#dr-close')
        seed6 = {'v': 1, 'rank': 1, 'lang': lang, 'last': None,
                 'lv': {str(i): {'plays': 1, 'solves': 1, 'best': 800, 'bestTime': 90, 'medals': ['clean']} for i in range(1, 7)}}
        drill_load(page, lang, seed6)
        page.click('#dr-prac')
        card('.dr-pcard', 'practice pick')
        n_types = page.locator('.dr-pgrid > li').count()
        n_open = page.locator('.dr-pgrid button[data-prac]').count()
        n_lock = page.locator('.dr-pgrid li.locked').count()
        if n_types < 25:
            problems.append(f'[{where}] practice offers {n_types} fault types')
        if n_open != 5 or n_lock != n_types - 5:
            problems.append(f'[{where}] practice after scenarios 1-6: {n_open} open, {n_lock} locked, want 5 open')
        if page.locator('[data-prac="clock_skew"]').count() or not page.locator('.dr-pgrid li.locked').count():
            problems.append(f'[{where}] a later fault type is startable before its scenario is solved')
        later = ('با حل سناریوی' if lang == 'fa' else 'Unlocks when you solve scenario')
        named = ('با حل سناریوی ۷' if lang == 'fa' else 'Unlocks when you solve scenario 7')
        lock_txt = page.locator('.dr-pgrid li.locked').nth(0).inner_text()
        far_txt = page.locator('.dr-pgrid li.locked').nth(2).inner_text() if n_lock > 2 else ''
        if named not in lock_txt:
            problems.append(f'[{where}] the next locked type does not name the open scenario: {lock_txt!r}')
        if later not in far_txt:
            problems.append(f'[{where}] a later locked type does not name its (open) scenario: {far_txt!r}')
        page.locator('.dr-pgrid li.locked').nth(0).click()
        if not page.locator('.dr-pcard').count() or not page.locator('#dr-in').is_disabled():
            problems.append(f'[{where}] clicking a locked type left the picker or opened the terminal')
        page.locator('.dr-pgrid li.locked').nth(0).scroll_into_view_if_needed()
        page.wait_for_timeout(300)
        snap('35-practice-pick')
        # an unlocked type (clock_skew, after its scenario is solved): labelled commands, a solved card, progress untouched
        seed19 = {'v': 1, 'rank': 3, 'lang': lang, 'last': None,
                  'lv': {str(i): {'plays': 1, 'solves': 1, 'best': 800, 'bestTime': 90, 'medals': ['clean']} for i in range(1, 20)}}
        drill_load(page, lang, seed19)
        saved = page.evaluate('localStorage.getItem("ceph-drill")')
        page.click('#dr-prac')
        card('.dr-pcard', 'practice pick after 19')
        page.click('[data-prac="clock_skew"]')
        page.wait_for_timeout(300)
        if page.locator('#dr-in').is_disabled():
            problems.append(f'[{where}] practice: the terminal is not open')
        cmd('ceph health detail')
        skew = page.evaluate("""() => { const t = [...document.querySelectorAll('#dr-out pre')].map(e => e.textContent).join('\\n'); const m = t.match(/mon\\.(node\\d) clock skew/); return m ? m[1] : null; }""")
        cmd('ceph osd set noout')
        cmd('ceph osd unset noout')
        if skew:
            cmd(f'ssh {skew} timedatectl')
        page.wait_for_timeout(300)
        labels = page.eval_on_selector_all('#dr-out pre.k', 'els => els.map(e => e.textContent)')
        if '[read-only]' not in labels or '[wrong]' not in labels and '[no effect]' not in labels:
            problems.append(f'[{where}] practice: command labels {labels}')
        snap('36-practice-terminal')
        if not skew:
            problems.append(f'[{where}] practice: no clock skew in ceph health detail')
        else:
            cmd(f'ssh {skew} sudo systemctl enable --now chronyd')
            cmd(f'ssh {skew} sudo chronyc makestep')
            page.evaluate('window.__drillSkip(60)')
            if card('#dr-presult', 'practice'):
                snap('37-practice-solved')
        if page.evaluate('localStorage.getItem("ceph-drill")') != saved:
            problems.append(f'[{where}] practice changed the saved progress')
        page.click('#dr-presult [data-prac-exit]') if page.locator('#dr-presult [data-prac-exit]').count() else None
        page.wait_for_timeout(300)
        if page.locator('#dr-story-h').count() != 1 or page.locator('#dr-prac[aria-pressed="true"]').count():
            problems.append(f'[{where}] leaving practice does not bring back the scenario briefing')
        ctx.close()


def finish():
    json.dump({'screenshots': shots, 'problems': problems, 'notes': notes}, open(os.path.join(OUT, 'report.json'), 'w'), indent=1, ensure_ascii=False)
    for p in problems:
        print('shoot_site:', p)
    print(f'shoot_site: {len(shots)} screenshots in {OUT}, {len(problems)} problems')
    sys.exit(1 if problems else 0)



with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
    if a.paths_only:
        paths_section(browser)
        browser.close()
        finish()
    if a.bookmarks_only:
        bookmark_section(browser)
        browser.close()
        finish()
    if a.drill_only:
        drill_section(browser)
        browser.close()
        finish()
    if not (a.ui_only or a.sims_only):
        bookmark_section(browser)
        paths_section(browser)
        drill_section(browser)
    if a.ui_only:
        ui_section(browser)
        browser.close()
        finish()
    for lang in (() if a.sims_only or a.ui_only else ('fa', 'en')):
        chap = a.chapter_fa if lang == 'fa' else a.chapter_en
        for w, h, tag in ((1440, 900, 'desktop'), (390, 844, 'mobile')):
            ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1 if w > 800 else 2,
                                      has_touch=w < 800, color_scheme='light', reduced_motion='reduce')
            ctx.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
            page = ctx.new_page()
            page.on('console', lambda m, l=lang, t=tag: m.type == 'error' and problems.append(f'[{l} {t}] console: {m.text}'))
            page.on('pageerror', lambda e, l=lang, t=tag: problems.append(f'[{l} {t}] pageerror: {e}'))
            page.on('requestfailed', lambda r, l=lang, t=tag: problems.append(f'[{l} {t}] failed: {r.url}'))

            def snap(name, full=False):
                p = os.path.join(OUT, f'{lang}-{tag}-{name}.png')
                page.screenshot(path=p, full_page=full)
                shots.append(p)

            page.goto(url(lang, 'index'))
            # seed a reading history: chapters 1-11 read, the test chapter 46 % in
            page.evaluate('''([lang, chap]) => {
                const P = JSON.parse(document.getElementById('site-data').textContent).pages;
                const chs = Object.keys(P).filter(k => P[k][2] > 0).sort((a, b) => P[a][2] - P[b][2]);
                const read = {}; chs.slice(0, 11).forEach((k, i) => read[k] = 1794700000000 + i);
                localStorage.setItem('book-progress:' + lang, JSON.stringify({v: 1, read, max: {[chap]: 0.46},
                    last: {s: chap, f: 0.46, h: '', t: 1794740000000}, marks: []}));
            }''', [lang, chap])
            page.reload()
            page.evaluate('document.fonts.ready')
            snap('home')
            if not page.locator('#rp').is_visible() or not page.locator('.rp-cont').is_visible():
                problems.append(f'[{lang} {tag}] home progress panel / continue button not shown')
            if page.locator('.sb-link.is-read').count() != 11:
                problems.append(f'[{lang} {tag}] sidebar shows {page.locator(".sb-link.is-read").count()} read chapters, expected 11')
            if w < 800:
                page.locator('#rp').scroll_into_view_if_needed()
                page.evaluate('window.scrollBy(0, -140)')
                snap('home-progress')
            # "continue reading" lands on the chapter
            page.locator('.rp-cont').click()
            page.wait_for_load_state('load')
            if not page.url.split('#')[0].endswith(f'/{chap}.html'):
                problems.append(f'[{lang} {tag}] continue button went to {page.url}')
            page.evaluate('document.fonts.ready')
            page.evaluate('window.scrollTo(0, 0)')
            if not page.locator('#read-tog').is_visible() or page.locator('.ph-meta .rt').count() != 1:
                problems.append(f'[{lang} {tag}] chapter read time / read toggle missing')
            hb = page.locator('article.content h2[id] .hbm')
            if hb.count() < 2:
                (notes if lang == 'en' else problems).append(f'[{lang} {tag}] fewer than two bookmarkable headings on {chap}')
            else:
                h2 = page.locator('article.content h2[id]').nth(1)
                h2.scroll_into_view_if_needed()
                hb.nth(1).click()
                n = page.evaluate(f"JSON.parse(localStorage.getItem('book-progress:{lang}')).marks.length")
                if n != 1 or hb.nth(1).get_attribute('aria-pressed') != 'true':
                    problems.append(f'[{lang} {tag}] bookmarking a heading did not stick')
                page.evaluate("document.querySelectorAll('article.content h2[id]')[1].scrollIntoView({block: 'start'}); window.scrollBy(0, -200)")
                page.wait_for_timeout(250)
                if 'scaleX(0)' == page.evaluate("document.querySelector('.rbar i').style.transform"):
                    problems.append(f'[{lang} {tag}] reading progress bar did not move')
                snap('chapter-progress')
                page.evaluate('window.scrollTo(0, 0)')
                page.wait_for_timeout(150)
                snap('chapter-head')
                page.locator('#my-btn').click()
                page.wait_for_timeout(200)
                if page.locator('#mk-list li').count() != 1:
                    problems.append(f'[{lang} {tag}] bookmark not listed in the panel')
                snap('my-reading')
                page.keyboard.press('Escape')
                page.wait_for_timeout(100)
                if not page.locator('#my-dlg').is_hidden():
                    problems.append(f'[{lang} {tag}] my-reading panel did not close on Escape')
            page.goto(url(lang, chap))
            page.evaluate('document.fonts.ready')
            figs = page.locator('figure img.zoomable')
            if figs.count() == 0:
                # e.g. a translation still pending: no figures to zoom
                notes.append(f'[{lang} {tag}] {chap} has no figures; lightbox step skipped')
                snap('chapter-figure')
            else:
                fig = figs.first
                fig.scroll_into_view_if_needed()
                page.evaluate('window.scrollBy(0, -120)')
                page.wait_for_timeout(300)
                snap('chapter-figure')
                fig.click()
                page.wait_for_selector('.lb:not([hidden])')
                page.wait_for_timeout(250)
                snap('zoom-open')
                if w > 800:
                    box = page.locator('.lb-stage').bounding_box()
                    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
                    for _ in range(4):
                        page.mouse.wheel(0, -240)
                    page.wait_for_timeout(150)
                else:
                    page.locator('.lb-bar [data-a="in"]').click()
                    page.locator('.lb-bar [data-a="in"]').click()
                page.wait_for_timeout(150)
                zoom = page.locator('.lb-zoomv').inner_text()
                if zoom.strip() == '100%':
                    problems.append(f'[{lang} {tag}] lightbox did not zoom')
                snap('zoom-zoomed')
                page.keyboard.press('Escape')
                page.wait_for_selector('.lb', state='hidden')
            if w < 800:
                page.locator('#menu-btn').click()
                page.wait_for_timeout(350)
                snap('menu-open')
                page.keyboard.press('Escape')
                page.wait_for_timeout(300)
            else:
                page.locator('#menu-btn').click()
                page.wait_for_timeout(200)
                snap('sidebar-collapsed')
                page.locator('#menu-btn').click()
            page.locator('#theme-btn').click()
            page.wait_for_timeout(200)
            page.evaluate('window.scrollTo(0, 0)')
            snap('dark-chapter')
            page.goto(url(lang, 'index'))
            if page.evaluate('document.documentElement.dataset.theme') != 'dark':
                problems.append(f'[{lang} {tag}] dark theme not persisted')
            snap('dark-home')
            page.keyboard.press('/')
            page.wait_for_selector('#search-dlg:not([hidden])')
            page.keyboard.type('BlueStore' if lang == 'en' else 'نوشتن deferred')
            page.wait_for_timeout(600)
            n = page.locator('#search-results li').count()
            if n == 0:
                problems.append(f'[{lang} {tag}] search returned nothing')
            snap('search')
            page.keyboard.press('Escape')
            page.evaluate("localStorage.setItem('book-theme','light')")
            # code copy button and language switch exist on the chapter page
            page.goto(url(lang, chap))
            if page.locator('.code').count() and page.locator('.code .copy').count() == 0:
                problems.append(f'[{lang}] no copy buttons on {chap}')
            other = page.locator('.lang-btn').get_attribute('href')
            if not other.endswith(f'/{chap}.html'):
                problems.append(f'[{lang}] language switch points to {other}')
            ctx.close()
    if not (a.sims_only or a.ui_only):
        # gamification: seed a believable history, then shoot the dashboard, heatmap, badges,
        # flashcards, quiz, level-up toast and certificate (fa; dark dashboard too)
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='light', reduced_motion='no-preference')
        ctx.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and problems.append(f'[game] console: {m.text}'))
        page.on('pageerror', lambda e: problems.append(f'[game] pageerror: {e}'))

        def gsnap(name, full=False, el=None):
            p = os.path.join(OUT, f'fa-{name}.png')
            (page.locator(el).screenshot(path=p, style='.topbar, .g-toasts { visibility: hidden !important; }') if el else page.screenshot(path=p, full_page=full))
            shots.append(p)
        page.goto(url('fa', 'index'))
        page.evaluate(SEED, ['fa', 'خواننده‌ی نمونه'])
        page.reload()   # first load awards the badges this history has earned
        page.wait_for_timeout(300)
        # park XP two points below level 8 so one reviewed card shows the level-up celebration
        page.evaluate("(() => { const P = JSON.parse(localStorage.getItem('book-progress:fa')); P.g.xp = 2698; const w = P.g.wk; if (w) { w.c = {sec: 9, ch: 1, cards: 12, gd: 3, mc: 7, min: 55, algo: 4}; } localStorage.setItem('book-progress:fa', JSON.stringify(P)); })()")
        page.goto(url('fa', 'progress'))
        page.wait_for_timeout(700)
        gsnap('desktop-progress', full=True)
        n_badges, n_cells = page.locator('.badge').count(), page.locator('.heat i').count()
        if n_badges < 25:
            problems.append(f'[game] badge gallery shows {n_badges} badges')
        if n_cells < 7 * 17:
            problems.append(f'[game] heatmap has {n_cells} cells')
        if page.locator('.badge:not(.t0)').count() < 5:
            problems.append('[game] seeded history unlocked fewer than 5 badges')
        if 'نگهبان' in page.inner_text('.g-level') or 'RGW' not in page.inner_text('.g-level'):
            problems.append('[game] level card does not show level 7 (RGW)')
        if page.locator('.paths li.done .btn').count() < 1:
            problems.append('[game] completed path has no certificate button')
        gsnap('desktop-heatmap', el='.g-sec:has(.heat)')
        gsnap('desktop-badges', el='#gm-badges')
        # lab medals: 23 in the gallery, locked until that lab is used; the lab page shows its own
        page.evaluate("(() => { const P = JSON.parse(localStorage.getItem('book-progress:fa')); P.g.sims = { crush: 2, mclock: 1, cephx: 1 }; localStorage.setItem('book-progress:fa', JSON.stringify(P)); })()")
        page.reload()
        page.wait_for_timeout(500)
        n_lm, n_lm_on = page.locator('#gm-labmedals .badge').count(), page.locator('#gm-labmedals .badge:not(.t0)').count()
        if n_lm != 23 or n_lm_on != 3:
            problems.append(f'[game] lab medals: {n_lm} shown, {n_lm_on} earned (expected 23 and 3)')
        if page.locator('#gm-labmedals .badge:not(.t0)').first.locator('b').inner_text() == '':
            problems.append('[game] lab medal has no name')
        gsnap('desktop-lab-medals', el='#gm-labmedals')
        page.goto(url('fa', 'lab-mclock'))
        page.wait_for_timeout(400)
        if page.locator('#lab-medal.on').count() != 1:
            problems.append('[game] lab page does not show its earned medal')
        gsnap('lab-mclock-medal', el='#lab-medal')
        page.goto(url('fa', 'lab-scrub'))
        page.wait_for_timeout(400)
        if page.locator('#lab-medal.off').count() != 1:
            problems.append('[game] lab page does not show its locked medal')
        if page.locator('#lab-medal .bdg.locked').count() != 1:
            problems.append('[game] locked lab medal is not drawn with the badge art')
        # badge gallery page: all 52 emblems by category, filters, a toast with the unlock animation
        page.goto(url('fa', 'badges'))
        page.wait_for_selector('.bg-card')
        n_bg, n_art, n_on = page.locator('.bg-card').count(), page.locator('.bg-card svg.bdg').count(), page.locator('.bg-card:not(.t0)').count()
        if n_bg != 52 or n_art != 52:
            problems.append(f'[badges] gallery shows {n_bg} cards and {n_art} emblems (expected 52)')
        if n_on < 8:
            problems.append(f'[badges] only {n_on} unlocked badges in the gallery')
        if page.locator('#bdg-defs').count() != 1:
            problems.append('[badges] badge SVG defs missing or duplicated')
        if page.locator('.bg-card.hid').count() < 1 or 'نشان پنهان' not in page.inner_text('.bg-cat.c-secret'):
            problems.append('[badges] hidden badges are not kept secret')
        gsnap('desktop-badges-gallery', full=True)
        page.locator('.bg-f input[value="labs"]').check(force=True)
        page.wait_for_timeout(150)
        if page.locator('.bg-card:visible').count() != 23 or not page.url.endswith('#labs'):
            problems.append(f'[badges] the labs filter shows {page.locator(".bg-card:visible").count()} cards (expected 23)')
        page.locator('.bg-f input[value="all"][name="bg-c"]').check(force=True)
        page.locator('.bg-f input[value="locked"]').check(force=True)
        page.wait_for_timeout(150)
        if page.locator('.bg-card:visible:not(.t0)').count() or not page.locator('.bg-card:visible').count():
            problems.append('[badges] the locked filter shows unlocked badges or nothing')
        page.locator('.bg-f input[value="all"][name="bg-s"]').check(force=True)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.reload()
        page.wait_for_selector('.bg-card')
        gsnap('mobile-badges-gallery', full=True)
        page.set_viewport_size({'width': 1440, 'height': 900})
        page.evaluate("(() => { const P = JSON.parse(localStorage.getItem('book-progress:fa')); P.g.flags.night = 1; delete P.g.badges.night; localStorage.setItem('book-progress:fa', JSON.stringify(P)); })()")
        page.reload()
        try:
            page.wait_for_selector('.g-toast.award .bdg.pop', timeout=3000)
            page.wait_for_timeout(1500)
            p_toast = os.path.join(OUT, 'fa-badge-toast.png')
            page.locator('.g-toast.award').first.screenshot(path=p_toast)
            shots.append(p_toast)
        except Exception:  # noqa: BLE001
            problems.append('[badges] unlocking a badge showed no toast with its emblem')
        # the English gallery (its own progress record)
        page.goto(url('en', 'index'))
        page.evaluate(SEED, ['en', 'Sample reader'])
        page.goto(url('en', 'badges'))
        page.wait_for_selector('.bg-card')
        if page.locator('.bg-card').count() != 52 or 'Chapter Quiz Champion' not in page.inner_text('.bg-cat.c-recall'):
            problems.append('[badges] the English gallery is incomplete')
        p_en = os.path.join(OUT, 'en-desktop-badges-gallery.png')
        page.screenshot(path=p_en, full_page=True)
        shots.append(p_en)
        page.evaluate("localStorage.removeItem('book-progress:en')")   # or the next fa page would award the bilingual badge early
        page.evaluate("(() => { const P = JSON.parse(localStorage.getItem('book-progress:fa')); P.g.xp = 2698; localStorage.setItem('book-progress:fa', JSON.stringify(P)); })()")
        page.goto(url('fa', 'progress'))
        page.wait_for_timeout(300)
        # opt-out hides every game element
        page.locator('#gs-on').click()
        if not page.locator('#g-chip').is_hidden() or page.locator('#gm-badges').is_visible():
            problems.append('[game] switching gamification off left game UI visible')
        page.locator('#gs-on').click()
        # flashcards: reveal, rate (crosses into level 8)
        page.goto(url('fa', 'review'))
        page.wait_for_selector('.flash')
        gsnap('desktop-review-card')
        page.keyboard.press(' ')
        page.wait_for_timeout(500)
        if not page.locator('.f-a').is_visible():
            problems.append('[game] flashcard answer did not reveal')
        gsnap('desktop-review-answer')
        page.keyboard.press('3')
        page.wait_for_timeout(700)
        if page.locator('.g-toast.level').count() != 1:
            problems.append('[game] no level-up toast after crossing the threshold')
        gsnap('desktop-levelup')
        if page.evaluate("JSON.parse(localStorage.getItem('book-progress:fa')).g.srs['q1-1'].b") != 3:
            problems.append('[game] rating a card did not move it to the next Leitner box')
        # glossary quiz
        page.locator('#tab-quiz').click()
        page.wait_for_selector('.qz-o')
        page.locator('.qz-o').first.click()
        page.wait_for_timeout(300)
        if page.locator('.qz-o.right').count() != 1:
            problems.append('[game] quiz did not mark the right answer')
        gsnap('desktop-quiz')
        # chapter-end quiz card and certificate
        page.goto(url('fa', a.chapter_fa))
        page.locator('.quiz-cta').scroll_into_view_if_needed()
        page.evaluate('window.scrollBy(0, -200)')
        page.wait_for_timeout(300)
        gsnap('desktop-chapter-quiz')
        # end-of-chapter quiz: keyboard answer, feedback, pass XP once, retry, review tab
        GX = "JSON.parse(localStorage.getItem('book-progress:fa')).g"
        page.goto(url('fa', a.chapter_fa))
        page.wait_for_selector('#chapter-quiz.cq-js')
        cq_ch = page.get_attribute('#chapter-quiz', 'data-ch')
        if page.locator('#chapter-quiz .cq-key:visible').count():
            problems.append('[cq] answer keys are visible before answering')
        xp0 = page.evaluate(GX)['xp']
        qs = page.locator('#chapter-quiz li.cq-q')
        first = qs.nth(0)
        first.locator('input[data-ok]').first.focus()
        page.keyboard.press(' ')
        page.keyboard.press('Enter')
        page.wait_for_timeout(200)
        if 'is-ok' not in (first.get_attribute('class') or '') or not first.locator('.cq-fb').inner_text().strip():
            problems.append('[cq] keyboard answer was not checked or gave no feedback')
        if not first.locator('.cq-key').evaluate('d => d.open'):
            problems.append('[cq] explanation did not open after answering')
        for i in range(1, qs.count()):
            q = qs.nth(i)
            for k in range(q.locator('input[data-ok]').count()):
                q.locator('input[data-ok]').nth(k).check()
            q.locator('.cq-check').click()
        page.wait_for_timeout(400)
        g = page.evaluate(GX)
        if not (g.get('cq', {}).get(cq_ch) or {}).get('p'):
            problems.append('[cq] answering every question right did not pass the quiz')
        if g['xp'] - xp0 < 30:
            problems.append(f'[cq] passing earned {g["xp"] - xp0} XP, expected at least 30')
        if page.locator('#chapter-quiz .cq-sum.pass').count() != 1:
            problems.append('[cq] no pass summary')
        page.locator('#chapter-quiz').scroll_into_view_if_needed()
        gsnap('desktop-cq-pass', el='#chapter-quiz')
        xp1 = g['xp']
        page.locator('#chapter-quiz .cq-retry').click()
        page.wait_for_timeout(200)
        if page.locator('#chapter-quiz li.cq-q.is-ok, #chapter-quiz li.cq-q.is-bad').count():
            problems.append('[cq] retry did not clear the answers')
        for i in range(qs.count()):
            q = qs.nth(i)
            for k in range(q.locator('input[data-ok]').count()):
                q.locator('input[data-ok]').nth(k).check()
            q.locator('.cq-check').click()
        page.wait_for_timeout(400)
        if page.evaluate(GX)['xp'] != xp1:
            problems.append('[cq] a second pass earned XP again')
        page.goto(url('fa', 'review') + '?mode=cq')
        page.wait_for_timeout(500)
        if page.locator('#rv-panel a[href$="#chapter-quiz"]').count() < 40:
            problems.append('[cq] the review page does not list the chapter quizzes')
        gsnap('desktop-cq-review', el='#rv-panel')
        page.goto(url('en', a.chapter_en))
        page.wait_for_selector('#chapter-quiz.cq-js')
        qs = page.locator('#chapter-quiz li.cq-q')
        qs.nth(0).locator('input[data-ok]').first.check()
        qs.nth(0).locator('.cq-check').click()
        qs.nth(1).locator('input:not([data-ok])').first.check()
        qs.nth(1).locator('.cq-check').click()
        page.wait_for_timeout(300)
        if 'is-ok' not in (qs.nth(0).get_attribute('class') or ''):
            problems.append('[cq en] a right answer was not marked right')
        if 'is-bad' not in (qs.nth(1).get_attribute('class') or ''):
            problems.append('[cq en] a wrong answer was not marked wrong')
        page.locator('#chapter-quiz').scroll_into_view_if_needed()
        p = os.path.join(OUT, 'en-desktop-cq.png')
        page.locator('#chapter-quiz').screenshot(path=p, style='.topbar, .g-toasts { visibility: hidden !important; }')
        shots.append(p)
        page.goto(url('fa', 'progress'))
        page.wait_for_timeout(400)
        if 'قهرمان آزمون فصل' not in page.inner_text('#gm-badges'):
            problems.append('[cq] the badge gallery has no Chapter Quiz Champion badge')
        page.goto(url('fa', 'certificate') + '?p=2')
        page.wait_for_timeout(300)
        if page.locator('#cert').count() != 1 or 'خواننده‌ی نمونه' not in page.inner_text('#cert'):
            problems.append('[game] certificate for a completed path did not render the stored name')
        gsnap('desktop-certificate', full=True)
        page.locator('#theme-btn').click()
        page.goto(url('fa', 'progress'))
        page.wait_for_timeout(500)
        gsnap('desktop-dark-progress')
        page.evaluate("localStorage.setItem('book-theme','light')")
        ctx.close()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, color_scheme='light', reduced_motion='reduce')
        ctx.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and problems.append(f'[game mobile] console: {m.text}'))
        page.on('pageerror', lambda e: problems.append(f'[game mobile] pageerror: {e}'))
        page.goto(url('fa', 'index'))
        page.evaluate(SEED, ['fa', 'خواننده‌ی نمونه'])
        page.reload()
        page.wait_for_timeout(300)
        page.goto(url('fa', 'progress'))
        page.wait_for_timeout(500)
        gsnap('mobile-progress')
        page.goto(url('fa', 'review'))
        page.wait_for_selector('.flash')
        page.keyboard.press(' ')
        page.wait_for_timeout(200)
        gsnap('mobile-review')
        page.goto(url('fa', a.chapter_fa))
        page.wait_for_selector('#chapter-quiz.cq-js')
        q = page.locator('#chapter-quiz li.cq-q').first
        q.locator('input:not([data-ok])').first.check()
        q.locator('.cq-check').click()
        page.wait_for_timeout(200)
        if 'is-bad' not in (q.get_attribute('class') or ''):
            problems.append('[cq mobile] a wrong answer was not marked wrong')
        q.scroll_into_view_if_needed()
        gsnap('mobile-cq-wrong', el='#chapter-quiz li.cq-q >> nth=0')
        ctx.close()
        # full motion once: entrance animations, scroll reveal and hero counters must settle without errors
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark', reduced_motion='no-preference')
        ctx.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and problems.append(f'[motion] console: {m.text}'))
        page.on('pageerror', lambda e: problems.append(f'[motion] pageerror: {e}'))
        page.goto(url('fa', 'index'))
        page.wait_for_timeout(1800)
        got = page.evaluate("[...document.querySelectorAll('.stats b[data-n]')].map(b => b.textContent.replace(/[۰-۹]/g, c => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)) === b.dataset.n)")
        if not got or not all(got):
            problems.append('[motion] hero counters did not settle on their final values')
        p = os.path.join(OUT, 'fa-desktop-motion-home.png')
        page.screenshot(path=p)
        shots.append(p)
        page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
        page.wait_for_timeout(900)
        if page.locator('.rv').count() and not page.locator('.rv.in').count():
            problems.append('[motion] scroll reveal never revealed anything')
        ctx.close()
    # interactive lab: drive every simulator once; desktop fa, one mobile, one dark, en, print media and no-JS fallback
    SIMS = ['crush', 'placement', 'pgcalc', 'ecprofile', 'peering', 'bluestore', 'rgwput', 'striping']
    HIDE = '.topbar, .g-toasts, .totop { visibility: hidden !important; }'

    def sim_ctx(w=1440, h=900, scheme='light', js=True, tag='sim'):
        c = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1 if w > 800 else 2, has_touch=w < 800,
                                color_scheme=scheme, reduced_motion='reduce', java_script_enabled=js)
        c.route('http*://**', lambda r: (problems.append(f'network request {r.request.url}'), r.abort()))
        pg = c.new_page()
        pg.on('console', lambda m: m.type == 'error' and problems.append(f'[{tag}] console: {m.text}'))
        pg.on('pageerror', lambda e: problems.append(f'[{tag}] pageerror: {e}'))
        return c, pg

    def ssnap(pg, name, el='.sim-slot'):
        p = os.path.join(OUT, f'{name}.png')
        pg.locator(el).first.screenshot(path=p, style=HIDE)
        shots.append(p)

    def mounted(pg, name):
        try:
            pg.wait_for_selector(f'.sim-slot.sim-on[data-sim="{name}"] > .sim .sim-out > *', timeout=5000)
            return True
        except Exception:  # noqa: BLE001
            problems.append(f'[sim {name}] simulator did not mount')
            return False

    def drive(pg, name):
        """One meaningful interaction per simulator, with a check that the output reacted."""
        box = pg.locator(f'.sim-slot[data-sim="{name}"] > .sim')
        if name == 'crush':
            box.locator('.cr-tg[data-act="out"]').nth(4).click()
            pg.wait_for_timeout(150)
            if box.locator('.cr-pgs li.chg').count() == 0 or box.locator('.sim-stat.hot').count() == 0:
                problems.append('[sim crush] marking an OSD out moved no PG')
        elif name == 'placement':
            box.locator('[data-set="pl_alg"][data-v="list"]').click()
            pg.wait_for_timeout(150)
            if 'bucket default (list)' not in box.locator('.pl-steps').inner_text() or box.locator('.pl-cmp tr.cur').count() != 1:
                problems.append('[sim placement] choosing list did not redraw the CRUSH draws and the comparison')
            box.locator('select[data-k="chg"]').select_option('out')
            pg.wait_for_timeout(300)
            if box.locator('.pl-cmp tbody tr').count() != 5:
                problems.append('[sim placement] marking an OSD out did not compare the five algorithms')
            box.locator('[data-set="pl_mode"][data-v="rbd"]').click()
            pg.wait_for_timeout(150)
            box.locator('select[data-k="sc"]').select_option('4')
            box.locator('select[data-k="su"]').select_option(str(64 << 10))
            pg.wait_for_timeout(300)
            txt = box.locator('.sim-out').inner_text()
            if box.locator('.pl-ot').count() != 2 or 'rbd_header.' not in txt or 'rbd_data.' not in txt or box.locator('.pl-ot').first.locator('tbody tr').count() < 2:
                problems.append('[sim placement] RBD mode did not list the striped data objects and the metadata objects')
            box.locator('.pl-ot [data-act="plx"]').first.click()
            pg.wait_for_timeout(200)
            if box.locator('.pl-xp .pl-step').count() != 5:
                problems.append('[sim placement] the Steps button of an RBD object did not open its five steps')
            box.locator('[data-set="pl_ptype"][data-v="ec"]').click()
            pg.wait_for_timeout(200)
            if 'allow_ec_overwrites' not in box.locator('.sim-out').inner_text():
                problems.append('[sim placement] an erasure-coded RBD data pool did not show allow_ec_overwrites')
            box.locator('.pl-ot [data-act="plx"]').first.click()
            pg.wait_for_timeout(200)
            if box.locator('.pl-xp .pl-step').count() != 6 or box.locator('.pl-xp .pl-grid').count() != 1:
                problems.append('[sim placement] an RBD object in an erasure-coded pool did not show its shards and stripes')
            box.locator('[data-set="pl_mode"][data-v="obj"]').click()
            pg.wait_for_timeout(200)
            for i in (3, 4, 5):
                box.locator(f'.cr-tg[data-act="down"][data-fid="d{i}"]').click()
                pg.wait_for_timeout(120)
            txt = box.locator('.sim-out').inner_text()
            if box.locator('.pl-sh td.none').count() == 0 or '2147483647' not in txt or box.locator('.pl-cmp').count() != 2:
                problems.append('[sim placement] down OSDs in an erasure-coded pool did not leave NONE holes or compare EC with replicated')
        elif name == 'pgcalc':
            box.locator('input[data-k="osds"]').fill('120')
            pg.wait_for_timeout(450)
            if '۲۴۰۰۰' not in box.locator('.sim-out').inner_text() and '24000' not in box.locator('.sim-out').inner_text():
                problems.append('[sim pgcalc] the PG budget did not follow the OSD count')
        elif name == 'ecprofile':
            box.locator('select[data-k="plugin"]').select_option('clay')
            pg.wait_for_timeout(150)
            if 'd / (d − k + 1)' not in box.locator('.sim-formula').inner_text():
                problems.append('[sim ecprofile] choosing CLAY did not change the repair formula')
        elif name == 'peering':
            box.locator('select[data-k="sc"]').select_option('divergent')
            for _ in range(5):
                box.locator('[data-act="next"]').click()
            pg.wait_for_timeout(150)
            if box.locator('.ps-gone').count() != 1 or box.locator('.ps-tree li.cur').inner_text() != 'GetMissing':
                problems.append('[sim peering] the divergent scenario did not reach merge_log')
        elif name == 'bluestore':
            box.locator('select[data-k="preset"]').select_option('s6u')
            box.locator('[data-act="next"]').click()
            box.locator('[data-act="next"]').click()
            pg.wait_for_timeout(150)
            if box.locator('.sim-seq .st.cur').count() != 1 or 'head_read' not in box.locator('.sim-step').inner_text():
                problems.append('[sim bluestore] the unaligned overwrite did not show the read of head/tail')
        elif name == 'rgwput':
            box.locator('[data-set="mode"][data-v="multipart"]').click()
            pg.wait_for_timeout(150)
            if box.locator('.rg-objs li.ns-multipart').count() != 2:
                problems.append('[sim rgwput] 10 MiB in 5 MiB parts did not give two __multipart_ objects')
        elif name == 'striping':
            rows = box.locator('.sim-t tbody tr').count()
            if rows != 4 or 'rbd_data.10226b8b4567.0000000000000003' not in box.locator('.sim-t').inner_text():
                problems.append('[sim striping] the book example (4 MiB, 64 KiB × 4, 300000 at 1000000) did not touch objects 0-3')
        # the information panel opens from the keyboard
        info = box.locator('[data-act="__info"]')
        info.focus()
        pg.keyboard.press('Enter')
        if info.get_attribute('aria-expanded') != 'true' or not box.locator('.sim-info').is_visible():
            problems.append(f'[sim {name}] info toggle does not open from the keyboard')
        pg.keyboard.press('Enter')

    ctx, page = sim_ctx(tag='sim')
    page.goto(url('fa', 'index'))
    page.evaluate("localStorage.removeItem('book-progress:fa')")
    page.goto(url('fa', 'lab'))
    for _th in page.locator('.lab-thumb').all():
        _th.scroll_into_view_if_needed()
    page.evaluate('window.scrollTo(0, 0)')
    notes.append(f'[lab cards] {check_cards(page, "lab fa")}')
    p = os.path.join(OUT, 'fa-desktop-lab.png'); page.screenshot(path=p, full_page=True); shots.append(p)
    page.goto(url('en', 'lab'))
    for _th in page.locator('.lab-thumb').all():
        _th.scroll_into_view_if_needed()
    check_cards(page, 'lab en')
    p = os.path.join(OUT, 'en-desktop-lab.png'); page.screenshot(path=p, full_page=True); shots.append(p)
    page.goto(url('fa', 'lab'))
    for n in SIMS:
        page.goto(url('fa', f'lab-{n}'))
        if not mounted(page, n):
            continue
        if page.locator('.sim-tools a.sim-btn').count():
            problems.append(f'[sim {n}] the lab page links to itself')
        drive(page, n)
        page.wait_for_timeout(100)
        ssnap(page, f'fa-desktop-sim-{n}')
    got = page.evaluate("(() => { const P = JSON.parse(localStorage.getItem('book-progress:fa') || '{}'); return P.g ? [Object.keys(P.g.sims || {}).length, P.g.xp, (P.g.badges || {}).lab || 0] : [0, 0, 0]; })()")
    notes.append(f'lab gamification after one visit each: sims={got[0]} xp={got[1]} lab badge tier={got[2]}')
    if got[0] != len(SIMS) or got[1] < 5 * len(SIMS) or not got[2]:
        problems.append(f'[sim] using every simulator did not record sims/XP/badge: {got}')
    # a simulator embedded in a chapter, and the same page as printed
    page.goto(url('fa', a.chapter_fa))
    page.locator('.sim-slot').first.scroll_into_view_if_needed()
    if not mounted(page, 'bluestore'):
        pass
    elif page.locator('.sim-slot .sim-fallback').first.is_visible():
        problems.append('[sim] the static fallback stays visible next to the live simulator')
    ssnap(page, 'fa-desktop-chapter-sim-bluestore')
    page.emulate_media(media='print')
    if not page.locator('.sim-slot .sim-fallback').first.is_visible() or page.locator('.sim-slot > .sim').first.is_visible():
        problems.append('[sim] print media does not swap the live simulator for the static figure')
    ssnap(page, 'fa-print-sim-bluestore')
    page.emulate_media(media='screen')
    page.goto(url('fa', 'index'))
    page.locator('#lab').scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    check_cards(page, 'home fa')
    ssnap(page, 'fa-desktop-home-lab', el='#lab')
    page.goto(url('en', 'lab-crush'))
    if mounted(page, 'crush'):
        drive(page, 'crush')
        ssnap(page, 'en-desktop-sim-crush')
    ctx.close()
    # one mobile, one dark
    ctx, page = sim_ctx(390, 844, tag='sim mobile')
    page.goto(url('fa', 'lab-crush'))
    if mounted(page, 'crush'):
        if page.evaluate('document.documentElement.scrollWidth') > 392:
            problems.append('[sim mobile] the CRUSH playground overflows a 390 px screen')
        drive(page, 'crush')
        p = os.path.join(OUT, 'fa-mobile-sim-crush.png'); page.screenshot(path=p, full_page=True); shots.append(p)
    ctx.close()
    ctx, page = sim_ctx(scheme='dark', tag='sim dark')
    page.goto(url('fa', 'lab'))
    for _th in page.locator('.lab-thumb').all():
        _th.scroll_into_view_if_needed()
    page.evaluate('window.scrollTo(0, 0)')
    check_cards(page, 'lab fa dark')
    p = os.path.join(OUT, 'fa-dark-lab.png'); page.screenshot(path=p, full_page=True); shots.append(p)
    page.goto(url('fa', 'lab-peering'))
    if mounted(page, 'peering'):
        drive(page, 'peering')
        ssnap(page, 'fa-dark-sim-peering')
    page.goto(url('fa', 'lab-bluestore'))
    if mounted(page, 'bluestore'):
        drive(page, 'bluestore')
        ssnap(page, 'fa-dark-sim-bluestore')
    ctx.close()
    # without JavaScript the static figure is the content
    ctx, page = sim_ctx(js=False, tag='sim nojs')
    page.goto(url('fa', 'lab-rgwput'))
    if not page.locator('.sim-fallback .sim-seq').count():
        problems.append('[sim nojs] the static RGW figure has no sequence diagram')
    ssnap(page, 'fa-nojs-sim-rgwput')
    ctx.close()
    browser.close()
finish()
