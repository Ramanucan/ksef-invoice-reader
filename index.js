/**
 * ksef-invoice-reader — reads Polish KSeF structured invoices (XML, logical structures FA(3) and FA(2)).
 *
 * Structure source: the official XSD schemas published on crd.gov.pl
 *   FA(3): http://crd.gov.pl/wzor/2025/06/25/13775/   FA(2): http://crd.gov.pl/wzor/2023/06/29/12648/
 *
 * No dependencies (own XML parser; DOCTYPE is rejected, so no entity expansion). Works in browsers and Node.js 18+.
 * @module ksef-invoice-reader
 */
import { unzip, isZip } from './src/unzip.js';

const NS = {
  'http://crd.gov.pl/wzor/2025/06/25/13775/': 'FA (3)',
  'http://crd.gov.pl/wzor/2023/06/29/12648/': 'FA (2)',
  'http://crd.gov.pl/wzor/2021/11/29/11089/': 'FA (1)',
};
export const SCHEMA_NAMESPACES = NS;
export const QR_BASE = { prod: 'https://qr.ksef.mf.gov.pl', demo: 'https://qr-demo.ksef.mf.gov.pl', test: 'https://qr-test.ksef.mf.gov.pl' };

export class KsefError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'KsefError';
    this.code = code;
  }
}
const err = (code, message) => new KsefError(code, message);

function toBytes(input) {
  if (typeof input === 'string') return new TextEncoder().encode(input);
  if (input instanceof Uint8Array) return input.constructor === Uint8Array ? input : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Expected a Uint8Array, ArrayBuffer, Buffer or string');
}

// ------------------------------------------------------------------ decoding (KSeF requires UTF-8; others only via BOM or declaration)
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const head = String.fromCharCode.apply(null, Array.from(bytes.subarray(start, start + 200)));
  const m = /^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9_.:-]+)["']/.exec(head);
  let label = m ? m[1].toLowerCase() : 'utf-8';
  if (label === 'utf8') label = 'utf-8';
  try { return new TextDecoder(label).decode(bytes.subarray(start)); } catch (_) { return new TextDecoder('utf-8').decode(bytes.subarray(start)); }
}

// ------------------------------------------------------------------ minimal XML parser (no DTD, no external entities; namespaces resolved)
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function unescape(s, pos) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);?/g, (m, e) => {
    if (m[m.length - 1] !== ';') throw err('xml', 'Invalid entity near position ' + pos);
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(cp > 0 && cp <= 0x10ffff)) throw err('xml', 'Invalid character ' + m);
      return String.fromCodePoint(cp);
    }
    if (!(e in ENT)) throw err('xml', 'Unknown entity ' + m);
    return ENT[e];
  });
}
function lineOf(text, pos) { let n = 1; for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) n++; return n; }

function parseXml(text) {
  const stack = [];
  let rootEl = null;
  let i = 0;
  const len = text.length;
  const nameRe = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?/;
  const fail = (msg) => { throw err('xml', msg + ' (line ' + lineOf(text, i) + ')'); };
  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      if (text.slice(i).trim() && !stack.length) fail('Text outside the root element');
      if (stack.length) stack[stack.length - 1].text += unescape(text.slice(i), i);
      break;
    }
    if (lt > i) {
      const chunk = text.slice(i, lt);
      if (stack.length) stack[stack.length - 1].text += unescape(chunk, i);
      else if (chunk.trim()) { i = lt; fail('Text outside the root element'); }
    }
    i = lt;
    if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i + 4);
      if (e < 0) fail('Unclosed comment');
      i = e + 3;
    } else if (text.startsWith('<?', i)) {
      const e = text.indexOf('?>', i + 2);
      if (e < 0) fail('Unclosed processing instruction');
      i = e + 2;
    } else if (text.startsWith('<![CDATA[', i)) {
      const e = text.indexOf(']]>', i + 9);
      if (e < 0) fail('Unclosed CDATA section');
      if (!stack.length) fail('CDATA outside the root element');
      stack[stack.length - 1].text += text.slice(i + 9, e);
      i = e + 3;
    } else if (text.startsWith('<!', i)) {
      fail('DOCTYPE declarations are not supported');
    } else if (text[i + 1] === '/') {
      const e = text.indexOf('>', i);
      if (e < 0) fail('Unclosed tag');
      const qn = text.slice(i + 2, e).trim();
      const top = stack.pop();
      if (!top || top.qname !== qn) fail('Mismatched closing tag </' + qn + '>');
      i = e + 1;
    } else {
      i++;
      const m = nameRe.exec(text.slice(i, i + 300));
      if (!m) fail('Invalid element name');
      const qname = m[0];
      i += qname.length;
      const attrs = {};
      const decl = {};
      let selfClose = false;
      for (;;) {
        while (i < len && /\s/.test(text[i])) i++;
        if (text[i] === '>') { i++; break; }
        if (text[i] === '/' && text[i + 1] === '>') { selfClose = true; i += 2; break; }
        const an = nameRe.exec(text.slice(i, i + 300));
        if (!an) fail('Invalid attribute in <' + qname + '>');
        i += an[0].length;
        while (/\s/.test(text[i])) i++;
        if (text[i] !== '=') fail('Missing "=" in attribute ' + an[0]);
        i++;
        while (/\s/.test(text[i])) i++;
        const q = text[i];
        if (q !== '"' && q !== "'") fail('Unquoted attribute value');
        const e = text.indexOf(q, i + 1);
        if (e < 0) fail('Unclosed attribute value');
        const val = unescape(text.slice(i + 1, e), i);
        i = e + 1;
        if (an[0] === 'xmlns') decl[''] = val;
        else if (an[0].startsWith('xmlns:')) decl[an[0].slice(6)] = val;
        else attrs[an[0].includes(':') ? an[0].split(':')[1] : an[0]] = val;
      }
      const parent = stack[stack.length - 1];
      const scope = Object.assign({}, parent ? parent.scope : { xml: 'http://www.w3.org/XML/1998/namespace' }, decl);
      const prefix = qname.includes(':') ? qname.split(':')[0] : '';
      const node = { qname, name: qname.includes(':') ? qname.split(':')[1] : qname, ns: scope[prefix] || '', attrs, children: [], text: '', scope };
      if (parent) parent.children.push(node);
      else if (rootEl) fail('More than one root element');
      else rootEl = node;
      if (!selfClose) stack.push(node);
    }
  }
  if (stack.length) throw err('xml', 'The file ends early: unclosed element <' + stack[stack.length - 1].qname + '>');
  if (!rootEl) throw err('xml', 'The file contains no XML elements');
  return rootEl;
}

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const txt = (n, name) => { const c = kid(n, name); return c ? c.text.trim() : ''; };
const one = (n, name) => txt(n, name).replace(/\s+/g, ' '); // names and addresses on one line

