#!/usr/bin/env node
// Usage: ksef-invoice-reader <invoice.xml|package.zip> [--json]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readInvoice, readInvoicesFromZip, sniff, rateLabel, INVOICE_KIND } from '../index.js';

const args = process.argv.slice(2);
const json = args.includes('--json');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: ksef-invoice-reader <invoice.xml|package.zip> [--json]');
  process.exit(1);
}

function print(r) {
  const i = r.invoice;
  console.log(`${(INVOICE_KIND[i.kind] || { en: i.kind }).en} ${i.number}  (${i.schema})`);
  console.log(`Issued ${i.issueDate}${i.saleDate ? ', sale ' + i.saleDate : ''}, currency ${i.currency}`);
  console.log(`Seller  ${i.seller.name}  NIP ${i.seller.nip || '-'}`);
  console.log(`Buyer   ${i.buyer.name}  ${i.buyer.nip ? 'NIP ' + i.buyer.nip : i.buyer.euVatId || i.buyer.otherId || ''}`);
  for (const l of i.lines) console.log(`  ${l.no}. ${l.name} | ${l.quantity} ${l.unit} x ${l.unitPriceNet || l.unitPriceGross} = ${l.net || l.gross} | ${rateLabel(l.rate)}${l.beforeCorrection ? ' | before correction' : ''}`);
  for (const s of i.vatSummary) console.log(`  ${s.en}: net ${s.net}${s.vat ? ', VAT ' + s.vat : ''}`);
  console.log(`Total net ${i.totals.net}, VAT ${i.totals.vat}, gross ${i.totals.gross} ${i.currency}`);
  for (const c of r.checks) if (c.level !== 'ok') console.log('warning: ' + c.code);
  if (r.ksefNumber) console.log('KSeF number ' + r.ksefNumber);
  if (r.qrCodeUrl) console.log('KOD I ' + r.qrCodeUrl);
}

try {
  const bytes = readFileSync(file);
  const results = sniff(bytes) === 'zip'
    ? await readInvoicesFromZip(bytes)
    : [{ fileName: basename(file), ...(await readInvoice(bytes, { fileName: basename(file) })) }];
  if (json) {
    console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
  } else {
    for (const r of results) {
      if (results.length > 1) console.log(`===== ${r.fileName} =====`);
      if (r.error) console.log(`error: ${r.error.message}`);
      else print(r);
    }
  }
} catch (e) {
  console.error('error: ' + e.message);
  process.exit(2);
}
