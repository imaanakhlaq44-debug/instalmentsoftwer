import { readFile, writeFile, mkdir, readdir, cp } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

import { readTestimonials } from './scripts/testimonials.mjs';

const run = promisify(execFile);

/**
 * The site's build.
 *
 * Five pages of mostly-words do not need a framework, and the people this site
 * is for are on a phone on a 3G connection in a shop — so the output is plain
 * HTML with one stylesheet and about forty lines of JavaScript for the language
 * toggle. What a static-site generator would give us here is a layout that is
 * written once instead of five times, and that is all this script does.
 */

// fileURLToPath, not the URL's raw pathname: this project lives in a directory
// with a space in its name, which arrives percent-encoded otherwise.
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist');

/**
 * The home page's testimonials were written as samples to show the design.
 * Published as if real shops said them they would be fake reviews, so while any
 * sample remains the whole section is left out of the build. Replace them with
 * genuine feedback (removing data-sample-testimonial) and it publishes itself.
 * SHOW_SAMPLE_TESTIMONIALS=1 keeps them in for a local preview.
 */
const SHOW_SAMPLES = process.env.SHOW_SAMPLE_TESTIMONIALS === '1';
const countSamples = (html) => (html.match(/<figure[^>]*\sdata-sample-testimonial/g) || []).length;
function withoutSampleTestimonials(html) {
  if (SHOW_SAMPLES) return html;
  return html.replace(/<!--\s*voices\s*-->[\s\S]*?<!--\s*\/voices\s*-->/g, (block) =>
    countSamples(block) ? '' : block
  );
}

/**
 * Real testimonials, and where they come from.
 *
 * A shop owner writes feedback in the dashboard and ticks a consent box; the
 * platform approves it; the API's public endpoint then lists it. `npm run
 * testimonials:pull` copies that list into src/data/testimonials.json, and
 * this build prints whatever that file holds. Build-time rather than a fetch
 * from the visitor's browser: the page stays plain HTML that works with the
 * API down, on a slow connection and without JavaScript, and nothing about the
 * API's address or CORS rules has to be right for the home page to load.
 *
 * When the file has entries they take the samples' place inside the same
 * section — the samples are removed from the output, never mixed in. When it
 * is empty nothing here runs, the samples are still in the block, and the rule
 * above drops the whole section as before.
 */
const VOICES = /<!--\s*voices\s*-->[\s\S]*?<!--\s*\/voices\s*-->/g;
const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function testimonialFigure(t) {
  const stars = '★'.repeat(t.rating) + '☆'.repeat(5 - t.rating);
  // The quote is printed as the shop wrote it, in the language it wrote it in,
  // whichever language the page is showing: translating it would put words in
  // the shop's mouth. So it carries its own lang and dir and no data-ur.
  const dir = t.language === 'ur' ? 'rtl' : 'ltr';
  // Small, equal cards. A long quote is cut to a few lines with a "Read more"
  // button — added by the page's script, so without JavaScript the whole
  // quote simply shows.
  return `        <figure class="tq real">
          <div class="bubble">
            <q lang="${t.language}" dir="${dir}">${escapeHtml(t.quote)}</q>
            <button type="button" class="more" hidden aria-expanded="false"><span class="m1" data-ur="مزید پڑھیں">Read more</span><span class="m2" data-ur="کم دکھائیں">Read less</span></button>
            <div class="meta"><span class="stars" role="img" aria-label="${t.rating} out of 5">${stars}</span></div>
          </div>
          <figcaption class="who"><span class="av">${escapeHtml([...t.displayName][0].toUpperCase())}</span><div><b dir="auto">${escapeHtml(t.displayName)}</b><span dir="auto">${escapeHtml(t.city)}</span></div></figcaption>
        </figure>`;
}

function withRealTestimonials(html, real) {
  if (!real.length) return html;
  return html.replace(VOICES, (block) => {
    const grid = '<div class="tgrid">';
    if (!block.includes(grid)) throw new Error('The voices section has no <div class="tgrid"> to put testimonials in.');
    return (
      block
        .replace(/<!--\s*SAMPLE testimonials[\s\S]*?-->\s*/, '')
        .replace(/\s*<figure[^>]*\sdata-sample-testimonial[\s\S]*?<\/figure>/g, '')
        .replace(grid, `${grid}\n${real.map(testimonialFigure).join('\n\n')}`)
    );
  });
}