// ------------------------------------------------------------------ exact decimals (BigInt, 8 fractional digits)
const SCALE = 8;
function dec(s) {
  const m = /^\s*(-?)(\d+)(?:\.(\d+))?\s*$/.exec(String(s || ''));
  if (!m) return null;
  const v = BigInt(m[2] + (m[3] || '').slice(0, SCALE).padEnd(SCALE, '0'));
  return m[1] ? -v : v;
}
function decStr(v, digits = 2) {
  if (v === null || v === undefined) return '';
  const neg = v < 0n;
  let a = neg ? -v : v;
  const div = 10n ** BigInt(SCALE - digits);
  a = (a + div / 2n) / div; // round half up
  let s = a.toString().padStart(digits + 1, '0');
  s = digits ? s.slice(0, -digits) + '.' + s.slice(-digits) : s;
  return (neg && a !== 0n ? '-' : '') + s;
}
/** Adds decimal strings exactly ("0.1" + "0.2" = "0.30"). Empty values are ignored. */
export function addAmounts(...values) {
  let sum = 0n;
  for (const v of values) { const d = dec(v); if (d !== null) sum += d; }
  return decStr(sum);
}

// ------------------------------------------------------------------ code lists (Polish / English labels)
export const INVOICE_KIND = {
  VAT: { pl: 'Faktura', en: 'Invoice' },
  KOR: { pl: 'Faktura korygująca', en: 'Corrective invoice' },
  ZAL: { pl: 'Faktura zaliczkowa', en: 'Advance invoice' },
  ROZ: { pl: 'Faktura rozliczeniowa', en: 'Settlement invoice' },
  UPR: { pl: 'Faktura uproszczona', en: 'Simplified invoice' },
  KOR_ZAL: { pl: 'Faktura korygująca fakturę zaliczkową', en: 'Correction of an advance invoice' },
  KOR_ROZ: { pl: 'Faktura korygująca fakturę rozliczeniową', en: 'Correction of a settlement invoice' },
};
export const PAYMENT_METHOD = {
  1: { pl: 'gotówka', en: 'cash' }, 2: { pl: 'karta', en: 'card' }, 3: { pl: 'bon', en: 'voucher' }, 4: { pl: 'czek', en: 'cheque' },
  5: { pl: 'kredyt', en: 'credit' }, 6: { pl: 'przelew', en: 'bank transfer' }, 7: { pl: 'płatność mobilna', en: 'mobile payment' },
};
export const THIRD_PARTY_ROLE = {
  1: { pl: 'Faktor', en: 'Factor' }, 2: { pl: 'Odbiorca', en: 'Recipient (buyer’s unit)' }, 3: { pl: 'Podmiot pierwotny', en: 'Original entity' },
  4: { pl: 'Dodatkowy nabywca', en: 'Additional buyer' }, 5: { pl: 'Wystawca faktury', en: 'Invoice issuer' }, 6: { pl: 'Dokonujący płatności', en: 'Payer' },
  7: { pl: 'JST – wystawca', en: 'Local government unit – issuer' }, 8: { pl: 'JST – odbiorca', en: 'Local government unit – recipient' },
  9: { pl: 'Członek grupy VAT – wystawca', en: 'VAT group member – issuer' }, 10: { pl: 'Członek grupy VAT – odbiorca', en: 'VAT group member – recipient' },
  11: { pl: 'Pracownik', en: 'Employee' },
};
export const VAT_RATE = {
  23: { pl: '23%', en: '23%' }, 22: { pl: '22%', en: '22%' }, 8: { pl: '8%', en: '8%' }, 7: { pl: '7%', en: '7%' }, 5: { pl: '5%', en: '5%' },
  4: { pl: '4%', en: '4%' }, 3: { pl: '3%', en: '3%' }, 0: { pl: '0%', en: '0%' },
  '0 KR': { pl: '0% (kraj)', en: '0% (domestic)' }, '0 WDT': { pl: '0% (WDT)', en: '0% (intra-EU supply)' }, '0 EX': { pl: '0% (eksport)', en: '0% (export)' },
  zw: { pl: 'zw (zwolnione)', en: 'exempt' }, oo: { pl: 'oo (odwrotne obciążenie)', en: 'reverse charge' },
  np: { pl: 'np (niepodlegające)', en: 'outside the scope' }, 'np I': { pl: 'np I (poza krajem)', en: 'outside the scope (abroad)' },
  'np II': { pl: 'np II (art. 100 ust. 1 pkt 4)', en: 'outside the scope (art. 100(1)(4))' },
};
/** Human label for a P_12 rate code. */
export function rateLabel(code, lang = 'en') {
  const r = VAT_RATE[code];
  return r ? r[lang === 'pl' ? 'pl' : 'en'] : code ? String(code) + (/^\d+(\.\d+)?$/.test(code) ? '%' : '') : '';
}

