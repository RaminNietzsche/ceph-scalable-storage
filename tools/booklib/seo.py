"""SEO and web-app metadata for the web edition (used by tools/build_site.py).

Everything here is static and offline: no trackers, no CDNs. Absolute URLs are
written only when SITE_URL is configured (``make site SITE_URL=https://...``);
without it canonical links are omitted and the other URLs stay relative, so the
site still works from file://.
"""
from __future__ import annotations

import hashlib
import html
import json
import glob
import os
import re
import subprocess

from PIL import Image, ImageDraw, ImageFont

LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
AUTHOR = 'Ramin Najarbashi'
ORCID = 'https://orcid.org/0009-0000-7622-8130'
THEME = '#0e7490'
BG = '#0b1120'
OG_W, OG_H = 1200, 630
LOCALE = {'fa': 'fa_IR', 'en': 'en_US'}
PRELOAD_FONT = {'fa': 'vazirmatn-400.woff2', 'en': 'inter-var.woff2'}
# Google Search Console URL-prefix verification for https://book.ceph-s3.ir/
GSC_VERIFICATION = '7UxUjcyaTpcjuxAHbfvsIWmIxNHIeQHkkvUZGSHLiLQ'
GSC_META = f'<meta name="google-site-verification" content="{GSC_VERIFICATION}" />'

esc = lambda s: html.escape(str(s), quote=True)  # noqa: E731


def load_citation(root):
    """Concept DOI, current version DOI, title and release date from CITATION.cff."""
    import yaml
    cff = yaml.safe_load(open(os.path.join(root, 'CITATION.cff'), encoding='utf-8'))
    concept = cff['doi']
    version = str(cff.get('version') or '').lstrip('v')
    version_doi = None
    for ident in cff.get('identifiers') or []:
        if ident.get('type') != 'doi':
            continue
        val, desc = ident.get('value') or '', ident.get('description') or ''
        if val == concept:
            continue
        if version and f'version {version}' in desc.lower():
            version_doi = val
    if not version_doi:
        others = [i.get('value') for i in (cff.get('identifiers') or [])
                  if i.get('type') == 'doi' and i.get('value') and i.get('value') != concept]
        version_doi = others[-1] if others else None
    return {
        'title': cff['title'],
        'concept_doi': concept,
        'version_doi': version_doi,
        'version': version,
        'date_released': str(cff.get('date-released') or ''),
    }


def scholar_date(date):
    """Google Scholar citation_publication_date: ``2010/5/12``, or a year alone."""
    s = str(date or '').strip()
    m = re.fullmatch(r'(\d{4})-(\d{2})-(\d{2})', s)
    if m:
        return f'{int(m.group(1))}/{int(m.group(2))}/{int(m.group(3))}'
    m = re.fullmatch(r'(\d{4})-(\d{2})', s)
    if m:
        return f'{int(m.group(1))}/{int(m.group(2))}'
    return s


def person():
    return {'@type': 'Person', 'name': AUTHOR, 'identifier': ORCID, 'sameAs': ORCID, 'url': ORCID}


def highwire(citation):
    """Highwire Press ``citation_*`` tags for Google Scholar, used on the edition home only.

    ``citation_pdf_url`` is omitted: Scholar requires the PDF to live in the same
    subdirectory as the HTML abstract and to be no larger than 5 MB. The book PDFs
    are on GitHub Releases and are much larger; full-length books should go to
    Google Book Search (Scholar then includes those works automatically).
    """
    if not citation:
        return []
    out = []
    def add(name, value):
        if value:
            out.append(f'<meta name="{name}" content="{esc(value)}">')
    add('citation_title', citation.get('title'))
    authors = citation.get('authors') or ([citation['author']] if citation.get('author') else [])
    for a in authors:
        add('citation_author', a)
    if citation.get('date'):
        add('citation_publication_date', scholar_date(citation['date']))
    add('citation_doi', citation.get('doi'))
    add('citation_language', citation.get('language'))
    add('citation_publisher', citation.get('publisher'))
    return out