/**
 * The "early shops" section stands in for testimonials while there are none:
 * it says plainly that the product is new and offers a demo instead. The first
 * approved testimonial removes it, so the two never show together.
 */
const EARLY = /<!--\s*early-shops\s*-->[\s\S]*?<!--\s*\/early-shops\s*-->/g;
const withEarlyShops = (html, real) =>
  real.length ? html.replace(EARLY, '') : html.replace(/<!--\s*\/?early-shops\s*-->/g, '');

/**
 * Where the "Sign in" button goes.
 *
 * The site is published before the dashboard has a server — it is the thing a
 * shop reads while deciding — so this cannot be baked in. In development it is
 * the Vite dev server; for the published build, pass the real one:
 *
 *   APP_URL=https://app.almassdm.pk npm run build
 *
 * Pointing it at a host that does not answer yet is worse than not linking at
 * all, so a build that leaves it unset keeps the localhost default and says so.
 * Until the dashboard is hosted anywhere, publish with `APP_URL=none` and the
 * button is left out of the page entirely — a shop reading this site should not
 * meet a dead link where the product is supposed to be.
 */
const APP_URL = (process.env.APP_URL || '').trim() || 'http://localhost:5173';
const HAS_APP = APP_URL !== 'none';

/**
 * The "Tested phones" list.
 *
 * The list itself lives in the dashboard's database: a super admin ticks
 * "Show on website" on a phone test and it should appear here, without anyone
 * rebuilding or re-uploading the site. So the page fetches it in the visitor's
 * browser from the API's public, read-only endpoint, which sits beside the
 * dashboard at APP_URL.
 *
 * While there is no hosted dashboard (APP_URL=none) there is nothing to fetch
 * from, and the whole block is left out of the build, exactly as the Sign in
 * button is. When there is one, the section still starts hidden and only
 * appears once the API has answered with at least one phone: an empty list, a
 * slow server or a failed request all show nothing at all, never a placeholder.
 */
const API_URL = HAS_APP ? `${APP_URL.replace(/\/+$/, '')}/api` : '';
const withTestedPhones = (html) =>
  HAS_APP
    ? html.replace(/<!--\s*\/?tested-phones\s*-->/g, '').replaceAll('{{apiUrl}}', API_URL)
    : html.replace(/<!--\s*tested-phones\s*-->[\s\S]*?<!--\s*\/tested-phones\s*-->/g, '');

/**
 * The public address, for canonical links, social previews and structured
 * data. Search engines need absolute URLs in all three.
 */
const SITE_URL = (process.env.SITE_URL || 'https://almassdm.pro').replace(/\/+$/, '');

/**
 * Two languages, two addresses.
 *
 * Every page is published twice: English at /x.html and Urdu at /ur/x.html.
 * Until December 2026 Urdu was swapped in by a script on the English address,
 * so to a search engine it did not exist. The source stays one file per page —
 * English as the element's text, Urdu in its `data-ur` — and `localize` writes
 * out whichever one is being built.
 */
const pagePath = (file, lang) => `${lang === 'ur' ? '/ur' : ''}/${file === 'index.html' ? '' : file}`;
const pageUrl = (file, lang) => `${SITE_URL}${pagePath(file, lang)}`;

// Fetched early, so the page does not redraw when the font arrives.
const URDU_FONT =
  '<link rel="preload" href="/fonts/jameel-noori-nastaleeq.woff2" as="font" type="font/woff2" crossorigin />';

function localize(html, lang, file, pages) {
  // Scripts are left alone: they build their own text in either language.
  return html
    .split(/(<script\b[\s\S]*?<\/script>)/)
    .map((part) => (part.startsWith('<script') ? part : localizeMarkup(part, lang, file, pages)))
    .join('')
    .replaceAll('{{otherLangUrl}}', pagePath(file, lang === 'ur' ? 'en' : 'ur'))
    .replaceAll('{{otherLangLabel}}', lang === 'ur' ? 'English' : 'اردو')
    .replaceAll('{{otherLang}}', lang === 'ur' ? 'en' : 'ur');
}