// Rate summary: net (P_13_x) and VAT (P_14_x) fields of the Fa section
const SUMMARY = [
  { net: 'P_13_1', vat: 'P_14_1', vatW: 'P_14_1W', rates: ['23', '22'], pl: 'stawka podstawowa', en: 'standard rate' },
  { net: 'P_13_2', vat: 'P_14_2', vatW: 'P_14_2W', rates: ['8', '7'], pl: 'stawka obniżona pierwsza', en: 'first reduced rate' },
  { net: 'P_13_3', vat: 'P_14_3', vatW: 'P_14_3W', rates: ['5'], pl: 'stawka obniżona druga', en: 'second reduced rate' },
  { net: 'P_13_4', vat: 'P_14_4', vatW: 'P_14_4W', rates: ['4', '3'], pl: 'ryczałt dla taksówek', en: 'taxi flat rate' },
  { net: 'P_13_5', vat: 'P_14_5', rates: [], pl: 'procedura szczególna (OSS)', en: 'special procedure (OSS)' },
  { net: 'P_13_6_1', rates: ['0 KR', '0'], pl: '0% – sprzedaż krajowa', en: '0% – domestic' },
  { net: 'P_13_6_2', rates: ['0 WDT'], pl: '0% – WDT', en: '0% – intra-EU supply' },
  { net: 'P_13_6_3', rates: ['0 EX'], pl: '0% – eksport', en: '0% – export' },
  { net: 'P_13_7', rates: ['zw'], pl: 'zwolnione (zw)', en: 'exempt' },
  { net: 'P_13_8', rates: ['np I', 'np'], pl: 'niepodlegające – poza krajem', en: 'outside the scope – abroad' },
  { net: 'P_13_9', rates: ['np II'], pl: 'usługi z art. 100 ust. 1 pkt 4', en: 'services under art. 100(1)(4)' },
  { net: 'P_13_10', rates: ['oo'], pl: 'odwrotne obciążenie (oo)', en: 'reverse charge' },
  { net: 'P_13_11', rates: [], pl: 'procedura marży', en: 'margin scheme' },
];