# The book is written in Persian first, so the Persian edition is the fallback for readers whose
# language matches neither edition. Only the root language chooser (index.html) is its own x-default.
X_DEFAULT = 'fa'


def lastmod_date(date):
    """W3C datetime date (YYYY-MM-DD) for <lastmod>. A month-only value becomes YYYY-MM-01."""
    s = str(date or '').strip()
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', s):
        return s
    if re.fullmatch(r'\d{4}-\d{2}', s):
        return s + '-01'
    m = re.search(r'(\d{4}-\d{2}-\d{2})', s)
    if m:
        return m.group(1)
    raise ValueError(f'cannot turn {date!r} into a YYYY-MM-DD lastmod')



class Urls:
    """URL helper: ``rel`` is used inside <lang>/ pages, ``root_rel`` at the site root."""

    def __init__(self, site_url):
        self.base = (site_url or '').strip().rstrip('/')

    def abs(self, path):
        return f'{self.base}/{path}' if self.base else None

    def rel(self, path):          # from a page in <lang>/
        return self.abs(path) or '../' + path

    def root(self, path):         # from a page at the site root
        return self.abs(path) or path


def describe(text, limit=158):
    """A meta description: whitespace collapsed, soft hyphens and bidi marks removed, cut at a word."""
    t = re.sub(r'\s+', ' ', re.sub('[\u00ad\u200e\u200f\u2066-\u2069]', '', text or '')).strip()
    if len(t) <= limit:
        return t
    cut = t[:limit - 1]
    if ' ' in cut[limit // 2:]:
        cut = cut[:cut.rfind(' ')]
    return cut.rstrip(' ,،;؛:-—') + '…'


def first_paragraph(body):
    for p in body.find_all('p'):
        if p.find_parent(['figure', 'table', 'aside', 'pre']) or 'ansref' in (p.get('class') or []):
            continue
        t = p.get_text(' ')
        if len(t.split()) >= 8:
            return t
    return ''


# ------------------------------------------------------------------ images
def _font(pattern, size):
    try:
        path = subprocess.run(['fc-match', '-f', '%{file}', pattern], capture_output=True, text=True, check=True).stdout.strip()
        return ImageFont.truetype(path, size, layout_engine=ImageFont.Layout.RAQM)
    except Exception:  # noqa: BLE001 - fall back to PIL's bitmap font
        return ImageFont.load_default()


def _wrap(draw, text, font, width, **kw):
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if draw.textlength(t, font=font, **kw) <= width or not cur:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def og_image(cover_png, dst, lang, title, subtitle, byline):
    """1200×630 social card: the cover on a dark gradient with the title (Persian shaped with raqm)."""
    im = Image.new('RGB', (OG_W, OG_H), BG)
    px = im.load()
    for x in range(OG_W):   # horizontal gradient #0b1120 → #0e3a4a
        r, g, b = (int(a + (bb - a) * x / OG_W) for a, bb in ((0x0b, 0x0e), (0x11, 0x3a), (0x20, 0x4a)))
        for y in range(OG_H):
            px[x, y] = (r, g, b)
    cov = Image.open(cover_png).convert('RGB')
    cov.thumbnail((380, 540))
    rtl = lang == 'fa'
    cx = 70 if not rtl else OG_W - 70 - cov.width
    im.paste(cov, (cx, (OG_H - cov.height) // 2))
    d = ImageDraw.Draw(im)
    kw = {'direction': 'rtl', 'language': 'fa'} if rtl else {}
    fam = 'Vazirmatn' if rtl else 'Inter'
    f_t, f_s, f_b = _font(f'{fam}:weight=200', 64), _font(f'{fam}:weight=80', 30), _font(f'{fam}:weight=100', 28)
    tx0, tx1 = (cx + cov.width + 60, OG_W - 70) if not rtl else (70, cx - 60)
    width = tx1 - tx0
    y = 120
    try:
        for size_font, text, fill, gap in ((f_t, title, '#ffffff', 14), (f_s, subtitle, '#a5f3fc', 10)):
            for line in _wrap(d, text, size_font, width, **kw)[:4]:
                w = d.textlength(line, font=size_font, **kw)
                d.text((tx1 - w if rtl else tx0, y), line, font=size_font, fill=fill, **kw)
                y += size_font.size + gap
            y += 26
        w = d.textlength(byline, font=f_b, **kw)
        d.text((tx1 - w if rtl else tx0, OG_H - 110), byline, font=f_b, fill='#e2e8f0', **kw)
    except (TypeError, KeyError, OSError):
        pass   # no raqm: the cover alone still makes a valid card
    d.rectangle((0, OG_H - 10, OG_W, OG_H), fill=THEME)
    im.save(dst, optimize=True)
    return OG_W, OG_H


def _icon(size):
    s = 4  # supersample
    n = size * s
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, n - 1, n - 1), radius=int(n * 0.22), fill=THEME)
    pts = [(0.5, 0.27), (0.27, 0.70), (0.73, 0.70)]
    pts = [(int(x * n), int(y * n)) for x, y in pts]
    lw = max(2, int(n * 0.06))
    for a, b in ((0, 1), (0, 2), (1, 2)):
        d.line((pts[a], pts[b]), fill='white', width=lw)
    r = int(n * 0.11)
    for x, y in pts:
        d.ellipse((x - r, y - r, x + r, y + r), fill='white')
    return im.resize((size, size), Image.LANCZOS)


ICON_SVG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="%s"/>'
            '<path d="M32 17.3 17.3 44.8h29.4z" fill="none" stroke="#fff" stroke-width="3.8"/>'
            '<g fill="#fff"><circle cx="32" cy="17.3" r="7"/><circle cx="17.3" cy="44.8" r="7"/><circle cx="46.7" cy="44.8" r="7"/></g></svg>\n') % THEME


