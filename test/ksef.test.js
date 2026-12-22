import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import {
  readInvoice, parseInvoice, readInvoicesFromZip, nipValid, ksefNumberValid, findKsefNumber,
  qrCodeUrl, rateLabel, addAmounts, KsefError, INVOICE_KIND,
} from '../index.js';
import { crc32 } from '../src/unzip.js';

const F = (n) => new Uint8Array(readFileSync(new URL('./fixtures/' + n, import.meta.url)));
const group = (inv, field) => inv.vatSummary.find((s) => s.field === field);

test('FA(3) VAT: parties, lines, VAT summary, totals, payment', async () => {
  const r = await readInvoice(F('fa3-vat.xml'));
  const i = r.invoice;
  assert.equal(i.schema, 'FA (3)');
  assert.equal(i.kind, 'VAT');
  assert.equal(INVOICE_KIND[i.kind].en, 'Invoice');
  assert.equal(i.number, 'FV/2026/03/0001');
  assert.equal(i.issueDate, '2026-03-16');
  assert.equal(i.currency, 'PLN');
  assert.equal(i.seller.name, 'Przykładowa Pracownia Sp. z o.o. (dane fikcyjne)');
  assert.equal(i.seller.nip, '1234563218');
  assert.deepEqual(i.seller.address, { country: 'PL', line1: 'ul. Przykładowa 1', line2: '00-001 Miasto', gln: '' });
  assert.deepEqual(i.seller.contacts, [{ email: 'biuro@example.com', phone: '' }]);
  assert.equal(i.buyer.nip, '1111111111');
  assert.equal(i.buyer.customerNumber, 'K/0001');

  assert.equal(i.lines.length, 5);
  assert.deepEqual(i.lines.map((l) => l.rate), ['23', '23', '8', '5', 'zw']);
  assert.equal(i.lines[0].name, 'Krzesło dębowe „Źdźbło”');
  assert.equal(i.lines[1].quantity, '2.5');
  assert.equal(i.lines[1].unitPriceNet, '120.00');
  assert.equal(i.lines[1].net, '300.00');

  assert.deepEqual(i.vatSummary.map((s) => s.field), ['P_13_1', 'P_13_2', 'P_13_3', 'P_13_7']);
  assert.equal(group(i, 'P_13_1').net, '1200.00');
  assert.equal(group(i, 'P_13_1').vat, '276.00');
  assert.deepEqual(group(i, 'P_13_1').rates, ['23']);
  assert.deepEqual(i.totals, { net: '1652.00', vat: '284.80', gross: '1936.80' });
  assert.deepEqual(r.checks, [{ level: 'ok', code: 'sumTotal', sum: '1936.80', total: '1936.80' }]);

  assert.equal(i.annotations.splitPayment, true);
  assert.equal(i.annotations.reverseCharge, false);
  assert.match(i.annotations.exemption.act, /art\. 43/);
  assert.equal(i.payment.method, '6');
  assert.deepEqual(i.payment.dueDates, [{ date: '2026-03-30', description: '' }]);
  assert.equal(i.payment.bankAccounts.length, 1);
  assert.deepEqual(i.footer.texts, ['Dane na tej fakturze są fikcyjne i służą tylko do testów.']);
});

test('KOD I link and SHA-256 are computed over the exact file bytes', async () => {
  const bytes = F('fa3-vat.xml');
  const r = await readInvoice(bytes);
  const hash = createHash('sha256').update(bytes).digest('base64url');
  assert.equal(r.sha256, hash);
  assert.equal(r.qrCodeUrl, 'https://qr.ksef.mf.gov.pl/invoice/1234563218/16-03-2026/' + hash);
  assert.equal((await readInvoice(bytes, { env: 'test' })).qrCodeUrl, 'https://qr-test.ksef.mf.gov.pl/invoice/1234563218/16-03-2026/' + hash);
  assert.equal(qrCodeUrl('1111111111', '2026-02-01', 'abc', 'demo'), 'https://qr-demo.ksef.mf.gov.pl/invoice/1111111111/01-02-2026/abc');
  assert.equal(qrCodeUrl('123', '2026-02-01', 'abc'), '');
});

test('corrective invoice: reason, corrected invoice, rows before/after', () => {
  const { invoice: i, checks } = parseInvoice(F('fa3-correction.xml'));
  assert.equal(i.kind, 'KOR');
  assert.equal(i.correction.reason, 'Zwrot jednego krzesła');
  assert.equal(i.correction.type, '2');
  assert.equal(i.correction.correctedInvoices[0].number, 'FV/2026/03/0001');
  assert.ok(ksefNumberValid(i.correction.correctedInvoices[0].ksefNumber));
  assert.deepEqual(i.lines.map((l) => l.beforeCorrection), [true, false]);
  assert.deepEqual(i.totals, { net: '-450.00', vat: '-103.50', gross: '-553.50' });
  assert.ok(!checks.some((c) => c.code === 'sumTotal'), 'sum check only for VAT/UPR');
});