// ------------------------------------------------------------------ invoice sections
function address(a) {
  if (!a) return null;
  return { country: txt(a, 'KodKraju'), line1: one(a, 'AdresL1'), line2: one(a, 'AdresL2'), gln: txt(a, 'GLN') };
}
function party(p) {
  if (!p) return null;
  const id = kid(p, 'DaneIdentyfikacyjne');
  const contacts = kids(p, 'DaneKontaktowe').map((c) => ({ email: txt(c, 'Email') || txt(c, 'EmailPU'), phone: txt(c, 'Telefon') || txt(c, 'TelefonPU') }));
  return {
    name: one(id, 'Nazwa'),
    nip: txt(id, 'NIP'),
    internalId: txt(id, 'IDWew'),
    euVatId: txt(id, 'KodUE') || txt(id, 'NrVatUE') ? txt(id, 'KodUE') + txt(id, 'NrVatUE') : '',
    otherId: txt(id, 'NrID') ? (txt(id, 'KodKraju') ? txt(id, 'KodKraju') + ' ' : '') + txt(id, 'NrID') : '',
    noId: txt(id, 'BrakID') === '1',
    vatPrefix: txt(p, 'PrefiksPodatnika'),
    eori: txt(p, 'NrEORI'),
    address: address(kid(p, 'Adres')),
    postalAddress: address(kid(p, 'AdresKoresp')),
    contacts: contacts.filter((c) => c.email || c.phone),
    status: txt(p, 'StatusInfoPodatnika'),
    customerNumber: txt(p, 'NrKlienta'),
    buyerId: txt(p, 'IDNabywcy'),
    localGovernmentUnit: txt(p, 'JST') === '1',
    vatGroup: txt(p, 'GV') === '1',
    role: txt(p, 'Rola') || txt(p, 'RolaPU'),
    roleOther: txt(p, 'RolaInna') === '1' ? txt(p, 'OpisRoli') : '',
    share: txt(p, 'Udzial'),
  };
}
function line(w) {
  return {
    no: txt(w, 'NrWierszaFa') || txt(w, 'NrWierszaZam'),
    uuid: txt(w, 'UU_ID') || txt(w, 'UU_IDZ'),
    date: txt(w, 'P_6A'),
    name: one(w, 'P_7') || one(w, 'P_7Z'),
    index: txt(w, 'Indeks') || txt(w, 'IndeksZ'),
    gtin: txt(w, 'GTIN') || txt(w, 'GTINZ'),
    pkwiu: txt(w, 'PKWiU') || txt(w, 'PKWiUZ'),
    cn: txt(w, 'CN') || txt(w, 'CNZ'),
    pkob: txt(w, 'PKOB') || txt(w, 'PKOBZ'),
    unit: txt(w, 'P_8A') || txt(w, 'P_8AZ'),
    quantity: txt(w, 'P_8B') || txt(w, 'P_8BZ'),
    unitPriceNet: txt(w, 'P_9A') || txt(w, 'P_9AZ'),
    unitPriceGross: txt(w, 'P_9B'),
    discount: txt(w, 'P_10'),
    net: txt(w, 'P_11') || txt(w, 'P_11NettoZ'),
    gross: txt(w, 'P_11A'),
    vat: txt(w, 'P_11Vat') || txt(w, 'P_11VatZ'),
    rate: txt(w, 'P_12') || txt(w, 'P_12Z'),
    rateOss: txt(w, 'P_12_XII') || txt(w, 'P_12Z_XII'),
    annex15: (txt(w, 'P_12_Zal_15') || txt(w, 'P_12Z_Zal_15')) === '1',
    excise: txt(w, 'KwotaAkcyzy') || txt(w, 'KwotaAkcyzyZ'),
    gtu: txt(w, 'GTU') || txt(w, 'GTUZ'),
    procedure: txt(w, 'Procedura') || txt(w, 'ProceduraZ'),
    exchangeRate: txt(w, 'KursWaluty'),
    beforeCorrection: (txt(w, 'StanPrzed') || txt(w, 'StanPrzedZ')) === '1',
  };
}
const yes12 = (v) => (v === '1' ? true : v === '2' ? false : null);

function annotations(a) {
  if (!a) return null;
  const zw = kid(a, 'Zwolnienie');
  const nst = kid(a, 'NoweSrodkiTransportu');
  const pm = kid(a, 'PMarzy');
  let margin = '';
  if (pm && txt(pm, 'P_PMarzy') === '1') {
    margin = txt(pm, 'P_PMarzy_2') === '1' ? 'travel' : txt(pm, 'P_PMarzy_3_1') === '1' ? 'used-goods' : txt(pm, 'P_PMarzy_3_2') === '1' ? 'works-of-art' : txt(pm, 'P_PMarzy_3_3') === '1' ? 'antiques' : 'other';
  }
  return {
    cashAccounting: yes12(txt(a, 'P_16')),
    selfBilling: yes12(txt(a, 'P_17')),
    reverseCharge: yes12(txt(a, 'P_18')),
    splitPayment: yes12(txt(a, 'P_18A')),
    exemption: zw && txt(zw, 'P_19') === '1' ? { act: txt(zw, 'P_19A'), directive: txt(zw, 'P_19B'), other: txt(zw, 'P_19C') } : null,
    newMeansOfTransport: !!(nst && txt(nst, 'P_22') === '1'),
    simplifiedTriangular: yes12(txt(a, 'P_23')),
    marginScheme: margin,
  };
}