function localizeMarkup(html, lang, file, pages) {
  if (lang === 'en') return html.replace(/\sdata-ur(?:-label)?="[^"]*"/g, '');
  const out = html
    .replace(/<html lang="en" dir="ltr">/, '<html lang="ur" dir="rtl" class="lang-ur">')
    .replace('</head>', `${URDU_FONT}\n</head>`)
    // Roman Urdu on the English page is Urdu script here, so the label goes.
    .replace(/\slang="ur-Latn"/g, '')
    .replace(/<(\w+)\b([^>]*?)\sdata-ur="([^"]*)"([^>]*)>[\s\S]*?<\/\1>/g, '<$1$2$4>$3</$1>')
    .replace(/aria-label="[^"]*" data-ur-label="([^"]*)"/g, 'aria-label="$1"')
    // Keep an Urdu reader on Urdu pages. Only this site's own pages move:
    // /rentwise/ and files such as images exist once.
    .replace(/(<a\b[^>]*\shref=")\/([^"/#?]*)((?:[#?][^"]*)?")/g, (all, pre, target, post) =>
      target === '' || pages.includes(target) ? `${pre}/ur/${target}${post}` : all
    );
  if (/data-ur[=-]/.test(out)) throw new Error(`${file}: some Urdu text was not written into the page`);
  return out;
}

const escapeAttr = (s) =>
  String(s).replace(/&(?!amp;|lt;|gt;|quot;|#\d+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const stripTags = (s) =>
  s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Canonical, Open Graph and Twitter tags for one page. A shop owner shares a
 * link on WhatsApp far more often than anyone searches for it, and WhatsApp
 * builds its preview from exactly these tags.
 */
function seoTags({ file, title, description, noindex = false, lang = 'en' }) {
  const url = pageUrl(file, lang);
  // 1200×630, so WhatsApp and Facebook draw the large card rather than a
  // thumbnail. Made by scripts/og-image.mjs.
  const image = `${SITE_URL}/og-image.png`;
  const alt = 'Almas SDM — mobile installment software with automatic phone lock and unlock';
  return [
    noindex
      ? `<meta name="robots" content="noindex, follow" />`
      : `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />`,
    noindex ? '' : `<link rel="canonical" href="${url}" />`,
    // Each language names the other, both ways round: Google ignores a pair
    // where only one side points across.
    ...(noindex
      ? []
      : [
          `<link rel="alternate" hreflang="en" href="${pageUrl(file, 'en')}" />`,
          `<link rel="alternate" hreflang="ur" href="${pageUrl(file, 'ur')}" />`,
          `<link rel="alternate" hreflang="x-default" href="${pageUrl(file, 'en')}" />`,
        ]),
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Almas SDM" />`,
    `<meta property="og:locale" content="${lang === 'ur' ? 'ur_PK' : 'en_PK'}" />`,
    `<meta property="og:locale:alternate" content="${lang === 'ur' ? 'en_PK' : 'ur_PK'}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${escapeAttr(title)}" />`,
    `<meta property="og:description" content="${escapeAttr(description)}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${alt}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeAttr(title)}" />`,
    `<meta name="twitter:description" content="${escapeAttr(description)}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<meta name="geo.region" content="PK" />`,
    `<meta name="geo.placename" content="Pakistan" />`,
  ].filter(Boolean).join('\n    ');
}

/**
 * Home › page, for every page but the home page. Google shows it in place of
 * the raw URL in results, which reads better than "/imei-block.html".
 */
function breadcrumbJsonLd({ file, name, lang = 'en', article = false }) {
  if (file === 'index.html') return '';
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: lang === 'ur' ? 'ہوم' : 'Home', item: pageUrl('index.html', lang) },
      ...(article
        ? [{ '@type': 'ListItem', position: 2, name: lang === 'ur' ? 'بلاگ' : 'Blog', item: pageUrl('blog.html', lang) }]
        : []),
      { '@type': 'ListItem', position: article ? 3 : 2, name, item: pageUrl(file, lang) },
    ],
  });
}