test('foreign currency invoice to an EU buyer', () => {
  const { invoice: i } = parseInvoice(F('fa3-eur.xml'));
  assert.equal(i.currency, 'EUR');
  assert.equal(i.exchangeRate, '4.2609');
  assert.equal(i.buyer.nip, '');
  assert.equal(i.buyer.euVatId, 'DE123456789');
  assert.equal(group(i, 'P_13_1').vatPln, '98.00');
  assert.equal(group(i, 'P_13_6_2').net, '1000.00');
  assert.equal(i.lines[0].exchangeRate, '4.2609');
  assert.equal(rateLabel(i.lines[0].rate), '0% (intra-EU supply)');
  assert.equal(rateLabel(i.lines[0].rate, 'pl'), '0% (WDT)');
});

test('FA(2) is read with the same model', () => {
  const { invoice: i, checks } = parseInvoice(F('fa2-vat.xml'));
  assert.equal(i.schema, 'FA (2)');
  assert.equal(i.number, 'FV/2025/11/0001');
  assert.equal(group(i, 'P_13_8').net, '200.00');
  assert.deepEqual(group(i, 'P_13_8').rates, ['np']);
  assert.equal(checks.find((c) => c.code === 'sumTotal').level, 'ok');
});

test('checks warn about wrong NIP and totals that do not add up', () => {
  const xml = new TextDecoder().decode(F('fa3-vat.xml')).replace('<NIP>1111111111</NIP>', '<NIP>1111111112</NIP>').replace('<P_15>1936.80</P_15>', '<P_15>1999.00</P_15>');
  const { checks } = parseInvoice(xml);
  assert.deepEqual(checks.map((c) => c.code + ':' + c.level), ['buyerNip:warn', 'sumTotal:warn']);
});

test('NIP, KSeF number (CRC-8) and decimal helpers', () => {
  assert.ok(nipValid('1234563218') && nipValid('111-111-11-11'));
  assert.ok(!nipValid('1234563219') && !nipValid('12345'));
  // example from the official KSeF documentation (CIRFMF/ksef-docs)
  assert.ok(ksefNumberValid('5265877635-20250826-0100001AF629-AF'));
  assert.ok(!ksefNumberValid('5265877635-20250826-0100001AF629-AE'));
  assert.equal(findKsefNumber('faktury/5265877635-20250826-0100001AF629-AF.xml'), '5265877635-20250826-0100001AF629-AF');
  assert.equal(findKsefNumber('faktura.xml'), '');
  assert.equal(addAmounts('0.1', '0.2'), '0.30');
  assert.equal(addAmounts('-459', '105.57', ''), '-353.43');
});

test('clear errors: broken XML, DOCTYPE, UPO, UBL, PDF, ZIP, empty', () => {
  const code = (input) => { try { parseInvoice(input); } catch (e) { assert.ok(e instanceof KsefError, e); return e.code; } return 'ok'; };
  assert.equal(code('<Faktura><Fa></Faktura>'), 'xml');
  assert.equal(code('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Faktura/>'), 'xml');
  assert.equal(code('<Potwierdzenie xmlns="http://upo.schematy.mf.gov.pl/KSeF/v4-2"/>'), 'upo');
  assert.equal(code('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>'), 'pef');
  assert.equal(code('<Zamowienie/>'), 'not-invoice');
  assert.equal(code('<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Naglowek/></Faktura>'), 'schema');
  assert.equal(code('%PDF-1.7'), 'pdf');
  assert.equal(code(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), 'zip');
  assert.equal(code(new Uint8Array(0)), 'empty');
  assert.equal(code('plain text'), 'not-xml');
});

// minimal ZIP writer for the test (deflate via node:zlib)
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, comp); centrals.push(ch, nm);
    offset += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('ZIP package: nested archive, metadata JSON, non-invoices reported per file', async () => {
  const ks = '5265877635-20250826-0100001AF629-AF';
  const inner = makeZip({ 'fa2-vat.xml': F('fa2-vat.xml') });
  const zip = makeZip({
    [`faktury/${ks}.xml`]: F('fa3-vat.xml'),
    'faktury/korekta.xml': F('fa3-correction.xml'),
    '_metadata.json': JSON.stringify({ invoices: [{ invoiceNumber: 'FK/2026/04/0001', ksefNumber: ks }] }),
    'starsze.zip': inner,
    'upo.xml': '<Potwierdzenie/>',
    '__MACOSX/faktury/._korekta.xml': 'junk',
  });
  const list = await readInvoicesFromZip(zip);
  assert.deepEqual(list.map((x) => x.fileName), [`faktury/${ks}.xml`, 'faktury/korekta.xml', 'fa2-vat.xml', 'upo.xml']);
  assert.equal(list[0].ksefNumber, ks, 'from the file name');
  assert.equal(list[1].ksefNumber, ks, 'from _metadata.json');
  assert.equal(list[2].invoice.schema, 'FA (2)');
  assert.deepEqual(list[3].error.code, 'upo');
});

test('example file for the CLI is valid', () => {
  const { invoice } = parseInvoice(new Uint8Array(readFileSync(new URL('../examples/sample-invoice.xml', import.meta.url))));
  assert.equal(invoice.number, 'FV/2026/03/0001');
});