function payment(p) {
  if (!p) return null;
  const acc = (r) => ({ number: txt(r, 'NrRB'), swift: txt(r, 'SWIFT'), bankName: txt(r, 'NazwaBanku'), description: txt(r, 'OpisRachunku'), bankOwnAccount: txt(r, 'RachunekWlasnyBanku') });
  const sk = kid(p, 'Skonto');
  return {
    paid: txt(p, 'Zaplacono') === '1',
    paidDate: txt(p, 'DataZaplaty'),
    partialPaymentFlag: txt(p, 'ZnacznikZaplatyCzesciowej'),
    partialPayments: kids(p, 'ZaplataCzesciowa').map((z) => ({ amount: txt(z, 'KwotaZaplatyCzesciowej'), date: txt(z, 'DataZaplatyCzesciowej'), method: txt(z, 'FormaPlatnosci'), other: txt(z, 'OpisPlatnosci') })),
    dueDates: kids(p, 'TerminPlatnosci').map((t) => {
      const o = kid(t, 'TerminOpis');
      const description = o ? (o.children.length ? [txt(o, 'Ilosc'), txt(o, 'Jednostka'), txt(o, 'ZdarzeniePoczatkowe')].filter(Boolean).join(' ') : o.text.trim()) : '';
      return { date: txt(t, 'Termin'), description };
    }),
    method: txt(p, 'FormaPlatnosci'),
    methodOther: txt(p, 'PlatnoscInna') === '1' ? txt(p, 'OpisPlatnosci') : '',
    bankAccounts: kids(p, 'RachunekBankowy').map(acc),
    factorBankAccounts: kids(p, 'RachunekBankowyFaktora').map(acc),
    discount: sk ? { conditions: txt(sk, 'WarunkiSkonta'), amount: txt(sk, 'WysokoscSkonta') } : null,
    paymentLink: txt(p, 'LinkDoPlatnosci'),
    ipksef: txt(p, 'IPKSeF'),
  };
}