/**
 * A blog article: a page whose meta comment has `article: <date published>`,
 * and `updated: <date>` once its text has really changed. The same dates are
 * printed under its heading.
 */
function articleJsonLd({ file, title, description, lang, meta }) {
  const org = { '@type': 'Organization', '@id': `${SITE_URL}/#org`, name: 'Almas SDM', url: `${SITE_URL}/` };
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: title,
    description,
    inLanguage: lang,
    datePublished: meta.article,
    dateModified: meta.updated ?? meta.article,
    image: `${SITE_URL}/og-image.png`,
    mainEntityOfPage: pageUrl(file, lang),
    author: org,
    publisher: org,
  });
}

/**
 * FAQPage structured data, read from the page's own `<details>` blocks so the
 * markup can never claim an answer the visitor cannot see — Google ignores
 * (and can penalise) FAQ data that does not match the page.
 */
function faqJsonLd(html) {
  const items = [...html.matchAll(/<details[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>\s*<p[^>]*>([\s\S]*?)<\/p>\s*<\/details>/g)].map(
    ([, q, a]) => ({
      '@type': 'Question',
      name: stripTags(q),
      acceptedAnswer: { '@type': 'Answer', text: stripTags(a) },
    })
  );
  if (!items.length) return '';
  return jsonLd({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items });
}

const jsonLd = (data) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

/**
 * Who we are and what we sell, for the home page.
 *
 * Search engines and AI answer engines both read this, so it states plain
 * facts the pages themselves say — prices included. Keep PRICES in step with
 * pricing.html: a price here that the page contradicts is worse than none.
 */
const PRICES = [
  { name: 'Single lock', price: 800, description: 'One handset, fewer than 30 locks' },
  { name: 'Starter pack — 30 locks', price: 700, description: 'Rs 21,000 for 30 handsets' },
  { name: 'Growth pack — 50 locks', price: 600, description: 'Rs 30,000 for 50 handsets' },
  { name: 'Dealer pack — 100 locks', price: 500, description: 'Rs 50,000 for 100 handsets' },
];

// The product's own pages elsewhere. They tell a search or answer engine that
// all of these are the same Almas SDM.
const YOUTUBE_URL = 'https://www.youtube.com/@almassdm';
const PLAY_URL = 'https://play.google.com/store/apps/details?id=pk.almassdm.shop';

const APP_DESCRIPTION =
  'Mobile installment (qist) software for Pakistani phone shops: a digital khata for every customer, SMS reminders sent from the shop’s own SIM, a customer agreement signed on screen in Urdu or English, and a handset that locks itself when an instalment is overdue and unlocks as soon as the payment is recorded. No monthly fee — one lock per phone, from Rs 500.';

function homeJsonLd() {
  return jsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#org`,
        name: 'Almas SDM',
        alternateName: ['Almas SDM Pro', 'AlmasSDM'],
        url: `${SITE_URL}/`,
        logo: { '@type': 'ImageObject', url: `${SITE_URL}/logo-mark.png` },
        image: `${SITE_URL}/og-image.png`,
        description: APP_DESCRIPTION,
        sameAs: [YOUTUBE_URL, PLAY_URL],
        areaServed: { '@type': 'Country', name: 'Pakistan' },
        knowsLanguage: ['en', 'ur'],
        contactPoint: {
          '@type': 'ContactPoint',
          contactType: 'sales',
          telephone: '+923211144477',
          url: 'https://wa.me/923211144477',
          areaServed: 'PK',
          availableLanguage: ['English', 'Urdu'],
        },
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#site`,
        url: `${SITE_URL}/`,
        name: 'Almas SDM',
        inLanguage: ['en', 'ur'],
        publisher: { '@id': `${SITE_URL}/#org` },
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${SITE_URL}/#app`,
        name: 'Almas SDM',
        alternateName: 'Almas SDM mobile installment software',
        applicationCategory: 'BusinessApplication',
        applicationSubCategory: 'Installment management and device lock software',
        operatingSystem: 'Android, Web',
        installUrl: PLAY_URL,
        url: `${SITE_URL}/`,
        image: `${SITE_URL}/og-image.png`,
        inLanguage: ['en', 'ur'],
        description: APP_DESCRIPTION,
        audience: {
          '@type': 'BusinessAudience',
          audienceType: 'Mobile phone shops selling on installments in Pakistan',
        },
        featureList: [
          'Digital installment khata (ledger) per customer: advance, monthly instalment, part payments and balance',
          'SMS payment reminders sent from the shop’s own SIM, with delivery confirmation',
          'Automatic phone lock when an instalment is overdue; automatic unlock when the payment is recorded',
          'Locks on schedule even with mobile data turned off',
          'Factory reset blocked while money is owed',
          'Customer agreement in Urdu or English, signed on screen',
          '80mm thermal receipts',
          'A login for every salesman, with a full record',
          'USB-cable setup of a new handset at the counter',
        ],
        publisher: { '@id': `${SITE_URL}/#org` },
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: 'PKR',
          lowPrice: Math.min(...PRICES.map((p) => p.price)),
          highPrice: Math.max(...PRICES.map((p) => p.price)),
          offerCount: PRICES.length,
          url: `${SITE_URL}/pricing.html`,
          offers: PRICES.map((p) => ({
            '@type': 'Offer',
            name: p.name,
            description: p.description,
            price: p.price,
            priceCurrency: 'PKR',
            availability: 'https://schema.org/InStock',
            url: `${SITE_URL}/pricing.html`,
          })),
        },
      },
      // The guide video on the home page. Date and length are YouTube's own.
      {
        '@type': 'VideoObject',
        '@id': `${SITE_URL}/#guide-video`,
        name: 'Mobile Installment Software Pakistan: 12 Minute Mein Sikhein',
        description:
          'The whole system in one video, in Urdu: from login to locking a phone, payments, location and the last instalment.',
        thumbnailUrl: 'https://i.ytimg.com/vi/0ylnycWgsN4/hqdefault.jpg',
        uploadDate: '2026-12-25T10:47:17-08:00',
        duration: 'PT12M14S',
        embedUrl: 'https://www.youtube.com/embed/0ylnycWgsN4',
        inLanguage: 'ur',
        publisher: { '@id': `${SITE_URL}/#org` },
      },
    ],
  });
}