def icons(dstdir):
    os.makedirs(dstdir, exist_ok=True)
    for n, name in ((192, 'icon-192.png'), (512, 'icon-512.png'), (180, 'apple-touch-icon.png')):
        _icon(n).save(os.path.join(dstdir, name), optimize=True)
    m = Image.new('RGBA', (512, 512), THEME)   # maskable: full-bleed background, glyph inside the safe zone
    m.alpha_composite(_icon(360), (76, 76))
    m.save(os.path.join(dstdir, 'icon-maskable-512.png'), optimize=True)
    _icon(64).save(os.path.join(dstdir, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)])
    open(os.path.join(dstdir, 'icon.svg'), 'w').write(ICON_SVG)


def manifest(path, name, short, lang, dirn, desc, icon_prefix, start='index.html'):
    data = {'name': name, 'short_name': short, 'description': desc, 'lang': lang, 'dir': dirn,
            'start_url': start, 'scope': './', 'display': 'standalone', 'background_color': BG, 'theme_color': THEME,
            'icons': [{'src': f'{icon_prefix}icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
                      {'src': f'{icon_prefix}icon-512.png', 'sizes': '512x512', 'type': 'image/png'},
                      {'src': f'{icon_prefix}icon-maskable-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'maskable'}]}
    open(path, 'w', encoding='utf-8').write(json.dumps(data, ensure_ascii=False, indent=1) + '\n')


# ------------------------------------------------------------------ head
_hash_cache = {}


def fingerprint(doc, assets_dir):
    """Append ?v=<content hash> to ../assets/*.css|js references so long cache lifetimes are safe."""
    def rep(m):
        f = os.path.join(assets_dir, m.group(2))
        if f not in _hash_cache:
            _hash_cache[f] = hashlib.sha256(open(f, 'rb').read()).hexdigest()[:10] if os.path.exists(f) else ''
        return f'{m.group(1)}{m.group(2)}' + (f'?v={_hash_cache[f]}' if _hash_cache[f] else '') + '"'
    return re.sub(r'((?:\.\./)?assets/)([\w./-]+\.(?:css|js))"', rep, doc)


def preload(href):
    """Font preload. Over http(s) it is a normal <link rel=preload>; from file:// Chrome rejects
    crossorigin preloads with console errors, so the link is added by a tiny inline script that skips file://."""
    return ("<script data-preload-font>if(location.protocol!=='file:'){var l=document.createElement('link');"
            f"l.rel='preload';l.as='font';l.type='font/woff2';l.crossOrigin='anonymous';l.href='{href}';document.head.appendChild(l)}}</script>")


def head(u, lang, other, slug, title, desc, og_type, og_alt, book, jsonld, icon_prefix='../assets/icons/',
         manifest_href='manifest.webmanifest', font_href=None, og_img=None, citation=None):
    me, them = f'{lang}/{slug}.html', f'{other}/{slug}.html'
    rel = u.rel
    out = [GSC_META, f'<meta name="description" content="{esc(desc)}">']
    out += highwire(citation)
    if u.base:
        out.append(f'<link rel="canonical" href="{u.abs(me)}">')
    out += [f'<link rel="alternate" hreflang="{lang}" href="{rel(me)}">',
            f'<link rel="alternate" hreflang="{other}" href="{rel(them)}">',
            f'<link rel="alternate" hreflang="x-default" href="{rel(f"{X_DEFAULT}/{slug}.html")}">',
            f'<link rel="alternate" type="text/markdown" href="{u.abs(f"{lang}/{slug}.md") if u.base else f"{slug}.md"}">',
            f'<link rel="describedby" href="{u.root("llms.txt") if u.base else "../llms.txt"}">',
            f'<meta name="theme-color" content="{THEME}">',
            f'<link rel="icon" href="{icon_prefix}favicon.ico" sizes="48x48">',
            f'<link rel="icon" href="{icon_prefix}icon.svg" type="image/svg+xml">',
            f'<link rel="apple-touch-icon" href="{icon_prefix}apple-touch-icon.png">',
            f'<link rel="manifest" href="{manifest_href}">']
    if font_href:
        out.append(preload(font_href))
    img = og_img or rel(f'assets/og.{lang}.png')
    out += [f'<meta property="og:type" content="{og_type}">', f'<meta property="og:site_name" content="{esc(book)}">',
            f'<meta property="og:title" content="{esc(title)}">', f'<meta property="og:description" content="{esc(desc)}">',
            f'<meta property="og:locale" content="{LOCALE[lang]}">', f'<meta property="og:locale:alternate" content="{LOCALE[other]}">',
            f'<meta property="og:image" content="{img}">', f'<meta property="og:image:width" content="{OG_W}">',
            f'<meta property="og:image:height" content="{OG_H}">', f'<meta property="og:image:alt" content="{esc(og_alt)}">']
    if u.base:
        out.append(f'<meta property="og:url" content="{u.abs(me)}">')
    out += ['<meta name="twitter:card" content="summary_large_image">', f'<meta name="twitter:title" content="{esc(title)}">',
            f'<meta name="twitter:description" content="{esc(desc)}">', f'<meta name="twitter:image" content="{img}">',
            f'<meta name="twitter:image:alt" content="{esc(og_alt)}">']
    if jsonld:
        out.append('<script type="application/ld+json">' + json.dumps(jsonld, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/') + '</script>')
    return '\n'.join(out)


def book_ld(u, lang, other, book, other_book, desc, version, date, chapters, image, doi=None, version_doi=None):
    """chapters: [(position, name, slug)]"""
    url = u.rel(f'{lang}/index.html')
    bid = url + '#book'
    who = person()
    b = {'@type': 'Book', '@id': bid, 'name': book, 'url': url, 'description': desc, 'inLanguage': lang,
         'author': who, 'creator': who,
         'license': LICENSE_URL, 'bookFormat': 'https://schema.org/EBook', 'version': version, 'datePublished': date,
         'image': image, 'isAccessibleForFree': True,
         'hasPart': [{'@type': 'Chapter', 'position': n, 'name': t, 'url': u.rel(f'{lang}/{s}.html')} for n, t, s in chapters]}
    if doi:
        b['identifier'] = {'@type': 'PropertyValue', 'propertyID': 'DOI', 'value': doi}
        b['sameAs'] = f'https://doi.org/{doi}'
        if version_doi:
            b['identifier'] = [
                b['identifier'],
                {'@type': 'PropertyValue', 'propertyID': 'DOI', 'value': version_doi, 'description': 'This edition'},
            ]
    rel_key = 'translationOfWork' if lang == 'en' else 'workTranslation'
    b[rel_key] = {'@type': 'Book', 'name': other_book, 'inLanguage': other, 'url': u.rel(f'{other}/index.html')}
    site = {'@type': 'WebSite', '@id': url + '#website', 'name': book, 'url': url, 'inLanguage': lang,
            'publisher': who,
            'potentialAction': {'@type': 'SearchAction',
                                'target': {'@type': 'EntryPoint', 'urlTemplate': url + '?q={search_term_string}'},
                                'query-input': 'required name=search_term_string'}}
    return {'@context': 'https://schema.org', '@graph': [site, b]}


def crumbs_ld(u, lang, trail, extra=None):
    """trail: [(name, slug-or-None)]; the last item is the page itself."""
    items = []
    for i, (name, slug) in enumerate(trail, 1):
        it = {'@type': 'ListItem', 'position': i, 'name': name}
        if slug:
            it['item'] = u.rel(f'{lang}/{slug}.html')
        items.append(it)
    graph = [{'@type': 'BreadcrumbList', 'itemListElement': items}]
    if extra:
        graph.append(extra)
    return {'@context': 'https://schema.org', '@graph': graph}


# ------------------------------------------------------------------ site-level files
def git_file_dates(root):
    """{repo-relative path: YYYY-MM-DD of its latest commit}. Empty when git or the history is unavailable.

    In a shallow clone every file dates from the tip commit, so the CI jobs that build the site
    check out the full history (fetch-depth: 0)."""
    dates = {}
    try:
        out = subprocess.run(['git', '-C', root, 'log', '--format=%x00%cs', '--name-only', '--no-renames'],
                             capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return dates
    day = None
    for line in out.splitlines():
        if line.startswith('\x00'):
            day = line[1:].strip()
        elif line.strip() and day and line not in dates:
            dates[line] = day
    return dates


def page_sources(root, slug, lang):
    """Repo-relative files whose content makes up <lang>/<slug>.html (best effort)."""
    c = f'content/{lang}'
    chapters = sorted(glob.glob(os.path.join(root, c, 'chapters', '[0-9][0-9]-*.md')))
    chapters = [os.path.relpath(p, root) for p in chapters]
    one = {
        'preface': [f'{c}/front/preface.md'],
        'glossary': ['glossary/glossary.yaml'],
        'cheatsheet': ['references/cheatsheet.yaml'],
        'answers': sorted(os.path.relpath(p, root) for p in glob.glob(os.path.join(root, c, 'answers', '*.md'))),
        'bibliography': ['references/references.json'],
        'changes': ['CHANGELOG.md', 'references/ceph-release-changes.yaml'],
        'paths': ['references/reading-paths.yaml'],
        'privacy': ['templates/site/privacy.yaml'],
        'drill': ['templates/site/drill.yaml'],
        'scoreboard': ['templates/site/drill.yaml'],
        'badges': ['references/badges.yaml'],
        'progress': ['references/badges.yaml', 'templates/site/game.yaml'],
        'review': ['references/badges.yaml', 'templates/site/game.yaml'],
        'certificate': ['references/badges.yaml', 'templates/site/game.yaml'],
        'book-index': chapters + ['glossary/glossary.yaml'],
        'algorithms': chapters,
        'figures': chapters,
        'contents': chapters,
        'index': [f'{c}/metadata.yaml', f'{c}/ui.yaml', f'{c}/front/preface.md'],
        'lab': ['templates/site/sims'],
    }.get(slug)
    if one is not None:
        return one
    for cand in (f'{c}/chapters/{slug}.md', f'{c}/appendices/{slug}.md'):
        if os.path.exists(os.path.join(root, cand)):
            srcs = [cand]
            m = re.match(r'(\d\d)-', slug)
            if m and os.path.exists(os.path.join(root, 'references', 'quizzes', f'ch{m.group(1)}.yaml')):
                srcs.append(f'references/quizzes/ch{m.group(1)}.yaml')
            if slug == 'cli-reference':
                srcs.append('references/cli-reference.yaml')
            return srcs
    if slug in ('part-3', 'part-4'):
        lo = 23 if slug == 'part-3' else 34
        hi = 33 if slug == 'part-3' else 99
        return [p for p in chapters if lo <= int(os.path.basename(p)[:2]) <= hi] or [f'{c}/ui.yaml']
    if slug.startswith('lab-'):
        name = slug[4:]
        own = f'templates/site/sims/lab-{name}.js'
        if os.path.exists(os.path.join(root, own)):
            return [own, 'templates/site/sims/labs.yaml', f'templates/site/sims/strings-{lang}.yaml']
        return ['templates/site/sims/sims.js', f'templates/site/sims/strings-{lang}.yaml', f'{c}/data/tools.yaml']
    return chapters


def page_lastmod(root, slug, lang, dates, fallback):
    """Latest commit date among the sources of <lang>/<slug>.html, or the fallback date."""
    found = []
    for src in page_sources(root, slug, lang):
        if src in dates:
            found.append(dates[src])
        else:   # a directory: the newest file below it
            found += [d for p, d in dates.items() if p.startswith(src.rstrip('/') + '/')]
    return max(found) if found else fallback


def sitemap(path, u, slugs, date, root=None):
    """slugs exist in both editions under the same file names."""
    ns = ('<?xml version="1.0" encoding="UTF-8"?>\n'
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n')
    out = [ns]
    fallback = lastmod_date(date)
    dates = git_file_dates(root) if root else {}
    for slug in slugs:
        for lang in ('fa', 'en'):
            lastmod = page_lastmod(root, slug, lang, dates, fallback) if dates else fallback
            out.append(f'<url><loc>{esc(u.root(f"{lang}/{slug}.html"))}</loc><lastmod>{lastmod}</lastmod>')
            for l2 in ('fa', 'en'):
                out.append(f'<xhtml:link rel="alternate" hreflang="{l2}" href="{esc(u.root(f"{l2}/{slug}.html"))}"/>')
            out.append(f'<xhtml:link rel="alternate" hreflang="x-default" href="{esc(u.root(f"{X_DEFAULT}/{slug}.html"))}"/></url>\n')
    out.append('</urlset>\n')
    open(path, 'w', encoding='utf-8').write(''.join(out))


def robots(path, u):
    from booklib.llmstxt import robots_txt
    open(path, 'w', encoding='utf-8').write(robots_txt(u))


HEADERS = """# Cache policy for static hosts that read _headers (Netlify, Cloudflare Pages).
# CSS and JS are fingerprinted with ?v=<hash> by tools/build_site.py, so they can be cached for a year.
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/figures/*
  Cache-Control: public, max-age=604800
/*.html
  Cache-Control: public, max-age=0, must-revalidate
/*/*.js
  Cache-Control: public, max-age=3600
"""

HTACCESS = """# Apache: the same cache policy as _headers, plus the 404 page.
ErrorDocument 404 /404.html
<IfModule mod_expires.c>
  ExpiresActive On
  ExpiresByType text/css "access plus 1 year"
  ExpiresByType application/javascript "access plus 1 year"
  ExpiresByType font/woff2 "access plus 1 year"
  ExpiresByType image/png "access plus 1 week"
  ExpiresByType image/webp "access plus 1 week"
  ExpiresByType image/avif "access plus 1 week"
  ExpiresByType image/svg+xml "access plus 1 week"
  ExpiresByType text/html "access plus 0 seconds"
</IfModule>
AddType application/manifest+json .webmanifest
AddType font/woff2 .woff2
"""


def host_files(out):
    open(os.path.join(out, '_headers'), 'w').write(HEADERS)
    open(os.path.join(out, '.htaccess'), 'w').write(HTACCESS)