function invoiceFrom(rootEl) {
  const nag = kid(rootEl, 'Naglowek');
  const kf = kid(nag, 'KodFormularza');
  const fa = kid(rootEl, 'Fa');
  if (!fa) throw err('schema', 'No <Fa> section: the file is not a complete invoice');
  const inv = {
    schema: (kf && kf.attrs.kodSystemowy) || NS[rootEl.ns] || '',
    schemaVersion: (kf && kf.attrs.wersjaSchemy) || '',
    namespace: rootEl.ns,
    variant: txt(nag, 'WariantFormularza'),
    created: txt(nag, 'DataWytworzeniaFa'),
    system: txt(nag, 'SystemInfo'),
    seller: party(kid(rootEl, 'Podmiot1')),
    buyer: party(kid(rootEl, 'Podmiot2')),
    thirdParties: kids(rootEl, 'Podmiot3').map(party),
    authorizedEntity: party(kid(rootEl, 'PodmiotUpowazniony')),
    kind: txt(fa, 'RodzajFaktury'),
    number: txt(fa, 'P_2'),
    issueDate: txt(fa, 'P_1'),
    issuePlace: txt(fa, 'P_1M'),
    saleDate: txt(fa, 'P_6'),
    period: kid(fa, 'OkresFa') ? { from: txt(kid(fa, 'OkresFa'), 'P_6_Od'), to: txt(kid(fa, 'OkresFa'), 'P_6_Do') } : null,
    currency: txt(fa, 'KodWaluty') || 'PLN',
    exchangeRate: txt(fa, 'KursWalutyZ'),
    deliveryNotes: kids(fa, 'WZ').map((n) => n.text.trim()),
    lines: kids(fa, 'FaWiersz').map(line),
    vatSummary: [],
    totals: null,
    annotations: annotations(kid(fa, 'Adnotacje')),
    correction: null,
    advancePayments: kids(fa, 'ZaliczkaCzesciowa').map((z) => ({ date: txt(z, 'P_6Z'), amount: txt(z, 'P_15Z'), exchangeRate: txt(z, 'KursWalutyZW') })),
    advanceInvoices: kids(fa, 'FakturaZaliczkowa').map((z) => ({ number: txt(z, 'NrFaZaliczkowej'), ksefNumber: txt(z, 'NrKSeFFaZaliczkowej'), outsideKsef: txt(z, 'NrKSeFZN') === '1' })),
    fp: txt(fa, 'FP') === '1',
    tp: txt(fa, 'TP') === '1',
    additionalInfo: kids(fa, 'DodatkowyOpis').map((d) => ({ line: txt(d, 'NrWiersza'), key: txt(d, 'Klucz'), value: txt(d, 'Wartosc') })),
    settlement: null,
    payment: payment(kid(fa, 'Platnosc')),
    transactionTerms: null,
    order: null,
    footer: null,
    attachment: null,
  };
  for (const s of SUMMARY) {
    const net = txt(fa, s.net);
    const vat = s.vat ? txt(fa, s.vat) : '';
    if (!net && !vat) continue;
    const used = inv.lines.map((l) => l.rate).filter((r) => s.rates.indexOf(r) >= 0);
    inv.vatSummary.push({ field: s.net, net, vat, vatPln: s.vatW ? txt(fa, s.vatW) : '', rates: [...new Set(used)], pl: s.pl, en: s.en });
  }
  inv.totals = {
    net: inv.vatSummary.length ? addAmounts(...inv.vatSummary.map((s) => s.net)) : '',
    vat: inv.vatSummary.length ? addAmounts(...inv.vatSummary.map((s) => s.vat)) : '',
    gross: txt(fa, 'P_15'),
  };
  if (/^KOR/.test(inv.kind) || kid(fa, 'DaneFaKorygowanej')) {
    inv.correction = {
      reason: txt(fa, 'PrzyczynaKorekty'),
      type: txt(fa, 'TypKorekty'),
      correctedInvoices: kids(fa, 'DaneFaKorygowanej').map((d) => ({ date: txt(d, 'DataWystFaKorygowanej'), number: txt(d, 'NrFaKorygowanej'), ksefNumber: txt(d, 'NrKSeFFaKorygowanej'), outsideKsef: txt(d, 'NrKSeFN') === '1' })),
      period: txt(fa, 'OkresFaKorygowanej'),
      correctedNumber: txt(fa, 'NrFaKorygowany'),
      sellerBefore: party(kid(fa, 'Podmiot1K')),
      buyersBefore: kids(fa, 'Podmiot2K').map(party),
      totalBefore: txt(fa, 'P_15ZK'),
      exchangeRateBefore: txt(fa, 'KursWalutyZK'),
    };
  }
  const roz = kid(fa, 'Rozliczenie');
  if (roz) {
    const item = (n) => ({ amount: txt(n, 'Kwota'), reason: txt(n, 'Powod') });
    inv.settlement = { charges: kids(roz, 'Obciazenia').map(item), chargesSum: txt(roz, 'SumaObciazen'), deductions: kids(roz, 'Odliczenia').map(item), deductionsSum: txt(roz, 'SumaOdliczen'), toPay: txt(roz, 'DoZaplaty'), toSettle: txt(roz, 'DoRozliczenia') };
  }
  const wt = kid(fa, 'WarunkiTransakcji');
  if (wt) {
    inv.transactionTerms = {
      contracts: kids(wt, 'Umowy').map((u) => ({ date: txt(u, 'DataUmowy'), number: txt(u, 'NrUmowy') })),
      orders: kids(wt, 'Zamowienia').map((u) => ({ date: txt(u, 'DataZamowienia'), number: txt(u, 'NrZamowienia') })),
      batchNumbers: kids(wt, 'NrPartiiTowaru').map((n) => n.text.trim()),
      deliveryTerms: txt(wt, 'WarunkiDostawy'),
      contractRate: txt(wt, 'KursUmowny'),
      contractCurrency: txt(wt, 'WalutaUmowna'),
      transportCount: kids(wt, 'Transport').length,
      intermediary: txt(wt, 'PodmiotPosredniczacy') === '1',
    };
  }
  const zam = kid(fa, 'Zamowienie');
  if (zam) inv.order = { value: txt(zam, 'WartoscZamowienia'), lines: kids(zam, 'ZamowienieWiersz').map(line) };
  const st = kid(rootEl, 'Stopka');
  if (st) {
    inv.footer = {
      texts: kids(st, 'Informacje').map((n) => txt(n, 'StopkaFaktury')).filter(Boolean),
      registers: kids(st, 'Rejestry').map((r) => ({ name: txt(r, 'PelnaNazwa'), krs: txt(r, 'KRS'), regon: txt(r, 'REGON'), bdo: txt(r, 'BDO') })),
    };
  }
  const zal = kid(rootEl, 'Zalacznik');
  if (zal) {
    inv.attachment = kids(zal, 'BlokDanych').map((b) => ({
      title: txt(b, 'ZNaglowek'),
      meta: kids(b, 'MetaDane').map((m) => ({ key: txt(m, 'ZKlucz'), value: txt(m, 'ZWartosc') })),
      paragraphs: kids(kid(b, 'Tekst'), 'Akapit').map((n) => n.text.trim()),
      tables: kids(b, 'Tabela').map((t) => ({
        description: txt(t, 'Opis'),
        meta: kids(t, 'TMetaDane').map((m) => ({ key: txt(m, 'TKlucz'), value: txt(m, 'TWartosc') })),
        header: kids(kid(t, 'TNaglowek'), 'Kol').map((k) => txt(k, 'NKom')),
        rows: kids(t, 'Wiersz').map((w) => kids(w, 'WKom').map((c) => c.text.trim())),
        sum: kids(kid(t, 'Suma'), 'SKom').map((c) => c.text.trim()),
      })),
    }));
  }
  return inv;
}

// ------------------------------------------------------------------ checks (informational; not a substitute for KSeF validation)
function checks(inv) {
  const out = [];
  if (!inv.number) out.push({ level: 'warn', code: 'noNumber' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.issueDate)) out.push({ level: 'warn', code: 'noDate' });
  if (inv.seller && inv.seller.nip && !nipValid(inv.seller.nip)) out.push({ level: 'warn', code: 'sellerNip' });
  if (inv.buyer && inv.buyer.nip && !nipValid(inv.buyer.nip)) out.push({ level: 'warn', code: 'buyerNip' });
  if ((inv.kind === 'VAT' || inv.kind === 'UPR') && inv.vatSummary.length && dec(inv.totals.gross) !== null) {
    let sum = 0n;
    for (const s of inv.vatSummary) sum += (dec(s.net) || 0n) + (dec(s.vat) || 0n);
    const diff = sum - dec(inv.totals.gross);
    // tolerance 0.02
    out.push({ level: (diff < 0n ? -diff : diff) <= 2000000n ? 'ok' : 'warn', code: 'sumTotal', sum: decStr(sum), total: inv.totals.gross });
  }
  return out;
}