function urduHomeJsonLd(name, description) {
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': pageUrl('index.html', 'ur'),
    url: pageUrl('index.html', 'ur'),
    name,
    description,
    inLanguage: 'ur',
    isPartOf: { '@id': `${SITE_URL}/#site` },
    about: { '@id': `${SITE_URL}/#app` },
    publisher: { '@id': `${SITE_URL}/#org` },
  });
}

/** Pulled out of each page's `<!-- meta ... -->` comment. */
function readMeta(html) {
  const match = html.match(/<!--\s*meta\s*([\s\S]*?)-->/);
  if (!match) return {};
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf(':');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      })
  );
}

async function build() {
  const BUILD_VERSION = Date.now().toString(36);
  const rawLayout = await readFile(path.join(SRC, 'layout.html'), 'utf8');
  const withSignin = (html) =>
    HAS_APP
      ? html.replace(/<!--\s*\/?signin\s*-->/g, '')
      : html.replace(/<!--\s*signin\s*-->[\s\S]*?<!--\s*\/signin\s*-->/g, '');
  // The font is cut again when the site gains new Urdu words, and browsers keep a
  // copy for a week. An old copy lacks the new shapes, so its address follows its content.
  const FONT = '/fonts/jameel-noori-nastaleeq.woff2';
  const fontHash = createHash('sha256').update(await readFile(path.join(ROOT, 'public', FONT))).digest('hex').slice(0, 8);
  const withFont = (doc) => doc.replaceAll(FONT, `${FONT}?v=${fontHash}`);
  const layout = withSignin(rawLayout).replaceAll('/styles.css', `/styles.css?v=${BUILD_VERSION}`);
  const pages = (await readdir(path.join(SRC, 'pages'))).filter((f) => f.endsWith('.html'));
  const realTestimonials = await readTestimonials();

  await mkdir(path.join(OUT, 'ur'), { recursive: true });

  for (const file of pages) for (const lang of ['en', 'ur']) {
    const outFile = path.join(OUT, lang === 'ur' ? 'ur' : '', file);
    const raw = withTestedPhones(withEarlyShops(withoutSampleTestimonials(
      withRealTestimonials(await readFile(path.join(SRC, 'pages', file), 'utf8'), realTestimonials)
    ), realTestimonials));
    const meta = readMeta(raw);
    if (lang === 'ur') {
      for (const key of ['title', 'crumb', 'description']) {
        if (!meta[`${key}Ur`]) throw new Error(`${file}: its meta comment has no ${key}Ur`);
        meta[key] = meta[`${key}Ur`];
      }
    }
    // The blog's pages share one stylesheet, written into each of them.
    const css = meta.page === 'blog' ? `<style>\n${await readFile(path.join(SRC, 'article.css'), 'utf8')}</style>\n` : '';
    const body = css + localize(raw.replace(/<!--\s*meta[\s\S]*?-->/, '').trim(), lang, file, pages);

    // A page with `layout: home` wears the home page's own design: its head,
    // styles, header, footer and language toggle are lifted from index.html at
    // build time, so the two can never drift apart. Only what sits between
    // <main> and </main> is the page's own. Anything the home page marks
    // `<!-- home-only -->` (the hero phone's script) is left behind.
    if (meta.layout === 'home') {
      const home = await readFile(path.join(SRC, 'pages', 'index.html'), 'utf8');
      const homeDoc = localize(home.replace(/<!--\s*meta[\s\S]*?-->/, '').trim(), lang, file, pages);
      const open = homeDoc.indexOf('<main>');
      const close = homeDoc.indexOf('</main>');
      if (open < 0 || close < 0) throw new Error('index.html has no <main> to borrow the layout from');
      const title = `${meta.title ?? 'Almas SDM'} · Almas SDM`;
      const description = meta.description ?? '';
      const noindex = meta.robots === 'noindex';
      const seo = [
        seoTags({ file, title, description, noindex, lang }),
        noindex ? '' : breadcrumbJsonLd({ file, name: meta.crumb ?? meta.title ?? 'Almas SDM', lang, article: Boolean(meta.article) }),
        meta.article ? articleJsonLd({ file, title: meta.title, description, lang, meta }) : '',
        faqJsonLd(body),
      ].filter(Boolean).join('\n    ');
      const shell = (part) =>
        part
          .replace(/<!--\s*home-only\s*-->[\s\S]*?<!--\s*\/home-only\s*-->/g, '')
          .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeAttr(title)}</title>`)
          .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escapeAttr(description)}" />`)
          .replace(/<meta name="keywords"[^>]*>\n?/, '')
          .replace('{{seo}}', seo)
          // In-page anchors on the home page point back at it from here.
          .replace(/(<a\b[^>]*\shref=")#/g, `$1${pagePath('index.html', lang)}#`);
      const html = shell(homeDoc.slice(0, open)) + `<main>\n${body}\n</main>` + shell(homeDoc.slice(close + '</main>'.length));
      await writeFile(outFile, withFont(withSignin(html).replaceAll('{{appUrl}}', APP_URL)), 'utf8');
      process.stdout.write(`  ${pagePath(file, lang)} (home layout)\n`);
      continue;
    }

    // A page with `layout: none` is a whole document of its own — the home
    // page, whose design does not share the inner pages' header and footer.
    // It still gets the Sign in rule and the app address.
    if (meta.layout === 'none') {
      const doc =
        lang === 'ur'
          ? body
              .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeAttr(meta.title)} · Almas SDM</title>`)
              .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escapeAttr(meta.description)}" />`)
              .replace(/<meta name="keywords"[^>]*>\r?\n?/, '')
          : body;
      const ownTitle = stripTags(doc.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? meta.title ?? 'Almas SDM');
      const ownDesc = doc.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? meta.description ?? '';
      const seo = [
        seoTags({ file, title: ownTitle, description: ownDesc, lang }),
        // The organisation and product are described once, on the English home
        // page; the Urdu one points at them rather than declaring them again.
        file !== 'index.html' ? '' : lang === 'en' ? homeJsonLd() : urduHomeJsonLd(ownTitle, ownDesc),
        faqJsonLd(doc),
      ].filter(Boolean).join('\n    ');
      const out = withSignin(doc).replaceAll('{{appUrl}}', APP_URL).replace('{{seo}}', seo);
      await writeFile(outFile, withFont(out), 'utf8');
      process.stdout.write(`  ${pagePath(file, lang)} (own layout)\n`);
      continue;
    }

    // No page uses the old shared layout.html now, and it has no Urdu build.
    if (lang === 'ur') throw new Error(`${file}: give it "layout: home" so it can be published in Urdu`);

    const html = layout
      .replaceAll('{{title}}', meta.title ?? 'Almas SDM')
      .replaceAll('{{titleUr}}', meta.titleUr ?? meta.title ?? 'Almas SDM')
      .replaceAll('{{description}}', meta.description ?? '')
      .replaceAll('{{page}}', meta.page ?? '')
      .replaceAll('{{appUrl}}', APP_URL)
      .replace(
        '{{seo}}',
        [
          seoTags({ file, title: `${meta.title ?? 'Almas SDM'} · Almas SDM`, description: meta.description ?? '' }),
          breadcrumbJsonLd({ file, name: meta.crumb ?? meta.title ?? 'Almas SDM' }),
          faqJsonLd(body),
        ].filter(Boolean).join('\n    ')
      )
      .replace('{{content}}', body);

    await writeFile(path.join(OUT, file), html, 'utf8');
    process.stdout.write(`  ${file}\n`);
  }

  // Tailwind, once, over the built HTML.
  //
  // Invoked as `node <cli.js>` rather than through the `.bin` shim: on Windows
  // the shim is a .cmd file, and spawning one without a shell fails outright.
  await run(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'tailwindcss', 'lib', 'cli.js'),
      '-i', path.join(SRC, 'styles.css'),
      '-o', path.join(OUT, 'styles.css'),
      '--minify',
    ],
    { cwd: ROOT }
  );
  process.stdout.write('  styles.css\n');

  if (existsSync(path.join(ROOT, 'public'))) {
    await cp(path.join(ROOT, 'public'), OUT, { recursive: true });
  }

  const toolsOut = path.join(ROOT, '..', 'tools', 'out');
  if (existsSync(toolsOut)) {
    await cp(toolsOut, path.join(OUT, 'rentwise'), { recursive: true });
    process.stdout.write('  rentwise/ (from tools/out)\n');
  }
}

await build();
process.stdout.write('Site built to site/dist\n');
process.stdout.write(
  HAS_APP ? `  Sign in → ${APP_URL}\n` : '  Sign in button omitted (APP_URL=none)\n'
);
if (!process.env.APP_URL) {
  process.stdout.write('  (APP_URL unset — do not publish this build)\n');
}
{
  const home = await readFile(path.join(SRC, 'pages', 'index.html'), 'utf8');
  const samples = countSamples(home);
  const real = (await readTestimonials()).length;
  if (real) {
    process.stdout.write(`  Testimonials: ${real} real, from src/data/testimonials.json (samples left out)\n`);
  } else if (samples) {
    process.stdout.write(
      SHOW_SAMPLES
        ? `  ⚠ ${samples} SAMPLE testimonial(s) shown — local preview only, do not publish this build\n`
        : `  Testimonials section left out: ${samples} still SAMPLE (replace with real shop feedback to publish it)\n`
    );
  }
}

if (process.argv.includes('--watch')) {
  const { default: chokidar } = await import('chokidar');
  chokidar.watch(SRC, { ignoreInitial: true }).on('all', async () => {
    try {
      await build();
    } catch (err) {
      console.error(err.message);
    }
  });
  process.stdout.write('Watching src/…\n');
}