/** Polish NIP: 10 digits, check digit with weights 6,5,7,2,3,4,5,6,7 mod 11. */
export function nipValid(nip) {
  const d = String(nip || '').replace(/[\s-]/g, '');
  if (!/^\d{10}$/.test(d)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  let s = 0;
  for (let i = 0; i < 9; i++) s += w[i] * +d[i];
  return s % 11 === +d[9];
}

// ------------------------------------------------------------------ KSeF number (35 chars, CRC-8 poly 0x07 init 0x00) and KOD I QR link
function crc8(str) {
  let c = 0;
  for (let i = 0; i < str.length; i++) {
    c ^= str.charCodeAt(i);
    for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}
const KSEF_RE = /\b(\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2})\b/;
/** Checks the format and CRC-8 checksum of a KSeF number, e.g. "5265877635-20250826-0100001AF629-AF". */
export function ksefNumberValid(s) {
  s = String(s || '').trim().toUpperCase();
  if (s.length !== 35 || !/^\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}$/.test(s)) return false;
  return crc8(s.slice(0, 32)).toString(16).toUpperCase().padStart(2, '0') === s.slice(33);
}
/** Finds a valid KSeF number in a text such as a file name. The number is not stored inside the invoice XML. */
export function findKsefNumber(text) {
  const m = KSEF_RE.exec(String(text || '').toUpperCase());
  return m && ksefNumberValid(m[1]) ? m[1] : '';
}

function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function getSubtle() {
  if (globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto.subtle;
  try {
    // Node.js 18 has no global WebCrypto; the specifier is built at runtime so bundlers skip it
    const m = await import(/* @vite-ignore */ 'node:' + 'crypto');
    return (m.webcrypto && m.webcrypto.subtle) || null;
  } catch (_) {
    return null;
  }
}
/** SHA-256 of the bytes as Base64URL (no padding), or '' if WebCrypto is unavailable. */
export async function sha256Base64Url(bytes) {
  const subtle = await getSubtle();
  if (!subtle) return '';
  return b64url(new Uint8Array(await subtle.digest('SHA-256', toBytes(bytes))));
}
/**
 * KOD I verification link: {base}/invoice/{seller NIP}/{P_1 as DD-MM-YYYY}/{SHA-256 of the file, Base64URL}.
 * @param {'prod'|'demo'|'test'} [env]
 */
export function qrCodeUrl(nip, issueDate, sha256, env = 'prod') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(issueDate || '');
  if (!m || !/^\d{10}$/.test(nip || '') || !sha256) return '';
  return (QR_BASE[env] || QR_BASE.prod) + '/invoice/' + nip + '/' + m[3] + '-' + m[2] + '-' + m[1] + '/' + sha256;
}

// ------------------------------------------------------------------ public API
function startsWith(b, sig) { for (let i = 0; i < sig.length; i++) if (b[i] !== sig[i]) return false; return true; }
/** 'xml', 'zip', 'pdf' or 'other' by the first bytes. */
export function sniff(input) {
  const bytes = toBytes(input);
  if (isZip(bytes)) return 'zip';
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return 'pdf';
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return 'xml';
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < bytes.length && i < 64 && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
  return bytes[i] === 0x3c ? 'xml' : 'other';
}

/**
 * Parses one invoice XML synchronously.
 * @param {Uint8Array|ArrayBuffer|string} input
 * @returns {{invoice: Invoice, checks: Array<{level: 'ok'|'warn', code: string}>}}
 */
export function parseInvoice(input) {
  const bytes = toBytes(input);
  if (!bytes.length) throw err('empty', 'The file is empty');
  const kind = sniff(bytes);
  if (kind === 'pdf') throw err('pdf', 'This is a PDF file, not an invoice XML');
  if (kind === 'zip') throw err('zip', 'This is a ZIP archive; use readInvoicesFromZip()');
  if (kind !== 'xml') throw err('not-xml', 'The file is not an XML document');
  const rootEl = parseXml(decode(bytes));
  if (rootEl.name === 'Potwierdzenie') throw err('upo', 'This is an official receipt (UPO), not an invoice');
  if (rootEl.name === 'Invoice' || rootEl.name === 'CreditNote') throw err('pef', 'This is a UBL/PEF (Peppol) invoice, not a KSeF FA structure');
  if (rootEl.name !== 'Faktura') throw err('not-invoice', 'The root element is <' + rootEl.name + '>, not <Faktura>');
  const kf = kid(kid(rootEl, 'Naglowek'), 'KodFormularza');
  const code = (kf && kf.attrs.kodSystemowy) || '';
  if (/RR/.test(code)) throw err('fa-rr', 'VAT RR invoices (' + code + ') are not supported');
  const invoice = invoiceFrom(rootEl);
  const ch = checks(invoice);
  if (!NS[rootEl.ns]) ch.unshift({ level: 'warn', code: 'unknownSchema', namespace: rootEl.ns });
  return { invoice, checks: ch };
}

/**
 * Parses one invoice XML and computes its SHA-256 and the KOD I verification link.
 * @param {Uint8Array|ArrayBuffer|string} input exact file bytes (the hash is over the bytes as received)
 * @param {{fileName?: string, env?: 'prod'|'demo'|'test'}} [options] fileName is searched for a KSeF number
 * @returns {Promise<{invoice: Invoice, checks: object[], sha256: string, qrCodeUrl: string, ksefNumber: string}>}
 */
export async function readInvoice(input, options = {}) {
  const bytes = toBytes(input);
  const { invoice, checks: ch } = parseInvoice(bytes);
  const sha256 = await sha256Base64Url(bytes);
  return {
    invoice,
    checks: ch,
    sha256,
    qrCodeUrl: invoice.seller ? qrCodeUrl(invoice.seller.nip, invoice.issueDate, sha256, options.env) : '',
    ksefNumber: findKsefNumber(options.fileName || ''),
  };
}

/**
 * Reads every invoice from a ZIP package (also nested ZIPs, 2 levels). Files that are not
 * invoices are returned with an `error`. KSeF numbers are taken from file names or from
 * JSON metadata files in the package (pairs of ksefNumber/invoiceNumber), when present.
 * @param {Uint8Array|ArrayBuffer} input
 * @param {{env?: 'prod'|'demo'|'test', maxFiles?: number, maxTotalSize?: number}} [options]
 * @returns {Promise<Array<{fileName: string, invoice?: Invoice, checks?: object[], sha256?: string, qrCodeUrl?: string, ksefNumber?: string, error?: {code: string, message: string}}>>}
 */
export async function readInvoicesFromZip(input, options = {}) {
  const acc = { files: [], meta: {}, count: 0, total: 0 };
  const maxFiles = options.maxFiles || 5000;
  const maxTotal = options.maxTotalSize || 300 * 1024 * 1024;
  (function walk(bytes, depth) {
    const entries = unzip(bytes, {
      maxEntries: maxFiles,
      maxTotalSize: maxTotal - acc.total,
      filter: (n) => !/(^|\/)(__MACOSX|\.DS_Store)/.test(n),
    });
    for (const e of entries) {
      acc.total += e.data.length;
      if (++acc.count > maxFiles) throw err('zip-many', 'Too many files in the archive');
      if (/\.zip$/i.test(e.name) && depth < 2) { walk(e.data, depth + 1); continue; }
      if (/\.json$/i.test(e.name)) { collectMeta(e.data, acc.meta); continue; }
      acc.files.push(e);
    }
  })(toBytes(input), 0);
  const out = [];
  for (const f of acc.files) {
    try {
      const r = await readInvoice(f.data, { fileName: f.name, env: options.env });
      if (!r.ksefNumber && acc.meta[r.invoice.number]) r.ksefNumber = acc.meta[r.invoice.number];
      out.push({ fileName: f.name, ...r });
    } catch (e) {
      if (!(e instanceof KsefError)) throw e;
      out.push({ fileName: f.name, error: { code: e.code, message: e.message } });
    }
  }
  return out;
}

// package metadata (e.g. _metadata.json): invoice number → KSeF number, when such pairs exist
function collectMeta(bytes, meta) {
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8').decode(bytes)); } catch (_) { return; }
  (function walk(o, d) {
    if (!o || typeof o !== 'object' || d > 6) return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
    const k = o.ksefNumber || o.ksefReferenceNumber || o.KsefNumber;
    const n = o.invoiceNumber || o.InvoiceNumber;
    if (typeof k === 'string' && ksefNumberValid(k) && typeof n === 'string') meta[n] = k.toUpperCase();
    for (const v of Object.values(o)) walk(v, d + 1);
  })(data, 0);
}

/**
 * @typedef {object} Invoice
 * @property {string} schema 'FA (3)' or 'FA (2)'
 * @property {string} kind RodzajFaktury: VAT, KOR, ZAL, ROZ, UPR, KOR_ZAL, KOR_ROZ
 * @property {string} number P_2
 * @property {string} issueDate P_1 (YYYY-MM-DD)
 * @property {string} saleDate P_6
 * @property {string} currency KodWaluty (default PLN)
 * @property {object} seller Podmiot1: name, nip, address, contacts, …
 * @property {object} buyer Podmiot2
 * @property {object[]} thirdParties Podmiot3
 * @property {object[]} lines FaWiersz: name, quantity, unit, unitPriceNet, net, gross, vat, rate, …
 * @property {object[]} vatSummary per rate group: field, net (P_13_x), vat (P_14_x), vatPln (P_14_xW)
 * @property {{net: string, vat: string, gross: string}} totals net and VAT summed from vatSummary; gross = P_15
 * @property {object|null} payment due dates, method, bank accounts, paid flag
 * @property {object|null} annotations P_16…P_23 flags (split payment, reverse charge, exemption, …)
 * @property {object|null} correction for corrective invoices: reason, corrected invoices, …
 * All amounts are strings exactly as written in the XML (no floating-point conversion).
 */
